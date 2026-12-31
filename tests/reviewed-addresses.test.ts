import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { listing } from '../server/model.ts'
import { buildingName } from '../src/building-name.ts'
import { atBuilding, createLocator, reviewedAddresses as addresses, type References } from '../src/locations.ts'
import type { Listing } from '../src/types.ts'

const read = (name: string) =>
  JSON.parse(readFileSync(new URL('../data/' + name + '.json', import.meta.url), 'utf8'))
const refs: References = {
  buildings: read('buildingGeo'),
  streets: read('streetGeo'),
  models: read('plateauGeo'),
}

function home(building: string, address: string, id = building + address): Listing {
  const history = [{ date: '2024-01-01', yen: 110000 }]
  const { details } = listing({ id: 'sample', building, address, kind: 'rent', history }, 'import')
  return { ...details, history, id, pageId: id, media: [], watch: false }
}

test('every reviewed address has an unambiguous name, source and matching reference point', () => {
  const keys = new Set<string>()
  const records = addresses.flatMap((row) => row.names.map((name) => home(name, row.district)))
  const locate = createLocator(records, refs)
  for (const row of addresses) {
    assert.ok(row.source.startsWith('https://'))
    for (const name of row.names) {
      const key = row.district + '/' + buildingName(name)
      assert.ok(buildingName(name) && !keys.has(key), key)
      keys.add(key)
      const p = locate(home(name, row.district))!
      if (row.way) {
        const id = typeof row.way === 'number' ? 'way/' + row.way : row.way
        assert.match(id, /^(way|relation)\/[1-9]\d*$/)
        assert.equal(p.source, 'https://www.openstreetmap.org/' + id)
        assert.equal(p.via, 'review')
      } else if (row.model) {
        assert.equal(p.modelId, row.model)
        assert.equal(p.via, 'model')
        assert.equal(p.reference, row.district + row.number)
      } else {
        const streets = refs.streets[row.district]
        assert.ok(streets[row.number] || streets[row.number.split('-')[0]], key)
        if (!streets[row.number]) assert.equal(p.precision, 'street')
        if (row.lat) {
          assert.equal(p.via, 'operator')
          assert.deepEqual([p.lat, p.lng, p.source], [row.lat, row.lng, row.map])
        }
      }
    }
  }
})

test('a reviewed multipolygon requires the same OSM object, number and compatible storey count', () => {
  const name = 'シティタワー麻布十番'
  const tower = { ...home(name, '港区三田1'), floors: 38 }
  const wrongHeight = { ...tower, floors: 36, id: 'other height' }
  const wrongNumber = home(name, '港区三田1-6-4')
  const find = createLocator([tower, wrongHeight, wrongNumber], refs)
  assert.equal(find(tower)?.source, 'https://www.openstreetmap.org/relation/2775139')
  assert.equal(find(tower)?.reference, '港区三田一丁目6-3')
  assert.equal(atBuilding(find(wrongHeight)), false)
  assert.equal(atBuilding(find(wrongNumber)), false)
  const replaced = createLocator([tower], {
    ...refs,
    buildings: { 港区三田一丁目: [[2775139, 35654099, 139740769, [name]]] },
  })
  assert.equal(atBuilding(replaced(tower)), false)
})

test('a reviewed bilingual wing name identifies only its own outline', () => {
  const east = home('SHIROKANE The SKY E棟', '港区白金1')
  const vague = home('白金ザ・スカイ', '港区白金1')
  const find = createLocator([east, vague], refs)
  assert.equal(find(east)?.source, 'https://www.openstreetmap.org/way/1031574148')
  assert.equal(atBuilding(find(vague)), false)
})

test('verified wings keep separate outlines despite distant frontage points and incorrect ads', () => {
  const label = '大崎ウエストシティタワーズ'
  const w = home(label + 'W棟', '品川区大崎2')
  const e = home(label + 'E棟', '品川区大崎2-9-1')
  const wrong = home(label + 'E棟', '品川区大崎2-9-2')
  const vague = home(label, '品川区大崎2')
  const manual = { ...home(label + 'W棟', '品川区大崎2-9-2'), lat: 35.6, lng: 139.73 }
  const find = createLocator([w, e, wrong, vague, manual], refs)
  for (const l of [w, e]) assert.ok(atBuilding(find(l)))
  assert.notEqual(find(w)?.lng, find(e)?.lng)
  assert.equal(find(w)?.reference, '品川区大崎二丁目9-2')
  assert.equal(find(e)?.reference, '品川区大崎二丁目9-1')
  assert.equal(find(wrong)?.precision, 'address')
  assert.equal(find(vague)?.precision, 'block')
  assert.equal(find(manual)?.precision, 'manual')
})

