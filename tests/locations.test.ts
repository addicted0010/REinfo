import assert from 'node:assert/strict'
import test from 'node:test'
import { listing } from '../server/model.ts'
import { atBuilding, createLocator, locationLabel, point, type References } from '../src/locations.ts'
import { snapshot } from '../src/map-history.ts'
import type { Listing } from '../src/types.ts'
import { wardAddress } from '../src/wardGeo.ts'

const district = '品川区大崎一丁目'
const name = '架空ハイツＡ棟'
const streets: References['streets'] = {
  [district]: {
    '2': [35619000, 139730000],
    '2-3': [35619100, 139730100],
    '2-4': [35619200, 139730200],
    '21': [35620000, 139730000],
  },
}
function home(id: string, address = district, building = name): Listing {
  const history = [{ date: '2024-04-01', yen: 120000 }]
  const { details } = listing({ id, building, address, kind: 'rent', history }, 'import')
  return { ...details, id, pageId: id, history, watch: false, media: [] }
}

test('ward addresses distinguish 丁目, 番 and 号 and leave ambiguous suffixes unspecified', () => {
  for (const raw of ['〒141-0032 東京都品川区大崎１－２－３', district + '2番地3号', '品川区大崎1丁目2の3']) {
    const address = wardAddress(raw, '')!
    assert.equal(address.district, district)
    assert.equal(address.number, '2-3')
  }
  assert.equal(wardAddress('港区麻布永坂町１６番４号', '')?.number, '16-4')
  assert.equal(wardAddress('港区麻布十番3-2', '')?.number, '2')
  assert.equal(wardAddress(district + '2番', '')?.number, '2')
  assert.equal(wardAddress(district + '2-3-405', '')?.number, '')
  assert.equal(wardAddress('品川区大崎1', '')?.number, '')
  assert.equal(wardAddress('品川区大崎10-2-3', ''), undefined)
})

test('a building needs a matching district and wing, and duplicate aliases of one way count once', () => {
  const a = home('a')
  const other = home('other', '品川区大崎二丁目')
  const ward = home('ward', '港区三田一丁目')
  const wing = home('wing', district, '架空ハイツB棟')
  const locate = createLocator([a, other, ward, wing], {
    buildings: { [district]: [[100, 35619001, 139730002, ['架空・ハイツ a棟', name]]] },
    streets,
  })
  const p = locate(a)!
  assert.deepEqual([p.precision, p.lat, p.lng], ['building', 35.619001, 139.730002])
  assert.ok(atBuilding(p))
  for (const l of [other, ward, wing]) assert.equal(locate(l)?.precision, 'block')
  const known = '大崎ウエストシティタワーズW棟'
  assert.ok(atBuilding(point(home('right', '品川区大崎２', known))))
  assert.equal(point(home('wrong', district, known))?.precision, 'block')
})

test('an ambiguous way name cannot pick a building or transfer another listing’s address', () => {
  const a = home('a')
  const b = home('b', district + '2番3号')
  const locate = createLocator([a, b], {
    buildings: {
      [district]: [
        [100, 35619001, 139730002, [name]],
        [101, 35619101, 139730102, [name, '架空ハイツＡ棟']],
      ],
    },
    streets,
  })
  assert.equal(locate(a)?.precision, 'block')
  assert.equal(locate(b)?.precision, 'address')
  assert.equal(locate(b)?.inferred, false)
})

test('full numbers resolve a door, partial and unknown house numbers fall back to a street', () => {
  const full = home('full', district + '2番3号')
  const partial = home('partial', district + '2番')
  const unknown = home('unknown', district + '2-99')
  const locate = createLocator([full, partial, unknown], { buildings: {}, streets })
  assert.equal(locate(full)?.reference, district + '2-3')
  for (const l of [partial, unknown]) {
    assert.equal(locate(l)?.precision, 'street')
    assert.equal(locate(l)?.reference, district + '2')
    assert.equal(atBuilding(locate(l)), false)
  }
})

