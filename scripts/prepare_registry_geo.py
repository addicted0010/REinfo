"""Build a private, optional map of building names to possible street numbers.

Download both Tokyo CSV Unicode ZIPs for one month from
https://www.houjin-bangou.nta.go.jp/download/zenken/ and run, for example:
    python3 scripts/prepare_registry_geo.py ~/Downloads/13_tokyo_all_20261130_*.zip

Source: 国税庁法人番号公表サイト（国税庁）, processed locally by RE Info.
https://www.houjin-bangou.nta.go.jp/riyokiyaku/

Reads the existing catalog (REINFO_DATA_DIR or the server's storage settings)
without writing to it. Only local listing names, one consistent 番-号 per name
and district, and counts go into .local/registryGeo.json. Registrations are
address clues, not evidence of a building's coordinates. Rerun after importing
new buildings. Keep both ZIPs and the output out of the public repository.
"""
import csv
import io
import json
import re
import subprocess
import sys
import tempfile
import zipfile
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / '.local/registryGeo.json'


def addresses(files):
    # A partial dataset might suppress a conflicting number for the same name.
    with ExitStack() as stack:
        parts = {}
        for path in files:
            archive = stack.enter_context(zipfile.ZipFile(path))
            [member] = [name for name in archive.namelist() if name.endswith('.csv')]
            match = re.fullmatch(r'13_tokyo_all_(\d{8})_(01|02)\.csv', member)
            if not match or match[2] in parts:
                raise ValueError('Expected Tokyo CSV Unicode parts 01 and 02')
            parts[match[2]] = (match[1], archive, member)
        if parts.keys() != {'01', '02'} or parts['01'][0] != parts['02'][0]:
            raise ValueError('Supply both Tokyo ZIPs from the same month')
        sequence = 0
        for part in sorted(parts):
            _, archive, member = parts[part]
            with archive.open(member) as entry, io.TextIOWrapper(entry, encoding='utf-8-sig', newline='') as src:
                for row in csv.reader(src):
                    sequence += 1
                    if len(row) != 30 or row[0] != str(sequence):
                        raise ValueError(f'Unexpected registry layout at record {sequence}')
                    # Current, active records only. Exclude addresses with missing
                    # glyphs. No organization names or identifiers go to the matcher.
                    if row[23] != '1' or row[18] or row[12]:
                        continue
                    if row[9] == '東京都' and row[10] in ('港区', '品川区'):
                        yield row[10] + row[11]


# Share normalization, spelling aliases and district boundaries with the map.
MATCH = r"""
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultDataDir, storage } from './server/storage.ts'
import { buildingName, compact } from './src/building-name.ts'
import { wardAddress } from './src/wardGeo.ts'

const root = process.env.REINFO_DATA_DIR || defaultDataDir
if (!existsSync(join(root, 'db/reinfo.sqlite'))) throw Error('Existing catalog required')
const db = new DatabaseSync(storage(root).file, { readOnly: true })
const known = new Map()
try {
  for (const { address, building } of db.prepare(`
    SELECT DISTINCT json_extract(details,'$.address') address, json_extract(details,'$.building') building
    FROM listings
  `).iterate()) {
    const area = wardAddress(address || '', building || '')
    const name = buildingName(building || '')
    if (!area || name.length < 5 || /会社|法人|号室|\d+(室|階|f|号)$|\d{3,}$/.test(name)) continue
    const key = area.district + '/' + name
    if (!known.has(key)) known.set(key, { district: area.district, name, numbers: new Set(), hits: new Map() })
    if (area.number) known.get(key).numbers.add(area.number)
  }
} finally {
  db.close()
}

// Require 丁目, 番 and 号. Only remove a room or floor suffix, never
// a wing, a 号棟, a Roman numeral or a one/two-digit building designation.
const residence = /^([^0-9]+(?:[一二三四五六七八九1-9]丁目|[1-9][-ー])[1-9]\d?(?:番地?|の|[-ー])[1-9]\d?)(?:号|[-ー])?(\p{L}.*)$/u
const room = /-?(?<!\d)(?:\d{1,5}(?:号室|室)|\d{1,2}(?:階|f)|\d{3,4}号?)$/
for (const raw of JSON.parse(readFileSync(0, 'utf8'))) {
  const parts = residence.exec(compact(raw))
  if (!parts) continue
  const area = wardAddress(parts[1], '')
  if (!area?.number.includes('-')) continue
  const name = buildingName(parts[2].replace(room, ''))
  const found = known.get(area.district + '/' + name)
  if (found) found.hits.set(area.number, (found.hits.get(area.number) || 0) + 1)
}
const out = Object.create(null)
for (const { district, name, numbers, hits } of known.values()) {
  if (hits.size !== 1) continue
  const [[number, count]] = hits
  if ([...numbers].some(n => n !== number && !number.startsWith(n + '-'))) continue
  out[district] ??= Object.create(null)
  out[district][name] = [number, count]
}
process.stdout.write(JSON.stringify(out))
"""


def main(files):
    result = subprocess.run(['node', '--input-type=module', '-e', MATCH], cwd=ROOT, check=True,
                            input=json.dumps(list(addresses(files)), ensure_ascii=False).encode(),
                            stdout=subprocess.PIPE)
    data = json.loads(result.stdout)
    TARGET.parent.mkdir(exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=TARGET.parent, mode='w', encoding='utf-8', delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
        tmp.write('\n')
    Path(tmp.name).replace(TARGET)
    for ward in ('港区', '品川区'):
        print(ward, sum(len(v) for k, v in data.items() if k.startswith(ward)), 'building names')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1:])