test('a verified parcel does not change the residential address or legitimize other numbers', () => {
  const name = 'リビオタワー品川'
  const [missing, door, parcel, alternate, mismatch] = ['', '-4-4', '-7-2', '-4-17', '-4-18'].map((n) =>
    home(name, '港区港南3' + n),
  )
  const find = createLocator([missing, door, parcel, alternate, mismatch], refs)
  for (const l of [missing, door, parcel, alternate]) {
    assert.equal(find(l)?.source, 'https://www.openstreetmap.org/way/1593280282')
    assert.equal(find(l)?.reference, '港区港南三丁目4-17')
    assert.deepEqual([find(l)?.lat, find(l)?.lng], [35.6334195, 139.7484382])
    assert.ok(find(l)?.markerSource?.includes('!3d35.6334195!4d139.7484382'))
  }
  assert.equal(find(alternate)?.source, find(door)?.source)
  assert.equal(find(alternate)?.reference, '港区港南三丁目4-17')
  assert.equal(find(alternate)?.addressSource, 'https://trustate-arc.co.jp/building/b-593464')
  assert.equal(find(mismatch)?.precision, 'street')
  assert.equal(find(mismatch)?.markerSource, undefined)
  assert.equal(door.address, '港区港南3-4-4')
  assert.equal(parcel.address, '港区港南3-7-2')
})

test('verified door references remain approximate even in the same district as a published building pin', () => {
  const a = home('エスタート品川南大井', '品川区南大井3')
  const b = home('シーフォルム大森', '品川区南大井3')
  const find = createLocator([a, b], refs)
  assert.equal(find(a)?.precision, 'address')
  assert.equal(find(b)?.via, 'operator')
  assert.notEqual(find(a)?.lat, find(b)?.lat)
  assert.ok(!atBuilding(find(a)))
  assert.ok(atBuilding(find(b)))
})

test('a different outline with a previously reviewed name requires fresh verification', () => {
  const l = home('パークタワーグランスカイ', '品川区東五反田2')
  const buildings: References['buildings'] = {
    品川区東五反田二丁目: [[123, 35623000, 139726000, [l.building]]],
  }
  const find = createLocator([l], { ...refs, buildings })
  assert.equal(find(l)?.precision, 'address')
  assert.equal(find(l)?.reference, '品川区東五反田二丁目10-1')
})

test('Tokyo Twin Parks has two tower footprints. A complex name or the wrong wing cannot pick one', () => {
  const left = home('東京ツインパークス LEFT WING', '港区東新橋1')
  const right = home('東京ツインパークス ライトウィング', '港区東新橋1-10-2')
  const vague = home('東京ツインパークス', '港区東新橋1')
  const wrong = home('東京ツインパークスレフトウイング', '港区東新橋1-10-2')
  const find = createLocator([left, right, vague, wrong], refs)
  assert.equal(find(left)?.reference, '港区東新橋一丁目10-1')
  assert.equal(find(right)?.reference, '港区東新橋一丁目10-2')
  assert.ok(find(left)!.lat > find(right)!.lat)
  for (const row of [vague, wrong]) assert.ok(!atBuilding(find(row)))
})

test('a published door and height can locate the right ward only, and a door alone stays approximate', () => {
  const a = home('レジディア東品川', '品川区東品川1')
  const b = home(a.building, '品川区北品川1')
  const c = home('ガーラ・プレシャス大森', '品川区南大井3')
  const d = home('品川シーサイドレジデンス', '品川区東品川3-10-1')
  const find = createLocator([a, b, c, d], refs)
  assert.equal(find(a)?.modelId, '13109-bldg-59741')
  assert.equal(find(a)?.reference, '品川区東品川一丁目6-9')
  assert.ok(!atBuilding(find(b)))
  assert.equal(find(c)?.precision, 'address')
  assert.ok(!atBuilding(find(d)))
})

test('a known completion date after the survey rules out an older model even if the ad lacks a date', () => {
  const a = { ...home('オーキッドレジデンス戸越公園', '品川区豊町6'), floors: 8 }
  const b = home('パークコート青山高樹町ザタワー', '港区南青山6')
  const find = createLocator([a, b], refs)
  assert.ok(refs.models?.['品川区豊町六丁目']['12-6/8'])
  assert.equal(find(a)?.precision, 'address')
  assert.equal(find(b)?.precision, 'street')
  assert.equal(find(b)?.reference, '港区南青山六丁目11')
  assert.equal(find(b)?.via, 'review')
})

