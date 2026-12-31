import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { storage, defaultDataDir } from '../server/storage.ts'
import { mapReferences } from '../server/map-references.ts'
import { buildingName } from '../src/building-name.ts'
import { atBuilding, createLocator, locationLabel, reviewedAddresses, type Point, type References } from '../src/locations.ts'
import { wardAddress } from '../src/wardGeo.ts'
import { mapSearch } from '../src/map-search.ts'
import type { Listing } from '../src/types.ts'
import { reviewKey } from './map-batch.ts'

export const localDir = join(import.meta.dirname, '../.local')
export const verified = new Set(
  reviewedAddresses.flatMap(({ district, names }) => names.map((name) => reviewKey({ district, name }))),
)

// The scheduler runs even when the UI is closed. Open an existing catalog only;
// constructing Store would also import fixtures and trigger unrelated matching.
export function openCatalog(readOnly = true) {
  const guard = storage(process.env.REINFO_DATA_DIR || defaultDataDir)
  if (!existsSync(guard.file)) throw Error('未找到 RE Info 挂牌库')
  return { db: new DatabaseSync(guard.file, { readOnly }), check: guard.check }
}

export async function loadReferences(dir = localDir): Promise<References> {
  const data = async (name: string) =>
    JSON.parse(await readFile(join(import.meta.dirname, '../data', name + '.json'), 'utf8'))
  const [buildings, streets, models, extra] = await Promise.all([
    data('buildingGeo'), data('streetGeo'), data('plateauGeo'), mapReferences(dir),
  ])
  return { buildings, streets, models, ...extra }
}

// Only details and IDs enter the locator. Never send this collection to the browser.
export function listingRows(db: DatabaseSync): Listing[] {
  return db.prepare('SELECT id, details FROM listings ORDER BY rowid').all().map(({ id, details }) => ({
    ...JSON.parse(String(details)), id: String(id), pageId: '', history: [], media: [], watch: false,
  }))
}

type Search = NonNullable<ReturnType<typeof mapSearch>>
export type Group = {
  rows: Listing[]
  search: Search
  names: Map<string, number>
  labels: Map<string, number>
  floors: Set<number>
  count: number
}
type Place = { point: Point; names: Set<string>; district: string; count: number }

export function mapCatalog(rows: Listing[], refs: References) {
  const locate = createLocator(rows, refs)
  const matched = new Map<string, Place>()
  const groups = new Map<string, Group>()
  const leads = new Set<string>()
  let total = 0
  for (const row of rows) {
    const point = locate(row)
    if (point?.precision === 'building') {
      const key = point.lat + ',' + point.lng
      const district = point.via === 'listing' && row.reviewedPoint
        ? row.reviewedPoint.district
        : wardAddress(row.address, row.building)?.district ?? ''
      const group = matched.get(key) ?? { point, names: new Set<string>(), district, count: 0 }
      // A later association can appear earlier in listing order than the original.
      if (group.point.via === 'listing' && point.via !== 'listing') {
        group.point = point
        group.district = district
      }
      group.names.add(row.building.normalize('NFKC').trim())
      group.count++
      matched.set(key, group)
      continue
    }
    if (atBuilding(point)) continue
    const search = mapSearch(row)
    if (!search) continue
    const key = reviewKey(search)
    const hint = refs.registry?.[search.district]?.[buildingName(search.name)]
    if (row.floors && hint && refs.models?.[search.district]?.[hint[0] + '/' + row.floors]) leads.add(key)
    const group: Group = groups.get(key) ?? {
      rows: [],
      search,
      names: new Map(),
      labels: new Map(),
      floors: new Set(),
      count: 0,
    }
    group.rows.push(row)
    if (row.floors) group.floors.add(row.floors)
    const frequency = (group.names.get(search.name) ?? 0) + 1
    group.names.set(search.name, frequency)
    if (frequency > (group.names.get(group.search.name) ?? 0)) group.search = search
    const label = point ? locationLabel(point, (zh) => zh) : '暂无定位'
    group.labels.set(label, (group.labels.get(label) ?? 0) + 1)
    group.count++
    groups.set(key, group)
    total++
  }

  // Keep individual listing IDs, private address suffixes and prices out of exports.
  const queue = Array.from(groups.values(), ({ search, count, labels }) => ({
    name: search.name,
    district: search.district,
    web: search.web,
    google: search.google,
    yahoo: search.yahoo,
    count,
    precision: Array.from(labels, ([label, n]) => (labels.size === 1 ? label : label + ' × ' + n)).join('、'),
  })).sort(
    (a, b) =>
      b.count - a.count || a.district.localeCompare(b.district, 'ja') || a.name.localeCompare(b.name, 'ja'),
  )
  return { matched, groups, leads, total, queue }
}

export async function days(dir: string, file: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(join(dir, file), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return {}
  }
}
export const historyFile = 'map-review-days.json'
export const checksFile = 'map-checked-days.json'

export async function save(dir: string, file: string, text: string) {
  const output = join(dir, file)
  const temp = output + '.' + randomBytes(12).toString('hex')
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
    await rename(temp, output)
  } finally {
    await rm(temp, { force: true })
  }
}

export function csvCell(value: string | number) {
  const clean = String(value)
    .replace(/[\r\n\t]/g, ' ')
    .trim()
  return '"' + (/^[=+@-]/.test(clean.normalize('NFKC')) ? "'" : '') + clean.replaceAll('"', '""') + '"'
}
