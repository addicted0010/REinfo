import assert from 'node:assert/strict'
import test from 'node:test'
import { listing } from '../server/model.ts'
import { columns } from '../src/map-columns.ts'
import { snapshot } from '../src/map-history.ts'
import { positionKey, priceDomain, priceLocations } from '../src/map-prices.ts'
import type { Listing } from '../src/types.ts'
import type { Point } from '../src/locations.ts'

const block: Point = { lat: 35.62, lng: 139.72, precision: 'block', source: '' }
const nearby = { ...block, lng: 139.73 }
const day = '2024-04-01'
function row(id: string, building: string, area: number | null, yen: number): Listing {
  const history = [{ date: day, yen }]
  const { details } = listing({ id, building, area, kind: 'rent', history }, 'import')
  return { ...details, history, id, buildingId: building, pageId: id, media: [], watch: false }
}

test('compute prices per square metre within each building and keep shared locations together', () => {
  const rows = [
    row('a1', 'A', 100, 300000),
    row('a2', 'A', 50, 200000),
    row('b1', 'B', 50, 300000),
    row('other', 'A', 40, 140000),
  ]
  const points = new Map(rows.map((l) => [l.id, l.id === 'other' ? nearby : block]))
  const { locations, count } = priceLocations(rows, points)
  assert.deepEqual([locations.size, count], [2, 4])
  const place = locations.get(positionKey(block))!
  assert.equal(place.buildings.size, 2)
  const a = place.buildings.get('A')!
  assert.deepEqual([place.min, place.max, place.count], [3000, 6000, 3])
  assert.deepEqual([a.min, a.max, a.items.length], [3000, 4000, 2])
  assert.equal(locations.get(positionKey(nearby))!.buildings.get('A')!.min, 3500)

  const all = columns(locations, 6000, 14, 800).features
  assert.equal(all.length, 3)
  const [low, high] = all.filter((f) => f.properties!.key === place.key)
  assert.deepEqual(low.geometry, high.geometry)
  assert.equal(low.properties!.bottom, 0)
  assert.ok(low.properties!.top > 0)
  assert.equal(low.properties!.top, high.properties!.bottom)
  assert.equal(high.properties!.top, 2 * low.properties!.top)

  const focused = columns(locations, 6000, 14, 800, place).features
  const tops = focused.filter((f) => f.properties!.key === place.key).map((f) => f.properties!.top)
  assert.deepEqual(tops, [low.properties!.top, high.properties!.top])
})

test('missing areas and locations cannot distort the height scale or produce a column', () => {
  const rows = [row('missing', 'A', null, 500000), row('unknown', 'B', 40, 900000)]
  const history = Object.fromEntries(rows.map((l) => [l.id, l.history]))
  const { peak, points } = priceDomain(rows, history, (l) => (l.id === 'unknown' ? undefined : block))
  const { noArea, unlocated, locations } = priceLocations(rows, points)
  assert.deepEqual([peak, points.size, noArea, unlocated], [0, 0, 1, 1])
  assert.deepEqual(columns(locations, peak, 14, 800).features, [])
})

test('equal rates render one segment and a fixed scale preserves changes across days', () => {
  const rows = [row('a', 'A', 50, 150000), row('b', 'A', 80, 240000)]
  const tomorrow = '2024-04-02'
  const history = {
    a: [...rows[0].history, { date: tomorrow, yen: 300000 }],
    b: rows[1].history,
  }
  const { peak, points } = priceDomain(rows, history, () => block)
  assert.equal(peak, 6000)
  function height(date: string) {
    const { locations } = priceLocations(snapshot(rows, history, date), points)
    const { features } = columns(locations, peak, 14, 800)
    assert.equal(features.length, 1)
    return features[0].properties!.top
  }
  assert.equal(height(tomorrow), height(day) * 2)
})

test('a shared coordinate keeps one centred price range across zoom levels and days', () => {
  const a = row('a', 'A', 40, 80000)
  const b = row('b', 'B', 60, 210000)
  const domain = priceDomain([a, b], { a: a.history, b: b.history }, () => block)
  assert.equal(domain.locationCount, 1)
  const { locations } = priceLocations([a, b], domain.points)
  const next = priceLocations([b], domain.points)
  for (const zoom of [12, 15, 18]) {
    const { features } = columns(locations, domain.peak, zoom, 750)
    assert.equal(features.length, 2)
    const [low, high] = features
    assert.deepEqual(low.geometry, high.geometry)
    assert.ok(Math.abs(low.properties!.top / high.properties!.top - 2000 / 3500) < 1e-10)
    const [sw, , ne] = low.geometry.coordinates[0]
    assert.equal((sw[0] + ne[0]) / 2, block.lng)
    assert.equal((sw[1] + ne[1]) / 2, block.lat)
    const later = columns(next.locations, domain.peak, zoom, 750)
    assert.equal(later.features.length, 1)
    assert.deepEqual(later.features[0].geometry, low.geometry)
    assert.equal(later.features[0].properties!.top, high.properties!.top)
  }
})

test('two matched names for one building share one range and one popup group', () => {
  const tower = { ...block, precision: 'building' as const, source: 'https://www.openstreetmap.org/way/1' }
  const a = row('a', 'Tower East', 60, 180000)
  const b = row('b', 'タワー東棟', 50, 200000)
  const domain = priceDomain([a, b], { a: a.history, b: b.history }, () => tower)
  const { locations, approximate } = priceLocations([a, b], domain.points)
  const groups = locations.get(positionKey(tower))!.buildings
  assert.deepEqual([groups.size, locations.size, approximate], [1, 1, 0])
  const range = groups.get(tower.source)!
  assert.deepEqual([range.min, range.max], [3000, 4000])
})

test('an approximate point remains visibly distinct even alongside a precise pin', () => {
  const a = row('a', 'Tower East', 60, 180000)
  const b = row('b', '建物名非公開', 50, 200000)
  const tower = { ...block, precision: 'building' as const, source: 'verified/1' }
  const points = new Map([
    ['a', tower],
    ['b', block],
  ])
  const exact = priceLocations([a], points)
  const preciseColor = columns(exact.locations, 4000, 16, 750).features[0].properties!.color
  for (const rows of [
    [a, b],
    [b, a],
  ]) {
    const { locations, approximate } = priceLocations(rows, points)
    assert.deepEqual([locations.size, approximate], [1, 1])
    assert.equal(locations.get(positionKey(block))!.point.precision, 'block')
    const { features } = columns(locations, 4000, 16, 750)
    assert.notEqual(features[0].properties!.color, preciseColor)
  }
})