test('spelling variants on a reviewed outline must agree with its verified wing address', () => {
  const a = home('三田ガーデンヒルズウェストヒル', '港区三田1-4-60')
  const b = home('三田ガーデンヒルズWest Hill', '港区三田1')
  const c = home('白金ザ・スカイ EAST', '港区白金1-2-2')
  const d = home('白金ザ・スカイ EAST', '港区白金1')
  const find = createLocator([a, b, c, d], refs)
  assert.equal(atBuilding(find(a)), false)
  assert.equal(atBuilding(find(c)), false)
  assert.equal(find(b)?.reference, '港区三田一丁目4-59')
  assert.equal(find(d)?.reference, '港区白金一丁目2-1')
  assert.ok(atBuilding(find(b)) && atBuilding(find(d)))
})

test('a verified name and floor count identify an apartment footprint close to the frontage', () => {
  const a = {
    ...home('エスタート品川南大井', '品川区南大井3'),
    floors: 14,
    ageYears: 8,
    ageAsOf: '2026-12-26',
  }
  const b = { ...home('エスタート品川南大井II', '品川区南大井3'), floors: 14 }
  const locate = createLocator([a, b], refs)
  const model = locate(a)!
  assert.equal(model.modelId, '13109-bldg-877')
  assert.equal(model.reference, '品川区南大井三丁目25-9')
  assert.equal(model.via, 'model')
  assert.equal(atBuilding(locate(b)), false)
  const door = createLocator([a], { ...refs, models: undefined })(a)!
  assert.equal(door.precision, 'address')
  assert.notEqual(door.lat, model.lat)
  const rebuilt = { ...a, ageYears: 1 }
  assert.equal(createLocator([rebuilt], refs)(rebuilt)?.precision, 'address')
})

test('separately verified buildings in the same series keep separate doors and models', () => {
  const first = { ...home('エスタート品川南大井', '品川区南大井3'), floors: 14 }
  const second = { ...home('エスタート品川南大井Ⅱ', '品川区南大井3'), floors: 11 }
  const locate = createLocator([first, second], refs)
  assert.equal(locate(first)?.reference, '品川区南大井三丁目25-9')
  assert.equal(locate(second)?.reference, '品川区南大井三丁目17-10')
  assert.equal(locate(second)?.modelId, '13109-bldg-1126')
  assert.notEqual(locate(first)?.modelId, locate(second)?.modelId)
  const wrong = { ...second, id: 'conflict', address: '品川区南大井3-25-9' }
  assert.equal(atBuilding(createLocator([wrong], refs)(wrong)), false)
})

test('automatic models reject mismatched heights, conflicting numbers and competing building names', () => {
  const a = { ...home('グレイスガーデン武蔵小山', '品川区小山2-12-16'), floors: 7, built: '2003-01' }
  const b = { ...home(a.building, '品川区小山2'), floors: null }
  const locate = createLocator([a, b], refs)
  assert.equal(locate(a)?.modelId, '13109-bldg-57692')
  assert.equal(locate(b)?.modelId, locate(a)?.modelId)
  const conflicts = [
    { ...a, id: 'floor', floors: 10 },
    { ...a, id: 'number', address: '品川区小山2-12-20' },
    { ...a, id: 'other', building: '別の建物' },
    { ...a, id: 'rebuilt', built: '2026-01' },
  ]
  for (const conflict of conflicts)
    assert.ok(!atBuilding(createLocator([a, b, conflict], refs)(a)), conflict.id)
  const registry: References['registry'] = { 品川区小山二丁目: { [buildingName(a.building)]: ['12-16', 3] } }
  const approximate = { ...b, floors: 7 }
  assert.equal(createLocator([approximate], { ...refs, registry })(approximate)?.via, 'registry')
})

test('a reviewed Minato tower requires the documented name, model ID, and compatible number', () => {
  const a = home('リビオレジデンス西麻布', '港区西麻布4')
  const b = home('リビオレジデンス西麻布', '港区西麻布4-16-5')
  const c = { ...a, id: 'different', building: '別のタワー', address: '港区西麻布4-16-3', floors: 32 }
  const changed: References['models'] = {
    港区西麻布四丁目: { '16-3/32': ['13103-bldg-123', 35659048, 139720467] },
  }
  assert.ok(!atBuilding(createLocator([a], { ...refs, models: changed })(a)))
  for (const row of [b, c]) assert.ok(!atBuilding(createLocator([row], refs)(row)))
})

test('facility and property map points remain approximate and respect independent address evidence', () => {
  const a = home('フリーディオ西麻布', '港区西麻布4')
  const b = home('ベルメゾン', '品川区大井2')
  const c = home('ザ・パークハウス芝御成門', '港区新橋6')
  const d = home('ベルメゾン', '品川区大井3')
  const find = createLocator([a, b, c, d], refs)
  assert.equal(find(a)?.via, 'facility')
  assert.equal(find(a)?.precision, 'nearby')
  assert.equal(find(b)?.precision, 'address')
  assert.equal(find(b)?.via, 'facility')
  assert.equal(find(c)?.via, 'property')
  assert.notEqual(find(d)?.via, 'facility')
  for (const row of [a, b, c, d]) assert.ok(!atBuilding(find(row)))
  const wrong = { ...a, address: '港区西麻布4-5-1' }
  assert.notEqual(createLocator([wrong], refs)(wrong)?.via, 'facility')
})

