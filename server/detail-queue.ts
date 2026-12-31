import type { DatabaseSync } from 'node:sqlite'
import { defaultSettings } from '../src/collection-settings.ts'
import { saleReviewGroups } from './match-page.ts'
import { profile } from './match-score.ts'
import type { Details } from './model.ts'
import type { saleDetail } from './sale-detail.ts'
import type { ImageSource } from './suumo.ts'

// The same reader handles lists and details serially. At 20 seconds apart
// a full batch takes about three hours, longer if the host requires it.
export const dailyDetailLimit = defaultSettings.detailLimit
export type SaleTarget = Details & { id: string; beforeRentals?: boolean }

// Include failed requests even when the listing has no parsed details. The
// per-market maximum also accounts for rows made before request logs existed.
export function detailUsage(db: DatabaseSync, day: string) {
  const r = db
    .prepare(
      `SELECT
    max((SELECT count(*) FROM sale_details WHERE checked=? AND state!='archive'),
        count(*) FILTER (WHERE rental=0)) sale,
    max((SELECT count(*) FROM rent_details WHERE checked=?),
        count(*) FILTER (WHERE rental=1)) rent
    FROM suumo_requests WHERE day=? AND resource='detail'`,
    )
    .get(day, day, day)!
  const saleTried = Number(r.sale),
    rentTried = Number(r.rent)
  return { day, saleTried, rentTried, tried: saleTried + rentTried }
}

const salesFrom = `
    FROM listings l JOIN observations o ON o.listing_id=l.id
    LEFT JOIN sale_details d ON d.listing_id=l.id`
const dailySalesWhere = `
    WHERE o.origin='daily' AND o.date=? AND l.id GLOB 'suumo-nc-[0-9]*'
      AND json_extract(l.details,'$.source')='SUUMO' AND json_extract(l.details,'$.kind')='sale'`
const dailySales = salesFrom + dailySalesWhere

export function detailProgress(db: DatabaseSync, limit = dailyDetailLimit) {
  // A partial crawl can look like a sudden drop in inventory. Wait for both
  // wards to reach their final page (the page count can change during a run).
  const days = db
    .prepare(
      `
    WITH wards AS (
      SELECT day,ward,sum(added) added FROM captures
      WHERE source='SUUMO' AND kind='sale' AND ward IN ('shinagawa','minato')
      GROUP BY day,ward HAVING min(page)=1 AND count(*)=max(page) AND max(page>=total)
    )
    SELECT day,sum(added) added FROM wards GROUP BY day HAVING count(*)=2
    ORDER BY day DESC LIMIT 8`,
    )
    .all()
  if (!days.length) return undefined
  const day = String(days[0].day)
  // Count first sightings, excluding the initial import and days after a gap.
  const oneDay = 86400000
  const samples = days.slice(0, -1).filter((row, i) => {
    const date = Date.parse(String(row.day))
    return Date.parse(day) - date < 7 * oneDay && date - Date.parse(String(days[i + 1].day)) === oneDay
  })
  const added = samples.reduce((sum, row) => sum + Number(row.added), 0)
  const sampleDays = samples.length
  const capacity = limit * sampleDays - added
  const row = db
    .prepare(
      `
    SELECT count(*) total,
      count(*) FILTER (WHERE d.state IS NULL) unseen,
      count(*) FILTER (WHERE d.state IS NULL AND instr(json_extract(l.details,'$.url'),'/sc_shinagawa/')) shinagawa,
      count(*) FILTER (WHERE d.state IS NULL AND instr(json_extract(l.details,'$.url'),'/sc_minato/')) minato,
      count(*) FILTER (WHERE d.state IN ('read','archive')
        AND json_extract(l.details,'$.floor') IS NOT NULL
        AND json_extract(l.details,'$.floors') IS NOT NULL
        AND nullif(json_extract(l.details,'$.direction'),'') IS NOT NULL) complete
    ${dailySales}`,
    )
    .get(day)!
  const total = Number(row.total),
    unseen = Number(row.unseen),
    complete = Number(row.complete)
  return {
    day,
    limit,
    tried: detailUsage(db, day).saleTried,
    total,
    unseen,
    complete,
    unresolved: total - unseen - complete,
    shinagawa: Number(row.shinagawa),
    minato: Number(row.minato),
    sampleDays,
    avgNew: sampleDays ? added / sampleDays : null,
    estimateDays: !unseen ? 0 : capacity > 0 ? Math.ceil((unseen * sampleDays) / capacity) : null,
  }
}

