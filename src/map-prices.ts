import type { Listing } from './types.ts'
import { atBuilding, type Point } from './locations.ts'
import type { Histories } from './map-history.ts'

export function unitPrice(l: Listing) {
  return l.area && l.area > 0 ? l.history[0].yen / l.area : 0
}

export type PriceRange = { min: number; max: number }
export type PriceBuilding = PriceRange & { key: string; name: string; items: Listing[] }
export type PriceLocation = PriceRange & {
  key: string
  point: Point
  buildings: Map<string, PriceBuilding>
  count: number
}

export function buildingKey(l: Listing, p?: Point) {
  if (p?.pinId && p.provider !== 'OSM') return p.pinId
  if (p?.modelId) return p.modelId
  // Different aliases of the same matched outline share a single price range.
  if (p?.precision === 'building' && p.source) return p.source
  return l.buildingId || l.building.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}
export const positionKey = (p: Point) => p.lat + ',' + p.lng

// Compute a single scale for the whole timeline. Moving the camera or choosing
// another day must never re-normalize prices to that day's highest listing.
export function priceDomain(rows: Listing[], history: Histories, locate: (l: Listing) => Point | undefined) {
  const points = new Map<string, Point>()
  const positions = new Set<string>()
  let peak = 0
  for (const l of rows) {
    if (!l.area || l.area <= 0) continue
    const p = locate(l)
    if (!p || Math.abs(p.lat) > 85.051129) continue
    points.set(l.id, p)
    positions.add(positionKey(p))
    if (Object.hasOwn(history, l.id)) {
      for (const q of history[l.id]) peak = Math.max(peak, q.yen / l.area)
    }
  }
  return { peak, points, locationCount: positions.size }
}

export function priceLocations(rows: Listing[], points: Map<string, Point>) {
  const locations = new Map<string, PriceLocation>()
  let count = 0,
    months = 0,
    approximate = 0,
    noArea = 0,
    unlocated = 0
  for (const l of rows) {
    const price = unitPrice(l)
    if (!price) {
      noArea++
      continue
    }
    const point = points.get(l.id)
    if (!point) {
      unlocated++
      continue
    }
    const key = positionKey(point)
    let location = locations.get(key)
    if (!location) {
      location = { key, point, buildings: new Map(), min: price, max: price, count: 0 }
      locations.set(key, location)
      if (!atBuilding(point)) approximate++
    } else if (atBuilding(location.point) && !atBuilding(point)) {
      // A precise pin cannot certify the other listings sharing its coordinates.
      location.point = point
      approximate++
    }
    const id = buildingKey(l, point)
    let building = location.buildings.get(id)
    if (!building) {
      building = { key: id, name: l.building, items: [], min: price, max: price }
      location.buildings.set(id, building)
    }
    building.items.push(l)
    building.min = Math.min(building.min, price)
    building.max = Math.max(building.max, price)
    location.min = Math.min(location.min, price)
    location.max = Math.max(location.max, price)
    location.count++
    if (l.history[0].date.length === 7) months++
    count++
  }
  return { locations, count, months, noArea, unlocated, approximate }
}