test('a low-rise candidate needs an uncontested model and a compatible survey year', () => {
  const a = home('菱和パレス品川島津山', '品川区北品川6')
  const b = home('エンゼルハイム大井第二', '品川区南大井4')
  const c = home('シティインデックス大井町', '品川区東大井3')
  const d = home('ミリアレジデンス品川中延', '品川区二葉4')
  const find = createLocator([a, b, c, d], refs)
  assert.equal(find(a)?.modelId, '13109-bldg-63736')
  assert.equal(find(b)?.modelId, '13109-bldg-8664')
  assert.equal(refs.models?.['品川区東大井三丁目']['5-12/5'], undefined)
  assert.equal(find(c)?.precision, 'address')
  assert.equal(find(d)?.precision, 'address')
  const [lat, lng] = refs.streets['品川区東大井三丁目']['5-12']
  const ambiguous: References['models'] = { 品川区東大井三丁目: { '5-12/5': ['13109-bldg-19151', lat, lng] } }
  assert.equal(createLocator([c], { ...refs, models: ambiguous })(c)?.precision, 'address')
})

test('a shared complex needs a wing-specific door or an actual floor above the other wing', () => {
  const base = home('白金ザ・スカイ', '港区白金1')
  const threshold = { ...base, id: '19', floor: 19, floors: 45 }
  const upper = { ...base, id: '20', floor: 20 }
  const low = { ...base, id: '3', floor: 3, floors: 45 }
  const east = home(base.building, '港区白金1-2-1')
  const west = home(base.building, '港区白金1-2-2')
  const wrong = { ...west, id: 'conflict', floor: 20 }
  const other = { ...upper, id: 'other', address: '港区白金1-4-1' }
  const rows = [base, threshold, upper, low, east, west, wrong, other]
  const find = createLocator(rows, refs)
  for (const r of [base, threshold, low, wrong, other]) assert.ok(!atBuilding(find(r)))
  assert.equal(find(upper)?.source, 'https://www.openstreetmap.org/way/1031574148')
  assert.equal(find(east)?.source, find(upper)?.source)
  assert.equal(find(west)?.source, 'https://www.openstreetmap.org/way/1031574147')
  assert.ok(!atBuilding(createLocator(rows, { ...refs, buildings: {} })(upper)))
})

test('a common address cannot select a tower and a podium cannot replace a verified tower', () => {
  const a = home('高輪ザ・レジデンス', '港区高輪1-27-37')
  const b = { ...a, id: 'high', floor: 10 }
  const w = home('大崎ウエストシティタワーズ', '品川区大崎2-9-2')
  const named = home(w.building + 'W棟', w.address)
  const find = createLocator([a, b, w, named], refs)
  assert.ok(!atBuilding(find(a)))
  assert.equal(find(b)?.source, 'https://www.openstreetmap.org/way/160330799')
  assert.equal(find(w)?.source, find(named)?.source)
  assert.equal(find(w)?.lat, find(named)?.lat)
  assert.equal(find(w)?.lng, find(named)?.lng)
})

test('a reviewed unnamed outline rejects a different height, vintage, or OSM object', () => {
  const a = { ...home('秀和六本木レジデンス', '港区六本木7'), floors: 10, built: '1968-09' }
  const b = { ...a, id: 'too new', built: '2025-01' }
  const c = { ...a, id: 'wrong floors', floors: 9 }
  const find = createLocator([a, b, c], refs)
  assert.equal(find(a)?.source, 'https://www.openstreetmap.org/way/147135097')
  assert.equal(find(a)?.reference, '港区六本木七丁目17-22')
  for (const r of [b, c]) assert.ok(!atBuilding(find(r)))
  const different = createLocator([a], {
    ...refs,
    buildings: { 港区六本木七丁目: [[123, 35660000, 139730000, [a.building]]] },
  })
  assert.ok(!atBuilding(different(a)))
})

test('a town name containing 番 keeps the full reviewed address', () => {
  const a = home('カスタリア麻布十番七面坂', '港区麻布十番2丁目7番5号')
  const b = home(a.building, '港区麻布十番2丁目7番6号')
  const find = createLocator([a, b], refs)
  assert.equal(find(a)?.source, 'https://www.openstreetmap.org/way/217275683')
  assert.equal(find(a)?.reference, '港区麻布十番二丁目7-5')
  assert.ok(!atBuilding(find(b)))
})