test('consistent same-name numbers can complete a location across catalog filters and date snapshots', () => {
  const a = home('a')
  const b = home('b', district + '2番')
  const c = { ...home('c', district + '2番3号', '架空ハイツ a棟'), kind: 'sale' as const }
  const other = home('other', '品川区大崎二丁目2-4')
  for (const rows of [
    [a, b, c, other],
    [other, c, b, a],
  ]) {
    const locate = createLocator(rows, { buildings: {}, streets })
    for (const l of [a, b, c]) {
      assert.equal(locate(l)?.reference, district + '2-3')
      assert.equal(locate(l)?.inferred, l !== c)
    }
    const histories = { a: [...a.history, { date: '2024-04-03', yen: 90000 }] }
    for (const day of ['2024-04-01', '2024-04-03']) {
      const [dated] = snapshot([a], histories, day)
      assert.deepEqual(locate(dated), locate(a))
    }
  }
})

test('conflicting numbers and anonymous names never transfer locations', () => {
  const a = home('a')
  const b = home('b', district + '2-3')
  for (const suffix of ['2-4', '21']) {
    const c = home('c', district + suffix)
    const locate = createLocator([a, b, c], {
      buildings: { [district]: [[100, 35619001, 139730002, [name]]] },
      streets,
    })
    assert.equal(locate(a)?.precision, 'block')
    assert.equal(locate(b)?.reference, district + '2-3')
    assert.equal(locate(c)?.reference, district + suffix)
  }
  for (const label of ['建物名非公開', 'マンション', '大崎駅 徒歩5分']) {
    const missing = home('missing', district, label)
    const numbered = home('numbered', district + '2-3', label)
    const locate = createLocator([missing, numbered], {
      buildings: { [district]: [[100, 35619001, 139730002, [label]]] },
      streets,
    })
    assert.equal(locate(missing)?.precision, 'block')
    assert.equal(locate(numbered)?.precision, 'address')
  }
})

test('a conflicting OSM address or distant outline cannot override an explicit house number', () => {
  const a = home('a')
  const b = home('b', district + '2-3')
  const ways: References['buildings'][string] = [
    [100, 35619100, 139730100, [name], '2-4'],
    [101, 35622000, 139730100, [name], '2-3'],
  ]
  for (const way of ways) {
    const locate = createLocator([a, b], { buildings: { [district]: [way] }, streets })
    assert.equal(locate(a)?.precision, 'block')
    assert.equal(locate(b)?.precision, 'address')
  }
})

test('manual and SUUMO vicinity pins belong to one listing only and distant pins are ignored', () => {
  const manual = { ...home('manual'), lat: 35.619, lng: 139.731 }
  const nearby = { ...home('near'), source: 'SUUMO', sourcePoint: { lat: 35.62, lng: 139.73 } }
  const far = { ...home('far'), source: 'SUUMO', sourcePoint: { lat: 35.65, lng: 139.75 } }
  const other = home('other')
  const locate = createLocator([manual, nearby, far, other], { buildings: {}, streets })
  assert.equal(locate(manual)?.precision, 'manual')
  assert.ok(atBuilding(locate(manual)))
  assert.equal(locate(nearby)?.precision, 'nearby')
  assert.equal(atBuilding(locate(nearby)), false)
  for (const l of [far, other]) assert.equal(locate(l)?.precision, 'block')
})

test('OSM relations and ways have separate IDs and a relation keeps its own evidence link', () => {
  const a = home('a')
  const relation: References['buildings'][string][number] = ['relation/21', 35619100, 139730100, [name]]
  const buildings = { [district]: [relation] }
  const p = createLocator([a], { buildings, streets })(a)!
  assert.ok(atBuilding(p))
  assert.equal(p.source, 'https://www.openstreetmap.org/relation/21')
  buildings[district].push([21, 35619100, 139730100, [name]])
  assert.equal(createLocator([a], { buildings, streets })(a)?.precision, 'block')
})

