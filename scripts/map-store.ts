import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { Details } from '../server/model.ts'
import type { Listing } from '../src/types.ts'
import { wardAddress } from '../src/wardGeo.ts'

export type MapWrite = { id: string; before: Listing; point: NonNullable<Listing['reviewedPoint']> }

// Daily searches add confirmed markers only. Never replace a pin or transfer
// this decision to other records.
function validate({ id, before, point }: MapWrite, current: Details) {
  const fields = [
    'building', 'address', 'source', 'url', 'kind', 'room', 'area', 'floor', 'floors',
    'layout', 'direction', 'built', 'ageYears', 'ageAsOf', 'balconyArea', 'sourcePoint',
  ] as const
  if (before.id !== id || fields.some((k) => !isDeepStrictEqual(before[k], current[k])))
    throw Error('挂牌资料已变化，需重新核对 ' + id)
  if (before.lat != null || before.lng != null || current.lat != null || current.lng != null)
    throw Error('挂牌已有手动坐标 ' + id)

  const { building, address, district, lat, lng, source, reference } = point
  const area = wardAddress(current.address, current.building)
  if (
    !area ||
    area.district !== district ||
    building !== current.building ||
    address !== current.address ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.hypot((lat - area.point.lat) * 111000, (lng - area.point.lng) * 90500) > 1500 ||
    source !== `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` ||
    (reference !== undefined &&
      (!reference.startsWith(district) || !/^(?:[1-9]\d*(?:-[1-9]\d*)?)?$/.test(reference.slice(district.length)))) ||
    Object.keys(point).some(
      (key) => !['building', 'address', 'district', 'lat', 'lng', 'source', 'reference'].includes(key),
    )
  )
    throw Error('无效的 Google 地图楼栋标记 ' + id)
  if (current.reviewedPoint != null && isDeepStrictEqual(current.reviewedPoint, point)) return false
  if (current.reviewedPoint != null || before.reviewedPoint != null) throw Error('挂牌已有核对记录或定位已变化 ' + id)
  return true
}

function writePins(db: DatabaseSync, changes: MapWrite[]) {
  const get = db.prepare('SELECT details FROM listings WHERE id=?')
  const update = db.prepare(
    "UPDATE listings SET details=json_set(details,'$.reviewedPoint',json(?)) WHERE id=? AND details=?",
  )
  const dirty = db.prepare('SELECT 1 FROM match_dirty WHERE id=?')
  const clear = db.prepare('DELETE FROM match_dirty WHERE id=?')
  for (const change of changes) {
    const { id, point } = change
    const original = get.get(id)?.details
    if (!id || typeof original !== 'string') throw Error('找不到挂牌 ' + id)
    const current: Details = JSON.parse(original)
    if (!validate(change, current)) continue
    // The details trigger queues a unit rematch. A marker alone must neither
    // schedule a new rematch nor consume one already queued by the collector.
    const pending = dirty.get(id)
    if (update.run(JSON.stringify(point), id, original).changes !== 1) throw Error('坐标写入冲突 ' + id)
    if (!pending) clear.run(id)
    const saved = JSON.parse(String(get.get(id)?.details))
    if (!isDeepStrictEqual(saved, { ...current, reviewedPoint: point })) throw Error('坐标回读核对失败 ' + id)
  }
}

export function saveReviewedPoints(
  db: DatabaseSync,
  changes: MapWrite[],
  check: () => void,
  record?: () => void,
): void {
  if (!changes.length && !record) return
  if (new Set(changes.map((c) => c.id)).size !== changes.length) throw Error('重复的挂牌编号')
  check()
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
  try {
    if (changes.length) writePins(db, changes)
    // Record the lookup and any human-review request atomically with the pins.
    record?.()
    check()
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
