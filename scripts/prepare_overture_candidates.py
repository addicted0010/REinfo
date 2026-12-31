# /// script
# requires-python = ">=3.11"
# dependencies = ["pyarrow>=17", "DracoPy>=1.5", "pyproj>=3.6", "numpy>=2", "shapely>=2"]
# ///
"""uv run scripts/prepare_overture_candidates.py [--plateau-dir .local/plateau]

Read the local catalog and the PLATEAU cache from prepare_plateau_geo.py.
Only write .local/overtureCandidates.json for human review. Never update pins.
Reuse unchanged results or supply --places PATH to the original shard offline.
Otherwise read fixed Tokyo row groups anonymously. No local data is uploaded.

https://docs.overturemaps.org/guides/places/ (Apache-2.0 / CDLA-Permissive-2.0)
https://stac.overturemaps.org/2026-12-16.0/places/place/collection.json
One shard overlaps this rectangle. Recheck coverage before changing release.
POIs can be entrances, stale addresses or shared sites. Verify the name, wing,
number, height and age independently before accepting any proposed model.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile

import pyarrow as pa
import pyarrow.fs as fs
import pyarrow.parquet as pq
import shapely

import prepare_plateau_geo as plateau

ROOT = plateau.ROOT
LOCAL = ROOT / '.local'
OUTPUT = LOCAL / 'overtureCandidates.json'
RELEASE = '2026-12-16.0'
SHARD = 'part-00015-5869a337-1c30-5f8b-b560-94c22616ff97-c000.zstd.parquet'
KEY = f'release/{RELEASE}/theme=places/type=place/{SHARD}'
BUCKET = 'overturemaps-us-west-2'
SOURCE = f'https://{BUCKET}.s3.us-west-2.amazonaws.com/{KEY}'
WEST, SOUTH, EAST, NORTH = 139.68, 35.57, 139.81, 35.69


def node(script, data=None):
    result = subprocess.run(['node', '--input-type=module', '-e', script], cwd=ROOT,
                            input=data, stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


# Use the application's title checks and current locator, without a running server.
CATALOG = r"""
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultDataDir } from './server/storage.ts'
import { buildingName } from './src/building-name.ts'
import { wardAddress } from './src/wardGeo.ts'
import { mapSearch } from './src/map-search.ts'
import { createLocator, atBuilding } from './src/locations.ts'

const db = new DatabaseSync(join(process.env.REINFO_DATA_DIR || defaultDataDir, 'db/reinfo.sqlite'), {readOnly:true})
const rows = db.prepare('SELECT details FROM listings ORDER BY rowid').all()
  .map((r,i)=>({...JSON.parse(r.details), id:String(i)}))
db.close()
const read = path => JSON.parse(readFileSync(path,'utf8'))
const registry = existsSync('.local/registryGeo.json') ? read('.local/registryGeo.json') : {}
const locate = createLocator(rows, { registry, buildings:read('data/buildingGeo.json'),
  streets:read('data/streetGeo.json'), models:read('data/plateauGeo.json') })