test('registry clues cannot certify buildings or override a known door, conflict, or unnamed listing', () => {
  const registry = {
    [district]: { 架空ハイツa棟: ['2-3', 2] as [string, number], '': ['2-3', 1] as [string, number] },
  }
  const refs = { buildings: {}, streets, registry }
  const a = home('a')
  const b = home('b', district + '2番')
  const anonymous = home('anon', district, '建物名非公開')
  const other = home('other', district, '架空ハイツB棟')
  const locate = createLocator([a, b, anonymous, other], refs)
  for (const l of [a, b]) {
    assert.equal(locate(l)?.precision, 'address')
    assert.equal(locate(l)?.via, 'registry')
    assert.equal(locate(l)?.reference, district + '2-3')
    assert.equal(atBuilding(locate(l)), false)
  }
  for (const l of [anonymous, other]) assert.equal(locate(l)?.precision, 'block')
  const door = home('door', district + '2-4')
  const numbered = createLocator([a, door], refs)
  assert.equal(numbered(door)?.reference, district + '2-4')
  assert.equal(numbered(a)?.reference, district + '2-4')
  const different = home('different', district + '21')
  const conflict = createLocator([a, door, different], refs)
  assert.equal(conflict(a)?.precision, 'block')
  assert.equal(conflict(different)?.reference, district + '21')
})

test('tower directory pins stay approximate and cannot overrule a door or an ambiguous outline', () => {
  const a = home('a')
  const b = home('b', district + '2-3')
  const towers: References['towers'] = { [district]: { 架空ハイツa棟: [35.62, 139.73] } }
  const refs = { buildings: {}, streets, towers }
  const p = createLocator([a], refs)(a)!
  assert.equal(p.precision, 'nearby')
  assert.equal(p.via, 'tower')
  assert.equal(atBuilding(p), false)
  assert.equal(createLocator([a, b], refs)(a)?.precision, 'address')
  const buildings: References['buildings'] = { [district]: [[1, 35619000, 139730000, [name]]] }
  assert.equal(createLocator([a], { ...refs, buildings })(a)?.precision, 'building')
  buildings[district].push([2, 35619001, 139730001, [name]])
  assert.equal(createLocator([a], { ...refs, buildings })(a)?.precision, 'block')
  towers[district]['架空ハイツa棟'] = [35.66, 139.79]
  assert.equal(createLocator([a], refs)(a)?.precision, 'block')
})

test('a local street or door hint is approximate and never participates in building matching', () => {
  const a = home('a')
  const door = home('door', district + '2-3')
  const key = district + '/架空ハイツa棟'
  const source = 'https://example.org/building'
  const refs: References = {
    buildings: {}, streets,
    vicinity: { [key]: { kind: 'candidate', source, number: '2-3' } },
    models: { [district]: { '2-3/3': ['13109-bldg-1', 35619100, 139730100] } },
  }
  a.floors = 3
  const found = createLocator([a], refs)(a)!
  assert.equal(found.precision, 'address')
  assert.equal(found.via, 'candidate')
  assert.equal(found.inferred, true)
  assert.equal(found.addressSource, source)
  assert.equal(atBuilding(found), false)
  assert.equal(createLocator([door], refs)(door)?.via, undefined)
  const block: References = { ...refs, vicinity: { [key]: { kind: 'sources', source, number: '2' } } }
  assert.equal(createLocator([a], block)(a)?.precision, 'street')
})

