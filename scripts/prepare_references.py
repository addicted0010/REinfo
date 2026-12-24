"""Build the two-ward reference sample from local files (Python 3 standard library)."""
import argparse
import csv
import hashlib
import json
import math
import re
from datetime import date
from pathlib import Path

WARDS = {"Shinagawa-ku": "品川区", "Minato-ku": "港区"}
DATA = Path(__file__).resolve().parent.parent / "data"
TSUBO = 3.305785


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def number(raw):
    if not raw:
        return None
    n = float(raw)
    if not math.isfinite(n):
        raise ValueError("Invalid value")
    return int(n) if n.is_integer() else n


def rents(path):
    rows = []
    count = 0
    with path.open(encoding="utf-8-sig", newline="") as file:
        for i, row in enumerate(csv.DictReader(file), start=2):
            count += 1
            if row["Ward"] not in WARDS:
                continue
            area, rent = float(row["Size_sqm"]), int(row["Monthly_Rent_JPY"])
            if not math.isfinite(area) or area <= 0 or rent <= 0:
                raise ValueError(f"Invalid area or rent at row {i}")
            rows.append(dict(
                line=i, ward=WARDS[row["Ward"]], neighborhood=row["Neighborhood"],
                station=row["Nearest_Station"], walk=number(row["Walk_to_Station_mins"]),
                layout=row["Layout"], kind=row["Property_Type"], area=area,
                floor=number(row["Floor"]), floors=number(row["Total_Floors"]),
                rent=rent, deposit=number(row["Deposit_JPY"]), keyMoney=number(row["Key_Money_JPY"])
            ))
    if set(r["ward"] for r in rows) != set(WARDS.values()):
        raise ValueError("Missing ward in rental data")
    return {"sourceRows": count, "sha256": digest(path), "rows": rows}


def ward_values(snapshot):
    # Only keep ward statistics. Daily listing IDs are not unit identities.
    result = {}
    for row in snapshot["wards"]:
        name = row["ward"]
        if name not in WARDS.values():
            continue
        count, median, mean = row["priced_count"], row["median_man"], row["mean_man"]
        if name in result or not all(math.isfinite(v) and v > 0 for v in (count, median, mean)):
            raise ValueError(f"Invalid or duplicate statistics in {snapshot['snapshot_date']}")
        result[name] = dict(count=count, median=round(median / TSUBO, 4), mean=round(mean / TSUBO, 4))
    if set(result) != set(WARDS.values()):
        raise ValueError(f"Incomplete ward data in {snapshot['snapshot_date']}")
    return {"date": date.fromisoformat(snapshot["snapshot_date"]).isoformat(), **result}


def sales(trend_path, new_path):
    history = json.loads(trend_path.read_text(encoding="utf-8"))
    new = json.loads(new_path.read_text(encoding="utf-8"))
    if history["schema_version"] != 2 or new["schema_version"] != 1:
        raise ValueError("Source schema changed")
    points = history["points"]
    if history["point_count"] != len(points):
        raise ValueError("Incomplete history")
    # Author identifies two dates with incorrect deduplication in README.
    series = [ward_values(p) for p in points if p["snapshot_date"] not in ("2026-09-06", "2026-09-07")]
    dates = [p["date"] for p in series]
    if len(series) < 2 or dates != sorted(set(dates)) or dates[-1] != new["snapshot_date"]:
        raise ValueError("Inconsistent dates across sales sources")
    return {"trendSha256": digest(trend_path), "newSha256": digest(new_path),
            "sqmPerTsubo": TSUBO, "history": series, "newHomes": ward_values(new)}


def transactions(path):
    source = json.loads(path.read_text(encoding="utf-8"))
    if (source["schema_version"] != 1 or source["kind"] != "中古マンション等"
            or source["price_category"] != "不動産取引価格情報"
            or "国土交通省" not in source["source"]):
        raise ValueError("Unexpected transaction source")

    def quarter(value):
        match = re.fullmatch(r"(\d{4})年第([1-4])四半期", value)
        if not match:
            raise ValueError("Invalid transaction quarter")
        return " Q".join(match.groups())

    def stats(row):
        count, median, mean = row["count"], row["median_man"], row["mean_man"]
        if not isinstance(count, int) or not all(math.isfinite(v) and v > 0 for v in (count, median, mean)):
            raise ValueError("Invalid price or sample size")
        return dict(count=count, median=round(median / TSUBO, 4), mean=round(mean / TSUBO, 4))

    start, end = quarter(source["period_from"]), quarter(source["period_to"])
    if end < start:
        raise ValueError("Invalid survey period")
    result = dict(start=start, end=end, sha256=digest(path), wards={})
    for name in WARDS.values():
        ward, = [row for row in source["wards"] if row["ward"] == name]
        towns = [dict(name=r["district"], **stats(r)) for r in source["districts"] if r["ward"] == name]
        if (len(set(t["name"] for t in towns)) != len(towns)
                or sum(t["count"] for t in towns) != ward["count"]):
            raise ValueError(f"Inconsistent district coverage in {name}")
        result["wards"][name] = dict(**stats(ward), towns=towns)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="directory with rental CSV and the three published JSON files")
    source = parser.parse_args().directory
    rent = rents(source / "tokyo_apartment_rent_2026_final.csv")
    if rent["sha256"] != "87287037caa50af0555851aae757aba9fb103c1fec4d99d407c89916d9a88fc7":
        raise ValueError("Not Kaggle version 14. Verify period, schema and licence before changing the source.")
    resale = sales(source / "market_trend.json", source / "new_condo_prices.json")
    tx = transactions(source / "transaction_unit_prices.json")
    dataset = {"rent": dict(month="2026-12", version=14, **rent), "sales": resale, "transactions": tx}
    dest = DATA / "references.json"
    dest.write_text(json.dumps(dataset, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{dest}: {len(rent['rows'])} rents; {len(resale['history'])} resale dates; new {resale['newHomes']['date']}")