const used = new Set(read('data/reviewedAddresses.json').map(r=>r.model).filter(Boolean))
// Complex-wide names or conflicting published house numbers. Don't suppress
// any wing-specific names. See smtrc.jp mansion 1401927 and 570727.
const ambiguous = new Set([
  '品川区東品川三丁目/品川シーサイドレジデンス', '港区虎ノ門三丁目/朝日虎ノ門マンション',
  '港区東新橋一丁目/東京ツインパークス', '港区白金一丁目/白金ザスカイ', '港区高輪一丁目/高輪ザレジデンス',
])
const groups = new Map()
for(const row of rows){
  const p = locate(row)
  if(p?.modelId) used.add(p.modelId)
  const area = wardAddress(row.address || '',row.building || '')
  const norm = buildingName(row.building || '')
  if(!area || norm.length<5) continue
  const {district,number} = area
  const key = district+'/'+norm
  if(ambiguous.has(key)) continue
  const g = groups.get(key) ?? {district,norm,numbers:new Set(),floors:new Set(),years:new Set(),count:0}
  groups.set(key,g)
  if(atBuilding(p)) g.skip=true
  const publicName = mapSearch(row)?.name
  if(publicName) { g.name ??= publicName; g.count++ }
  for(const n of [number,registry[district]?.[norm]?.[0]]) if(n) g.numbers.add(n)
  if(row.floors) g.floors.add(row.floors)
  const year = row.built ? +row.built.slice(0,4) : row.ageAsOf && row.ageYears!=null ?
    +row.ageAsOf.slice(0,4)-row.ageYears : undefined
  if(year) g.years.add(year)
}
const pending = []
for(const g of groups.values()){
  if(!g.name || g.skip || g.floors.size!==1 || Math.max(...g.years)>2021 ||
     Math.max(...g.years)-Math.min(...g.years)>1) continue
  pending.push({district:g.district,name:g.name,norm:g.norm,numbers:[...g.numbers],
                floors:[...g.floors][0],count:g.count})
}
console.log(JSON.stringify({pending,used:[...used].sort()}))
"""

# A business may refer to a residential building in its street address.
# Never use the business name or copy a unit, tenant ID or point into the report.
MATCH = r"""
import { readFileSync } from 'node:fs'
import { buildingName,compact } from './src/building-name.ts'
import { wardAddress } from './src/wardGeo.ts'
const [pending,points] = JSON.parse(readFileSync(0,'utf8'))
const keys = new Map(pending.map((g,i)=>[g.district+'/'+g.norm,i]))
const house = /^(.+?(?:[一二三四五六七八九1-9]丁目|[1-9][-ー])[1-9]\d?(?:番地?|の|[-ー])[1-9]\d?号?)[,、-]?(\p{L}.*)$/u
const suffix = /-?(?<!\d)(?:\d{1,4}(?:室|号室)|\d{1,2}(?:階|f)|\d{3,4}号?)$/
const hits=[]
for(const [i,[name,addresses]] of points.entries()){
  for(const a of addresses){
    let addr=compact(a.freeform || '')
    if(!/^(?:東京都)?(?:港区|品川区)/.test(addr)) addr=compact(a.locality || '')+addr
    const parts=house.exec(addr)
    const area=wardAddress(parts ? parts[1] : addr,'')
    if(!/^[1-9]\d?-[1-9]\d?$/.test(area?.number || '')) continue
    const norm=buildingName(parts ? parts[2].replace(suffix,'') : name)
    if(parts && name && norm!==buildingName(name)) continue
    const idx=keys.get(area.district+'/'+norm)
    if(idx!==undefined) hits.push([idx,i,area.number])
  }
}
console.log(JSON.stringify(hits))
"""


def places(local_file):
    if local_file:
        source = pq.ParquetFile(local_file)
    else:
        s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', connect_timeout=10, request_timeout=40)
        source = pq.ParquetFile(f'{BUCKET}/{KEY}', filesystem=s3, pre_buffer=True)
    groups = []
    for i in range(source.num_row_groups):
        group = source.metadata.row_group(i)
        stats = {c.path_in_schema: c.statistics for c in map(group.column, range(group.num_columns))
                 if c.path_in_schema.startswith('bbox.')}
        if (stats['bbox.xmin'].min <= EAST and stats['bbox.xmax'].max >= WEST
                and stats['bbox.ymin'].min <= NORTH and stats['bbox.ymax'].max >= SOUTH):
            groups.append(i)
    if not groups:
        raise ValueError('No Tokyo row groups')
    pa.set_io_thread_count(4)
    columns = ['id', 'basic_category', 'names.primary', 'geometry', 'operating_status',
               'addresses.list.element.freeform', 'addresses.list.element.locality']
    for batch in source.read_row_groups(groups, columns=columns).to_batches(max_chunksize=10000):
        for row in batch.to_pylist():
            if not row['addresses'] or row['operating_status'] in ('permanently_closed', 'closed'):
                continue
            wkb = row['geometry']
            if not wkb or wkb[:5] != b'\x01\x01\0\0\0':
                continue
            x, y = struct.unpack_from('<dd', wkb, 5)
            if not (WEST <= x <= EAST and SOUTH <= y <= NORTH):
                continue
            home = row['basic_category'] in ('condominium', 'apartment_building', 'apartment_complex')
            name = (row['names'] or {}).get('primary', '') if home else ''
            yield (name, row['addresses']), (x, y), row['id'] if name else None


def tile_paths(cache):
    def walk(code, part):
        if 'content' in part:
            uri = part['content']['uri']
            if not re.fullmatch(r'data/data\d+\.b3dm', uri):
                raise ValueError('Unexpected PLATEAU tile URI')
            yield code, cache / (code + '-' + Path(uri).name)
        for child in part.get('children', []):
            yield from walk(code, child)

    for code in plateau.SOURCES:
        yield from walk(code, json.loads((cache / f'{code}-tileset.json').read_bytes())['root'])


def propose(catalog, paths, local_file):
    pending = catalog['pending']
    try:
        points = list(places(local_file))
    except (OSError, ValueError, KeyError, pa.ArrowException) as exc:
        raise SystemExit(f'Overture {RELEASE} unavailable or incompatible ({exc}). '
                         f'Supply --places /path/to/{SHARD} or verify a newer STAC release.') from exc
    if not points:
        raise SystemExit('No matching Tokyo data in the selected Overture shard')
    payload = json.dumps([pending, [p[0] for p in points]], ensure_ascii=False).encode()
    groups = defaultdict(list)
    for idx, i, number in node(MATCH, payload):
        groups[idx].append((number, points[i][1], points[i][2]))
    models = {}
    for code, path in paths:
        models.update(plateau.residences(path.read_bytes(), code, None))
    if any(not any(k.startswith(code + '-') for k in models) for code in plateau.SOURCES):
        raise SystemExit('PLATEAU residential coverage is required in both wards.')
    streets = json.loads((ROOT / 'data/streetGeo.json').read_bytes())
    keys = sorted(models)
    tree = shapely.STRtree([models[key][3] for key in keys])
    results = []
    for idx, group in groups.items():
        g = pending[idx]
        numbers = {n for n, _, _ in group}
        if len(numbers) != 1:
            continue
        number = numbers.pop()
        if any(n != number and not number.startswith(n + '-') for n in g['numbers']):
            continue
        hits = defaultdict(set)
        for _, point, oid in group:
            for i in tree.query(plateau.project(point[1], point[0]), predicate='within'):
                hits[keys[i]].add(oid)
        if len(hits) != 1:
            continue
        key, ids = next(iter(hits.items()))
        district, floors, usage, poly = models[key]
        if (district != g['district'] or floors != g['floors'] or usage != '共同住宅'
                or key in catalog['used']):
            continue
        door = streets.get(district, {}).get(number)
        if door and poly.distance(plateau.project(door[0]/1e6, door[1]/1e6)) > 8:
            continue
        near = tree.query(poly, predicate='dwithin', distance=25)
        if any(keys[i] != key and models[keys[i]][1] == floors for i in near):
            continue
        direct = sorted(ids - {None})
        results.append(dict(district=district, name=g['name'], number=number, floors=floors,
                            model=key, evidence='building' if direct else 'address', placeIds=direct,
                            count=g['count']))
    counts = Counter(r['model'] for r in results)
    unique = [r for r in results if counts[r['model']] == 1]
    return sorted(unique, key=lambda r: (-r['count'], r['district'], r['name']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plateau-dir', type=Path, default=LOCAL/'plateau')
    parser.add_argument('--places', type=Path, help='original local Overture Places shard')
    parser.add_argument('--offline', action='store_true', help='never request the public shard')
    parser.add_argument('--refresh', action='store_true', help='recheck even if the report is current')
    args = parser.parse_args()
    local_file = args.places or (LOCAL/SHARD if (LOCAL/SHARD).is_file() else None)
    if local_file and (local_file.name != SHARD or not local_file.is_file() or
                       local_file.stat().st_size != 793874911):
        parser.error(f'Expected the original {RELEASE} STAC shard {SHARD} (793874911 bytes).')
    catalog = node(CATALOG)
    if not catalog['pending']:
        parser.error('No unresolved named buildings with unambiguous floors in the catalog.')
    try:
        paths = list(tile_paths(args.plateau_dir))
        info = [(p.name, p.stat().st_size, p.stat().st_mtime_ns) for _, p in paths]
    except FileNotFoundError as exc:
        parser.error(f'Missing PLATEAU cache {exc.filename}. Use --plateau-dir with complete 2025 tiles.')
    token = hashlib.sha256(Path(__file__).read_bytes() + Path(plateau.__file__).read_bytes())
    token.update((ROOT / 'data/streetGeo.json').read_bytes())
    token.update((ROOT / 'src/building-name.ts').read_bytes())
    token.update((ROOT / 'src/wardGeo.ts').read_bytes())
    token.update(json.dumps([catalog, info]).encode())
    if local_file:
        token.update(str(local_file.stat().st_mtime_ns).encode())
    if OUTPUT.exists() and not args.refresh:
        previous = json.loads(OUTPUT.read_bytes())
        if previous.get('inputHash') == token.hexdigest():
            print('Cached', len(previous['candidates']), 'candidates in', OUTPUT)
            return
    if args.offline and not local_file:
        parser.error(f'No current report. Supply --places /path/to/{SHARD} for offline use.')
    candidates = propose(catalog, paths, local_file)
    report = dict(source=SOURCE, release=RELEASE, inputHash=token.hexdigest(), candidates=candidates)
    with tempfile.NamedTemporaryFile(dir=LOCAL, mode='w', encoding='utf-8', delete=False) as tmp:
        json.dump(report, tmp, ensure_ascii=False, indent=2)
        tmp.write('\n')
    Path(tmp.name).replace(OUTPUT)
    print(len(candidates), 'candidates for review in', OUTPUT)


if __name__ == '__main__':
    main()