test('vicinity points respect explicit addresses, ambiguity, identity, distance and existing pins', () => {
  const a = home('a', district + '2')
  const key = district + '/架空ハイツa棟'
  const hint = { kind: 'poi', source: 'https://example.org/poi', lat: 35.61912, lng: 139.7301, number: '2-3' } as const
  const refs: References = { buildings: {}, streets, vicinity: { [key]: hint } }
  const result = createLocator([a], refs)(a)!
  assert.equal(result.precision, 'nearby')
  assert.equal(result.via, 'poi')
  assert.equal(atBuilding(result), false)
  for (const override of [{ number: '21-1' }, { lat: 35.7 }, { lng: NaN }, { source: 'javascript:void(0)' }]) {
    const changed = { ...refs, vicinity: { [key]: { ...hint, ...override } } }
    assert.equal(createLocator([a], changed)(a)?.precision, 'street')
  }
  const b = home('b', district + '2-4')
  const c = home('c', district + '2-3')
  const lookup = createLocator([a, b, c], refs)
  assert.equal(lookup(a)?.precision, 'street')
  assert.equal(lookup(b)?.precision, 'address')
  assert.equal(lookup(c)?.precision, 'address')
  const exact = createLocator([a], { ...refs, buildings: { [district]: [[1, 35619000, 139730000, [name]]] } })
  assert.equal(exact(a)?.precision, 'building')
  const manual = { ...a, lat: 35.61, lng: 139.73 }
  assert.equal(createLocator([manual], refs)(manual)?.precision, 'manual')
  const ad = { ...home('z'), sourcePoint: { lat: 35.6191, lng: 139.7301 } }
  assert.equal(createLocator([ad], refs)(ad)?.lat, ad.sourcePoint.lat)
})

test('references for multiple outlines are limited to their corroborated common block', () => {
  const a = home('a')
  const key = district + '/架空ハイツa棟'
  const refs: References = {
    buildings: { [district]: [[1, 35619000, 139730000, [name]], [2, 35619100, 139730100, [name]]] },
    streets,
    vicinity: { [key]: { kind: 'sources', number: '2-3', source: 'https://example.org/complex' } },
  }
  assert.equal(createLocator([a], refs)(a)?.precision, 'street')
  refs.buildings[district][1][4] = '3-1'
  assert.equal(createLocator([a], refs)(a)?.precision, 'block')
  refs.buildings[district][1][4] = '2-3'
  refs.buildings[district][1][1] += 2000
  assert.equal(createLocator([a], refs)(a)?.precision, 'block')
})

test('a named property marker requires no footprint and is distinct from an approximate nearby point', () => {
  const key = district + '/架空ハイツa棟'
  const a = home('a')
  const pin = {
    id: '123', provider: 'portfolio' as const, source: 'https://example.org/portfolio',
    lat: 35.61912, lng: 139.7301, number: '2-3',
  }
  const refs: References = { buildings: {}, streets, pins: { [key]: pin } }
  const mark = createLocator([a], refs)(a)
  assert.ok(atBuilding(mark))
  assert.equal(mark?.via, 'pin')
  assert.equal(mark?.pinId, 'portfolio/123')
  assert.equal(mark?.lat, pin.lat)
  const b = home('b', district + '2-4')
  assert.equal(createLocator([a, b], refs)(a)?.precision, 'address')
  const manual = { ...a, lat: 35.618, lng: 139.721 }
  assert.equal(createLocator([manual], refs)(manual)?.precision, 'manual')
  const way = createLocator([a], { ...refs, buildings: { [district]: [[1, 35619000, 139730000, [name]]] } })(a)
  assert.equal(way?.source, 'https://www.openstreetmap.org/way/1')
  const dated = { ...a, built: '2018-01', floors: 6 }
  for (const bad of [{ floors: 9 }, { year: 2007 }, { lat: 35.63 }, { lat: NaN }, { source: 'javascript:void(0)' }]) {
    const lookup = createLocator([dated], { ...refs, pins: { [key]: { ...pin, ...bad } } })
    assert.equal(lookup(dated)?.precision, 'block')
  }
})

