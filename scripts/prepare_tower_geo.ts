// Offline, private vicinity references. Save the unfiltered public HTML from
// https://towers.select/tokyo/landprice/ and run
//   node scripts/prepare_tower_geo.ts /path/to/tokyo-landprice.html
// Requires the two e-Stat 2020 census ZIPs in .local/building-geo/ and the
// uv dependency cache used by scripts/prepare_building_geo.py. No portal,
// listing or network access. Keep both the page and output out of distributions.
// Only buildings[] is relevant. Land-price survey coordinates are unrelated.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from '../src/html.ts'
import { buildingName } from '../src/building-name.ts'
import type { References } from '../src/locations.ts'
import { wardAddress } from '../src/wardGeo.ts'

const source = 'https://towers.select/tokyo/landprice/'
const local = join(import.meta.dirname, '../.local')
const wards = { 港区: 'minato-ku', 品川区: 'shinagawa-ku' } as const
type Entry = { city_name: string; name: string; lat: number; lon: number; url: string }
type Points = Record<string, Record<string, [number, number]>>

// A complex-wide label, construction site or a pin on another building is
// insufficient even if it has a unique spelling in the tower directory.
const exclude = new Set(
  [
    '白金ザ・スカイ',
    '白金タワー',
    '高輪ザ・レジデンス',
    'パークハウス オー・タワー',
    'グリーンプリズムタワー',
    'Jタワー西大井',
    'シティタワー武蔵小山',
    '品川Vタワー',
    'オーベルグランディオ品川勝島',
    '品川シーサイドレジデンス',
    '品川シーサイドビュータワーI',
    '品川シーサイドビュータワーII',
    'OIMACHI TRACKS RESIDENCE',
    '赤坂溜池タワーレジデンス',
    'パークタワー品川天王洲',
    'ブランズタワー大崎',
    'シティタワー東京田町',
  ].map(buildingName),
)

// Use the actual district boundary, not the distance from its centroid.
function districts(rows: Entry[]): (string | null)[] {
  const check = `
import json, sys, shapefile
from shapely import Point, STRtree
from shapely.geometry import shape

zones, names = [], []
for code in ('13103', '13109'):
    with shapefile.Reader(f'census{code}.zip', encoding='cp932') as source:
        for item in source.iterShapeRecords():
            ward, town = item.record['CITY_NAME'], item.record['S_NAME']
            if ward and town:
                zones.append(shape(item.shape.__geo_interface__))
                names.append(ward + town)
index = STRtree(zones)
result = []
for lng, lat in json.load(sys.stdin):
    hits = index.query(Point(lng, lat), predicate='within')
    result.append(names[hits[0]] if len(hits) == 1 else None)
print(json.dumps(result))
`
  return JSON.parse(
    execFileSync(
      'uv',
      ['run', '--offline', '--with', 'pyshp>=2.3', '--with', 'shapely>=2', 'python', '-c', check],
      {
        cwd: join(local, 'building-geo'),
        input: JSON.stringify(rows.map((r) => [r.lon, r.lat])),
        encoding: 'utf8',
      },
    ),
  )
}

function distance(a: Entry, lat: number, lon: number) {
  return Math.hypot((a.lat - lat) * 111000, (a.lon - lon) * 90500)
}

export function towerPoints(html: string): Points {
  const $ = load(html)
  const one = (selector: string) => {
    const el = $(selector)
    if (el.length !== 1) throw Error('Missing or ambiguous map page element ' + selector)
    return el
  }
  const script = one('[id="landprice-map-data"]')
  if (
    one('link[rel="canonical"]').attr('href') !== source ||
    one('meta[property="og:url"]').attr('content') !== source ||
    !script.is('script[type="application/json"]:not([src])')
  )
    throw Error('Expected the unfiltered Tokyo land-price map from TOWERS.SELECT')
  const data = JSON.parse(script.text())
  const all: Entry[] = data.buildings
  if (data.map?.available !== true || !Array.isArray(all)) throw Error('Missing Tokyo tower map')
  const names = new Map<string, number>()
  for (const r of all) {
    if (
      !r ||
      typeof r.name !== 'string' ||
      typeof r.city_name !== 'string' ||
      typeof r.url !== 'string' ||
      !Number.isFinite(r.lat) ||
      !Number.isFinite(r.lon) ||
      r.lat < 35.5 ||
      r.lat > 35.85 ||
      r.lon < 139.5 ||
      r.lon > 140
    )
      throw Error('Unexpected Tokyo tower record')
    const key = buildingName(r.name)
    names.set(key, (names.get(key) ?? 0) + 1)
  }
  const rows = all.filter((r) => Object.hasOwn(wards, r.city_name))
  const zones = districts(rows)
  const points: Points = {}
  const ways: References['buildings'] = JSON.parse(
    readFileSync(join(import.meta.dirname, '../data/buildingGeo.json'), 'utf8'),
  )
  for (const [i, r] of rows.entries()) {
    const ward = r.city_name as keyof typeof wards
    const district = wardAddress(ward, r.name)?.district
    const name = buildingName(r.name)
    if (!district || district !== zones[i] || !name || names.get(name) !== 1 || exclude.has(name)) continue
    if (
      /仮称|計画|再開発|新築工事/.test(name) ||
      !new RegExp('^/tokyo/' + wards[ward] + '/[a-z0-9-]+/$').test(r.url)
    )
      continue
    // Reject both sides of collisions, including near-coincident map points.
    if (all.some((other) => other !== r && (other.url === r.url || distance(r, other.lat, other.lon) < 15)))
      continue
    const matches = (ways[district] ?? []).filter((way) => way[3].some((s) => buildingName(s) === name))
    if (matches.length > 1 || matches.some((way) => distance(r, way[1] / 1e6, way[2] / 1e6) > 50)) continue
    points[district] ??= {}
    points[district][name] = [r.lat, r.lon]
  }
  if (Object.keys(wards).some((ward) => !Object.keys(points).some((d) => d.startsWith(ward))))
    throw Error('Incomplete coverage of the target wards')
  return points
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw Error('Expected one local Tokyo map HTML file')
  const points = towerPoints(readFileSync(process.argv[2], 'utf8'))
  const file = join(local, 'towerGeo.json')
  const temp = file + '.' + process.pid
  mkdirSync(local, { recursive: true, mode: 0o700 })
  writeFileSync(temp, JSON.stringify(points) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(temp, file)
  console.log(
    Object.values(points).reduce((n, entries) => n + Object.keys(entries).length, 0),
    'tower references',
  )
}
