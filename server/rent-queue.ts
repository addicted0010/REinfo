import type { DatabaseSync } from 'node:sqlite'
import type { Details } from './model.ts'
import type { rentDetail } from './rent-detail.ts'
import { priorityListings } from './match-page.ts'
import { detailUsage } from './detail-queue.ts'

export type RentTarget = Details & { id: string }

// Check priority reviews, then ordinary candidates, then verify automatic matches.
// A URL from an old snapshot alone isn't enough.
export function rentWork(db: DatabaseSync, day: string, limit: number, rentLimit: number): RentTarget[] {
  if (!rentLimit || !limit || !day) return []
  const { tried, rentTried } = detailUsage(db, day)
  const remaining = Math.min(limit - tried, rentLimit - rentTried)
  if (remaining <= 0) return []
  const rows = db
    .prepare(
      `SELECT l.id,l.details
    FROM json_each(?) p CROSS JOIN listings l ON l.id=json_extract(p.value,'$[0]')
    CROSS JOIN observations o ON l.id=o.listing_id AND o.date=? AND o.origin='daily'
    LEFT JOIN rent_details d ON d.listing_id=l.id
    WHERE json_extract(l.details,'$.source')='SUUMO' AND json_extract(l.details,'$.kind')='rent'
    AND (d.state IS NULL OR (d.state IN ('missing','failed') AND d.checked<=date(?,'-7 days')))
    ORDER BY l.watch DESC,d.checked IS NOT NULL,json_extract(p.value,'$[1]'),l.id`,
    )
    .all(priorityListings(db, 'rent'), day, day)
  return rows
    .map((r) => ({ ...(JSON.parse(String(r.details)) as Details), id: String(r.id) }))
    .filter(
      (l) =>
        /^suumo-(jnc|bc)-\d+$/.test(l.id) &&
        l.url === 'https://suumo.jp/chintai/' + l.id.slice(6).replace('-', '_') + '/',
    )
    .slice(0, remaining)
}

export function saveRent(
  db: DatabaseSync,
  target: RentTarget,
  day: string,
  parsed: ReturnType<typeof rentDetail>,
) {
  const row = db
    .prepare(
      `SELECT l.details FROM listings l JOIN observations o ON o.listing_id=l.id
      WHERE l.id=? AND o.date=? AND o.origin='daily'`,
    )
    .get(target.id, day)
  if (!row) throw Error('Missing SUUMO rental observation')
  const current: Details = JSON.parse(String(row.details))
  for (const k of [
    'source',
    'kind',
    'building',
    'url',
    'address',
    'area',
    'layout',
    'floor',
    'floors',
    'direction',
    'room',
    'built',
    'balconyArea',
  ] as const)
    if (current[k] !== target[k]) throw Error('Stale SUUMO detail target')
  for (const k of ['floor', 'floors', 'direction', 'room', 'built', 'balconyArea'] as const) {
    if ((current[k] == null || current[k] === '') && parsed[k] != null)
      Object.assign(current, { [k]: parsed[k] })
  }
  if (JSON.stringify(current) !== row.details)
    db.prepare('UPDATE listings SET details=? WHERE id=?').run(JSON.stringify(current), target.id)
  // Rental URLs identify the agency as well as the room. Preserve all
  // original list jobs, saved images, retry counts and attempts for the day.
  const existing = db.prepare('SELECT slot,url FROM image_jobs WHERE listing_id=?').all(target.id)
  const slots = new Set(existing.map((r) => Number(r.slot)))
  const urls = new Set(existing.map((r) => String(r.url)))
  const add = db.prepare('INSERT INTO image_jobs(listing_id,slot,kind,url) VALUES(?,?,?,?)')
  let queued = 0
  for (const image of parsed.images) {
    if (urls.has(image.url)) continue
    const slot = (image.kind === 'plan' ? [0] : [1, 2, 3, 4, 5]).find((n) => !slots.has(n))
    if (slot == null) continue
    add.run(target.id, slot, image.kind, image.url)
    queued++
    slots.add(slot)
    urls.add(image.url)
  }
  if (queued)
    db.prepare(
      `INSERT INTO image_intake(day,added) VALUES(?,?)
   ON CONFLICT(day) DO UPDATE SET added=added+excluded.added`,
    ).run(day, queued)
  db.prepare("INSERT OR REPLACE INTO rent_details VALUES(?,?,'read')").run(target.id, day)
  return queued
}