test('a corroborated property permits only the reviewed address radius and specific listing discrepancies', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('a', district + '2-3'), floors: 15, built: '2017-12' }
  const pin = {
    id: 'large', provider: 'property' as const, source: 'https://example.org/large',
    lat: 35.62002, lng: 139.7301, number: '2-3', floors: 14, year: 2019,
  }
  const review = { source: 'https://example.net/large', addressRadiusM: 105, listedFloors: 15, listedYear: 2017 }
  type Pin = NonNullable<References['pins']>[string]
  const locate = (p: Pin, listing: Listing = a) =>
    createLocator([listing], { buildings: {}, streets, pins: { [key]: p } })(listing)
  const reviewed = { ...pin, review }
  assert.equal(locate(reviewed)?.via, 'pin')
  assert.equal(locate(pin)?.precision, 'address')
  for (const bad of [
    { addressRadiusM: 90 }, { addressRadiusM: 126 }, { listedFloors: 13 }, { listedYear: 2021 },
    { source: 'https://www.example.org/page' }, { source: 'invalid' }, { source: 'http://example.net' },
  ]) assert.equal(locate({ ...pin, review: { ...review, ...bad } })?.precision, 'address')
  assert.equal(locate({ ...reviewed, floors: 13 })?.precision, 'address')
  assert.equal(locate({ ...reviewed, year: 2020 })?.precision, 'address')
  assert.equal(locate({ ...reviewed, number: '2-4' })?.precision, 'address')
  assert.equal(locate({ ...reviewed, number: '2' })?.precision, 'address')
  assert.equal(locate(reviewed, { ...a, floors: 13 })?.precision, 'address')
  assert.equal(locate(reviewed, { ...a, built: '2021-01' })?.precision, 'address')
})

test('verified sections must still match the exact set of ways, number and marker', () => {
  const key = district + '/架空ハイツa棟'
  const a = home('a', district + '2-3')
  const pin = {
    id: 'section', provider: 'property' as const, source: 'https://example.org/page',
    lat: 35.61910, lng: 139.7301, number: '2-3',
    review: { source: 'https://example.net/verify', sameBuildingWays: [21, 22] },
  }
  const refs: References = {
    buildings: { [district]: [[21, 35619100, 139730100, [name], '2-3'], [22, 35619200, 139730180, [name], '2-3']] },
    streets, pins: { [key]: pin },
  }
  const current = () => createLocator([a], refs)(a)?.via
  assert.equal(current(), 'pin')
  pin.review.sameBuildingWays = [21, 21]
  assert.notEqual(current(), 'pin')
  pin.review.sameBuildingWays = [21, 22]
  pin.lat += .0003
  assert.notEqual(current(), 'pin')
  pin.lat -= .0003
  refs.buildings[district][1][4] = '2-4'
  assert.notEqual(current(), 'pin')
  refs.buildings[district][1][4] = '2-3'
  refs.buildings[district].push([23, 35619230, 139730200, [name], '2-3'])
  assert.notEqual(current(), 'pin')
})

test('a larger verified street radius never relaxes a known door or a mismatched number', () => {
  const key = district + '/架空ハイツa棟'
  const a = home('a', district + '2')
  const pin = {
    id: 'block', provider: 'property' as const, source: 'https://example.org/verified',
    lat: 35.62068, lng: 139.73, number: '2-5',
    review: { source: 'https://example.net/second', streetRadiusM: 190 },
  }
  const current = () => createLocator([a], { buildings: {}, streets, pins: { [key]: pin } })(a)
  assert.equal(current()?.via, 'pin')
  pin.review.streetRadiusM = 301
  assert.notEqual(current()?.via, 'pin')
  pin.review.streetRadiusM = 190
  pin.number = '2-3'
  assert.notEqual(current()?.via, 'pin')
  pin.number = '21-1'
  assert.notEqual(current()?.via, 'pin')
})