function salePriorities(db: DatabaseSync) {
  const groups = saleReviewGroups(db)
  const rows = db
    .prepare('SELECT id,details FROM listings WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...new Set(groups.flatMap((group) => group.ids))]))
  const profiles = new Map(rows.map((r) => [String(r.id), profile(JSON.parse(String(r.details)))]))
  const priorities = new Map<string, number>()
  for (const { ids, sameTerms } of groups) {
    const missing = ids.filter((id) => profiles.get(id)!.floor == null)
    if (!missing.length) continue
    // Address precision only breaks ties in the queue. The matcher already
    // ruled out conflicting address components, including across a group.
    const first = profiles.get(ids[0])!
    const sameAddress = ids.every((id) => {
      const p = profiles.get(id)!
      return p.ward && p.town && p.numbers.length > 0 && p.numbers.length === first.numbers.length
    })
    const rank = !sameTerms ? 4 : missing.length > 1 ? 3 : sameAddress ? 1 : 2
    for (const id of missing) priorities.set(id, Math.min(rank, priorities.get(id) ?? rank))
  }
  return priorities
}

// Preserve only untried final checks from the most recent complete list.
// This affects order only. All requests still require today's listing.
export function preserveSaleReviews(db: DatabaseSync) {
  const day = detailProgress(db)?.day
  if (!day) return
  const priorities = salePriorities(db)
  const save = db.prepare('INSERT OR IGNORE INTO sale_review_queue VALUES(?,?)')
  for (const { id } of db.prepare(`SELECT l.id ${dailySales} AND d.checked IS NULL`).all(day)) {
    const rank = priorities.get(String(id))
    if (rank === 1 || rank === 2) save.run(id, rank)
  }
}

export function detailWork(db: DatabaseSync, day: string, limit = dailyDetailLimit): SaleTarget[] {
  const remaining = limit - detailUsage(db, day).tried
  if (remaining <= 0) return []
  const priorities = salePriorities(db)
  const rows = db
    .prepare(
      `
    WITH priorities AS MATERIALIZED (
      SELECT json_extract(value,'$[0]') id,json_extract(value,'$[1]') rank FROM json_each(?)
    ), candidates AS (
      SELECT a,b FROM match_pairs WHERE (state='pending' OR
        (state='confirmed' AND automatic=1 AND instr(reasons,'"exactListing"')>0))
      AND a GLOB 'suumo-nc-[0-9]*' AND b GLOB 'suumo-nc-[0-9]*'
    )
    SELECT l.id,l.details,(l.watch OR q.priority IS NOT NULL OR p.rank<=2) early
    ${salesFrom}
    LEFT JOIN sale_review_queue q ON q.listing_id=l.id AND json_extract(l.details,'$.floor') IS NULL
    LEFT JOIN priorities p ON p.id=l.id
    ${dailySalesWhere}
      AND (d.checked IS NULL OR (d.state IN ('missing','failed') AND d.checked<=date(?,'-7 days')))
    ORDER BY l.watch DESC,q.priority NULLS LAST,p.rank NULLS LAST,d.checked IS NOT NULL,
      NOT EXISTS(SELECT 1 FROM observations prev WHERE prev.listing_id=l.id AND prev.date<o.date) DESC,
      l.id IN (SELECT a FROM candidates UNION SELECT b FROM candidates) DESC,
      l.rowid`,
    )
    .iterate(JSON.stringify([...priorities]), day, day)
  const targets: SaleTarget[] = []
  for (const row of rows) {
    const id = String(row.id)
    const details: Details = JSON.parse(String(row.details))
    if (!/^suumo-nc-\d+$/.test(id)) continue
    const suffix = '/nc_' + id.slice('suumo-nc-'.length) + '/'
    if (
      !['shinagawa', 'minato'].some(
        (ward) => details.url === 'https://suumo.jp/ms/chuko/tokyo/sc_' + ward + suffix,
      )
    )
      continue
    targets.push({ ...details, id, beforeRentals: !!row.early })
    if (targets.length >= remaining) break
  }
  return targets
}

// Use only the published image file for this listing. Request a larger
// rendition, without retaining the small list card's fixed aspect ratio.
function rendition(image: ImageSource) {
  const u = new URL(image.url)
  u.searchParams.set('w', image.kind === 'plan' ? '1200' : '1000')
  u.searchParams.delete('h')
  return u.href
}

function replacePreviews(db: DatabaseSync, id: string, day: string, images: ImageSource[]) {
  if (!images.length) return 0
  const existing = db.prepare('SELECT slot,url,attempted,state FROM image_jobs WHERE listing_id=?').all(id)
  const keep = existing.filter((r) => r.attempted != null || r.state !== 'pending')
  const occupied = new Set(keep.map((r) => Number(r.slot)))
  const used = new Set(keep.map((r) => new URL(String(r.url)).searchParams.get('src')))
  // Do not recreate attempts or disturb saved images and user uploads.
  const removed = Number(
    db.prepare("DELETE FROM image_jobs WHERE listing_id=? AND state='pending' AND attempted IS NULL").run(id)
      .changes,
  )
  const add = db.prepare('INSERT INTO image_jobs(listing_id,slot,kind,url) VALUES(?,?,?,?)')
  let inserted = 0
  for (const image of images) {
    const file = new URL(image.url).searchParams.get('src')
    if (used.has(file) && image.kind === 'photo') continue
    const slot = (image.kind === 'plan' ? [0] : [1, 2, 3, 4, 5]).find((s) => !occupied.has(s))
    if (slot === undefined) continue
    add.run(id, slot, image.kind, rendition(image))
    occupied.add(slot)
    inserted++
  }
  const fresh = Math.max(0, inserted - removed)
  if (removed > inserted)
    db.prepare(
      `INSERT INTO image_retired(day,removed) VALUES(?,?)
    ON CONFLICT(day) DO UPDATE SET removed=removed+excluded.removed`,
    ).run(day, removed - inserted)
  if (fresh)
    db.prepare(
      `INSERT INTO image_intake(day,added) VALUES(?,?)
    ON CONFLICT(day) DO UPDATE SET added=added+excluded.added`,
    ).run(day, fresh)
  return inserted
}

export function saveDetail(
  db: DatabaseSync,
  target: SaleTarget,
  day: string,
  parsed: ReturnType<typeof saleDetail>,
) {
  const row = db
    .prepare(
      `SELECT details FROM listings l JOIN observations o ON o.listing_id=l.id
     WHERE l.id=? AND o.date=? AND o.origin='daily'`,
    )
    .get(target.id, day)
  if (!row) throw Error('Missing SUUMO sale observation')
  const current: Details = JSON.parse(String(row.details))
  for (const field of ['source', 'kind', 'building', 'url', 'address', 'area', 'layout', 'built'] as const)
    if (current[field] !== target[field]) throw Error('Stale SUUMO detail target')
  for (const field of ['floor', 'floors', 'direction'] as const)
    if (current[field] != null && parsed[field] != null && current[field] !== parsed[field])
      throw Error('SUUMO conflicting existing details')
  current.floor ??= parsed.floor
  current.floors ??= parsed.floors
  current.direction ||= parsed.direction
  if (current.lat == null && current.lng == null && parsed.sourcePoint)
    current.sourcePoint ??= parsed.sourcePoint
  if (current.floor && current.floors && current.floor > current.floors)
    throw Error('SUUMO inconsistent floor count')
  if (JSON.stringify(current) !== row.details)
    db.prepare('UPDATE listings SET details=? WHERE id=?').run(JSON.stringify(current), target.id)
  const queued = replacePreviews(db, target.id, day, parsed.images)
  db.prepare(`INSERT OR REPLACE INTO sale_details(listing_id,checked,state) VALUES(?,?,'read')`).run(
    target.id,
    day,
  )
  return queued
}
