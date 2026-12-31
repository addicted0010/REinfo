"""python3 scripts/prepare_street_geo.py [cache directory]

Public data processed by RE Info for address lookup, without any listing data.
    国土交通省 街区レベル位置参照情報 2025 (13103_2025.csv, 13109_2025.csv)
    https://nlftp.mlit.go.jp/isj/  https://nlftp.mlit.go.jp/isj/agreement.html
    デジタル庁 アドレス・ベース・レジストリ 住居表示‐住居マスター・位置参照拡張
    https://dataset.address-br.digital.go.jp/
    https://www.digital.go.jp/policies/base_registry_address_tos

Output keys are ward + town/chome, then 番 or 番-号. Each value is a pair
of integer microdegrees [latitude, longitude]. A 号 is a frontage reference
point, which may serve multiple buildings.
"""
import csv
import io
import json
import sys
import unicodedata
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[1]
WARDS = {'13103': '港区', '13109': '品川区'}
ABR_ID = ('lg_code', 'machiaza_id', 'blk_id', 'rsdt_id', 'rsdt2_id')
CHOME_DIGITS = str.maketrans('123456789', '一二三四五六七八九')


def records(cache, url, member, encoding):
    path = cache / url.rsplit('/', 1)[1]
    if not path.exists():
        temp = path.with_suffix('.part')
        urllib.request.urlretrieve(url, temp)
        temp.replace(path)
    with zipfile.ZipFile(path) as archive, archive.open(member) as file:
        yield from csv.DictReader(io.TextIOWrapper(file, encoding=encoding, newline=''))


def blocks(cache, code):
    name = f'{code}-24.0a'
    url = f'https://nlftp.mlit.go.jp/isj/dls/data/24.0a/{name}.zip'
    for row in records(cache, url, f'{name}/{code}_2025.csv', 'cp932'):
        # MLIT designates a single representative when a block has several points.
        if (row['住居表示フラグ'] != '1' or row['代表フラグ'] != '1'
                or row['更新後履歴フラグ'] == '3' or row['小字・通称名']):
            continue
        number = row['街区符号・地番']
        if number.isdecimal() and row['市区町村名'] == WARDS[code]:
            yield WARDS[code] + row['大字・丁目名'], str(int(number)), (float(row['緯度']), float(row['経度']))


def residences(cache):
    # The Digital Agency publishes this layer for Shinagawa only among our wards.
    def abr(table):
        name = f'mt_rsdtdsp_{table}'
        file = f'{name}_city131091.csv'
        url = f'https://data.address-br.digital.go.jp/{name}/city/{file}.zip'
        for row in records(cache, url, file, 'utf-8-sig'):
            if row['lg_code'] == '131091' and row['rsdt_addr_flg'] == '1' and not row['rsdt2_id']:
                yield tuple(row[field] for field in ABR_ID), row

    addresses = {}
    for key, row in abr('rsdt'):
        if row['status_flg'] != '0' or row['ablt_date'] or row['rsdt_num2'] or row['koaza']:
            continue
        block, house = row['blk_num'], row['rsdt_num']
        if not block.isdecimal() or not house.isdecimal():
            continue
        # Both wards have single-digit chome. Use the same kanji as wardGeo.
        chome = unicodedata.normalize('NFKC', row['chome']).translate(CHOME_DIGITS)
        district = row['city'] + row['oaza_cho'] + chome
        if key in addresses:
            raise ValueError(f'Duplicate address ID {key}')
        addresses[key] = district, f'{int(block)}-{int(house)}'

    for key, row in abr('rsdt_pos'):
        if key not in addresses:
            continue
        district, number = addresses[key]
        # The 2026-03-26 GSI release omits 2-26 and moves 4-7 by about 18 m.
        if (district == '品川区西五反田三丁目' and number in ('2-26', '4-7')
                and row['rsdt_addr_data_mnt_date'] == '2021-02-25'):
            continue
        if row['rep_srid'] != 'EPSG:6668':
            raise ValueError(f"Unexpected coordinate system {row['rep_srid']}")
        yield district, number, (float(row['rep_lat']), float(row['rep_lon']))


def index_points(rows):
    candidates = defaultdict(set)
    for district, number, point in rows:
        if not (35.5 < point[0] < 35.75 and 139.6 < point[1] < 139.9):
            raise ValueError(f'Unexpected coordinates in {district}')
        candidates[district, number].add(point)

    points = {}
    by_block = defaultdict(list)
    for key, values in candidates.items():
        # Reject conflicting locations before rounding, including duplicate 号.
        if len(values) != 1:
            continue
        point = next(iter(values))
        points[key] = point
        district, number = key
        if '-' in number:
            by_block[district, number.split('-')[0]].append(point)
    for key, values in by_block.items():
        if key not in candidates:
            points[key] = tuple(mean(axis) for axis in zip(*values))

    result = defaultdict(dict)
    for (district, number), point in sorted(points.items()):
        result[district][number] = [round(value * 1_000_000) for value in point]
    return result


def main(cache):
    cache.mkdir(parents=True, exist_ok=True)
    rows = [row for code in WARDS for row in blocks(cache, code)]
    rows.extend(residences(cache))
    data = index_points(rows)
    known = json.loads((ROOT / 'data/wardGeo.json').read_text(encoding='utf-8'))
    if data.keys() - {ward + name for ward in WARDS.values() for name in known[ward]['centers']}:
        raise ValueError('Unexpected district in street data')
    for ward in WARDS.values():
        numbers = [n for district, values in data.items() if district.startswith(ward) for n in values]
        houses = sum('-' in n for n in numbers)
        if len(numbers) - houses < 1900 or (ward == '品川区' and houses < 45000):
            raise ValueError(f'Incomplete data for {ward}')
        print(ward, len(numbers) - houses, 'blocks,', houses, 'house numbers')
    lines = [f'  "{district}": ' + json.dumps(values, separators=(',', ':')) for district, values in data.items()]
    (ROOT / 'data/streetGeo.json').write_text('{\n' + ',\n'.join(lines) + '\n}\n', encoding='utf-8')


if __name__ == '__main__':
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / '.local' / 'street-geo')