test('a reviewed vicinity discrepancy needs a full door reference near the property', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('a'), source: 'SUUMO', sourcePoint: { lat: 35.62, lng: 139.73 } }
  const pin = {
    id: 'near', provider: 'property' as const, source: 'https://example.org/property',
    lat: 35.6191, lng: 139.7301, number: '2-3',
    review: { source: 'https://example.net/door', nearbyRadiusM: 105 },
  }
  const current = () => createLocator([a], { buildings: {}, streets, pins: { [key]: pin } })(a)
  assert.equal(current()?.via, 'pin')
  pin.review.nearbyRadiusM = 99
  assert.equal(current()?.precision, 'nearby')
  pin.review.nearbyRadiusM = 201
  assert.equal(current()?.precision, 'nearby')
  pin.review.nearbyRadiusM = 105
  pin.number = '2-5'
  assert.equal(current()?.precision, 'nearby')
})

test('split reviews use only observed combinations of address, listing year and height', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('a'), floors: 8, built: '1980-01' }
  const unknown = { ...home('unknown', district + '2-3'), built: '1980-02' }
  const high = { ...a, id: 'high', floors: 45 }
  const above = { ...a, id: 'above', floor: 9 }
  const older = { ...a, id: 'old', built: '1960-03' }
  const missing = { ...a, id: 'missing', floors: null }
  const blank = home('blank')
  const pin = {
    id: 'separate', provider: 'property' as const, source: 'https://example.org/split',
    lat: 35.61915, lng: 139.73012, number: '2-3', floors: 8, year: 1980,
    matches: [{ number: '', floors: 8, year: 1980 }, { number: '2-3', floors: null, year: 1980 }],
  }
  const refs: References = { buildings: {}, streets, pins: { [key]: pin } }
  const items = [a, unknown, high, above, older, missing, blank]
  const locate = createLocator(items, refs)
  const original = createLocator(items, { buildings: {}, streets })
  for (const row of [a, unknown]) assert.equal(locate(row)?.via, 'pin')
  for (const row of [high, above, older, missing, blank]) assert.deepEqual(locate(row), original(row))
  pin.matches = []
  assert.deepEqual(createLocator(items, refs)(a), original(a))
})

test('a split review rejects a different explicit door and checks ages inferred from listings', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('a', district + '2-3'), ageAsOf: '2026-02-01', ageYears: 20, floors: 8 }
  const b = { ...a, id: 'other', address: district + '2-4' }
  const c = { ...a, id: 'undated', address: district, floors: null }
  const d = { ...a, id: 'older', ageYears: 35 }
  const e = { ...a, id: 'same', address: district }
  const pin = {
    id: 'doors', provider: 'property' as const, source: 'https://example.org/split',
    lat: 35.6191, lng: 139.7301, number: '2-3', floors: 8, year: 2006,
    matches: [
      { number: '2-3', floors: 8, year: 2006 }, { number: '2-4', floors: 8, year: 2006 },
      { number: '', floors: null, year: 2006 }, { number: '2-3', floors: 8, year: 1991 },
      { number: '', floors: 8, year: 2006 },
    ],
  }
  const items = [a, b, c, d, e]
  const locate = createLocator(items, { buildings: {}, streets, pins: { [key]: pin } })
  const original = createLocator(items, { buildings: {}, streets })
  for (const row of [a, e]) assert.equal(locate(row)?.via, 'pin')
  for (const row of [b, c, d]) assert.deepEqual(locate(row), original(row))
  const { matches, ...ordinary } = pin
  assert.deepEqual(createLocator(items, { buildings: {}, streets, pins: { [key]: ordinary } })(a), original(a))
})

test('two reviewed wings under one name resolve only a unique listing match', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('east'), floors: 25, built: '1986-03' }
  const b = { ...a, id: 'west', floors: 22 }
  const c = { ...a, id: 'unknown', floors: null }
  const east = {
    id: 'east', provider: 'OSM' as const, source: 'https://example.org/east',
    lat: 35.6191, lng: 139.7301, number: '2-3', floors: 25, year: 1986,
    matches: [{ number: '', floors: 25, year: 1986 }],
  }
  const west = { ...east, id: 'west', source: 'https://example.org/west', number: '2-4',
    lat: 35.6192, lng: 139.7302, floors: 22, matches: [{ number: '', floors: 22, year: 1986 }] }
  const refs: References = { buildings: {}, streets, pins: { [key]: [west, east] } }
  const locate = createLocator([a, b, c], refs)
  assert.equal(locate(a)?.source, east.source)
  assert.equal(locate(b)?.source, west.source)
  assert.equal(locate(c)?.precision, 'block')
  west.matches.push(east.matches[0])
  assert.equal(createLocator([a, b], refs)(a)?.precision, 'block')
})

test('a distant street reference can only be superseded by reviewed listing matches', () => {
  const key = district + '/架空ハイツa棟'
  const a = { ...home('street', district + '2'), floors: 8, built: '2024-09' }
  const pin = {
    id: 'large-block', provider: 'property' as const, source: 'https://example.org/page',
    lat: 35.622, lng: 139.73, number: '2-5', floors: 8, year: 2024,
    review: { source: 'https://example.net/second', streetRadiusM: 341 },
  }
  type Pin = NonNullable<References['pins']>[string]
  const current = (p: Pin) => createLocator([a], { buildings: {}, streets, pins: { [key]: p } })(a)
  const scoped = { ...pin, matches: [{ number: '2', floors: 8, year: 2024 }] }
  assert.equal(current(scoped)?.via, 'pin')
  assert.notEqual(current(pin)?.via, 'pin')
  assert.notEqual(current({ ...scoped, number: '2-3' })?.via, 'pin')
  assert.notEqual(current({ ...scoped, review: { ...pin.review, streetRadiusM: 351 } })?.via, 'pin')
})

test('a one-floor exception on a checked way must refer to that very same way', () => {
  const district = '港区港南一丁目'
  const tower = '品川ハートビュータワー'
  const key = district + '/' + tower
  const row = { ...home('tower', district, tower), floors: 25, built: '2019-01' }
  const pin = {
    id: 'way/582256214', provider: 'OSM' as const, source: 'https://www.openstreetmap.org/way/582256214',
    lat: 35.629713, lng: 139.744506, number: '8-23', floors: 26, year: 2019,
    matches: [{ number: '', floors: 25, year: 2019 }],
    review: { source: 'https://example.net/official', listedFloors: 25 },
  }
  const current = () => createLocator([row], { buildings: {}, streets: {}, pins: { [key]: pin } })(row)
  assert.equal(current()?.via, 'pin')
  pin.source = 'https://www.openstreetmap.org/way/999'
  assert.notEqual(current()?.via, 'pin')
})

test('a listing review can resolve a different chome without transferring to other or edited ads', () => {
  const original = home('reviewed', '品川区大崎2')
  const reviewedPoint = {
    building: original.building, address: original.address, district,
    source: 'https://example.org/property/1', reference: district + '2-3',
    lat: 35.6191, lng: 139.7301, pinId: 'property/test-1',
  }
  const reviewed = { ...original, reviewedPoint }
  const other = { ...original, id: 'other' }
  const manual = { ...reviewed, id: 'manual', lat: 35.62, lng: 139.73 }
  const wrong = { ...reviewed, id: 'edited', address: '品川区大崎3' }
  const changed = { ...reviewed, id: 'renamed', building: '架空ハイツＢ棟' }
  const invalid = { ...reviewed, id: 'wrong location', reviewedPoint: { ...reviewedPoint, lat: 34 } }
  const unsafe = { ...reviewed, id: 'unsafe link', reviewedPoint: { ...reviewedPoint, source: 'data:text/plain,1' } }
  const rows = [reviewed, other, manual, wrong, changed, invalid, unsafe]
  const locate = createLocator(rows, { streets, buildings: {} })
  assert.equal(locate(reviewed)?.via, 'listing')
  assert.equal(locate(reviewed)?.reference, district + '2-3')
  assert.equal(locate(reviewed)?.pinId, 'property/test-1')
  assert.deepEqual(point(reviewed), locate(reviewed))
  assert.equal(locate(manual)?.precision, 'manual')
  for (const l of [other, wrong, changed, invalid, unsafe]) assert.equal(atBuilding(locate(l)), false)
  assert.equal(Object.hasOwn(listing(reviewed, 'import').details, 'reviewedPoint'), false)
})

test('a verified complex keeps its own pin without identifying a wing', () => {
  const l = home('complex', district, '架空レジデンス')
  const reviewedPoint = {
    building: l.building, address: l.address, district, reference: district + '2-3',
    lat: 35.61912, lng: 139.73013, source: 'https://www.google.com/maps/search/?api=1&query=35.61912,139.73013',
  }
  const complex = { ...l, reviewedPoint: { ...reviewedPoint, scope: 'complex' as const } }
  const building = { ...l, id: 'single', reviewedPoint }
  const manual = { ...complex, id: 'manual', lat: 35.62, lng: 139.73 }
  const locate = createLocator([complex, building, manual], {
    streets, buildings: {},
    pins: { [district + '/' + l.building]: {
      provider: 'property', source: 'https://example.org/building', id: 'nearby', number: '2-3',
      lat: 35.61911, lng: 139.73012,
    } },
  })
  assert.deepEqual(locate(complex), point(complex))
  assert.equal(locate(complex)?.lat, reviewedPoint.lat)
  assert.equal(locate(complex)?.lng, reviewedPoint.lng)
  assert.equal(atBuilding(locate(complex)), false)
  assert.match(locationLabel(locate(complex)!, (zh) => zh), /分栋待核/)
  assert.equal(atBuilding(locate(building)), true)
  assert.match(locationLabel(locate(building)!, (zh) => zh), /Google.*门牌/)
  const blockOnly = { ...building, reviewedPoint: { ...reviewedPoint, reference: district + '2' } }
  assert.match(locationLabel(point(blockOnly)!, (zh) => zh), /Google.*町丁目/)
  assert.ok(atBuilding(point(blockOnly)))
  assert.equal(locate(manual)?.precision, 'manual')
})

test('a reviewed alias consolidates only its original building pin while preserving stored records', () => {
  const first = home('first')
  const alias = home('alias', district, 'A Heights')
  const original = { lat: 35.619001, lng: 139.730002, source: 'https://www.openstreetmap.org/way/100' }
  const review = {
    district, building: alias.building, address: alias.address, replaces: original,
    lat: 35.61903, lng: 139.73005, source: 'https://example.org/new',
  }
  const linked = { ...alias, reviewedPoint: review }
  const refs: References = { buildings: { [district]: [[100, 35619001, 139730002, [name]]] }, streets }
  const separate = { ...first, id: 'different', reviewedPoint: {
    ...original, source: 'https://example.org/different', district, address: first.address, building: first.building,
  } }
  const locate = createLocator([first, linked, separate], refs)
  assert.deepEqual(locate(first), locate(linked))
  assert.equal(locate(first)?.lat, review.lat)
  assert.equal(locate(separate)?.source, separate.reviewedPoint.source)
  assert.equal(first.reviewedPoint, undefined)
  const conflict = { ...alias, id: 'conflict', reviewedPoint: { ...review, lat: 35.61906 } }
  for (const other of [
    [linked, conflict], [conflict, linked], [{ ...linked, building: 'B Heights' }],
    [{ ...linked, reviewedPoint: { ...review, replaces: { ...original, lat: 35.61901 } } }],
  ]) assert.equal(createLocator([first, ...other], refs)(first)?.lat, original.lat)
  const door = { ...linked, reviewedPoint: { ...review, scope: 'address' as const } }
  const atDoor = createLocator([first, door], refs)
  assert.equal(atDoor(first)?.lat, original.lat)
  assert.equal(atBuilding(atDoor(door)), false)
  assert.match(locationLabel(atDoor(door)!, (zh) => zh), /门牌参考点/)
})
