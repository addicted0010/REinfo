import { test } from 'node:test'
import assert from 'node:assert/strict'
import { profile, buildingKey, conflicts, compare } from './match-score.ts'
import type { Details } from './model.ts'

const base: Details = {
  building: '大崎ウエストシティタワーズ Ｗ棟',
  address: '東京都品川区大崎二丁目９番１号',
  station: '大崎',
  walk: 5,
  kind: 'sale',
  floor: 15,
  floors: 39,
  area: 46.39,
  layout: '１ＬＤＫ',
  direction: '南東向き',
  built: '2009-09',
  source: 'A',
  url: 'https://example.test/a',
}
const p = (overrides: Partial<Details> = {}) => profile({ ...base, ...overrides })

test('canonical building names preserve wings and reject generic advertising titles', () => {
  const key = (building: string) => buildingKey(p({ building }))
  assert.equal(key(' 大崎 ウェストシティタワーズWEST '), key(base.building))
  assert.notEqual(key('大崎ウエストシティタワーズ EAST'), key(base.building))
  assert.notEqual(key('レジデンス大崎 Ｂ棟'), key('レジデンス大崎A棟'))
  assert.notEqual(key('白金ザ・スカイ東棟'), key('白金ザ・スカイ'))
  assert.equal(key('Brillia Towers 目黒 サウスレジデンス'), key('ブリリアタワーズ目黒サウスレジデンス'))
  for (const building of [
    '---',
    '非公開',
    '建物名非公開',
    'マンション',
    '品川区大崎２丁目の賃貸マンション',
    '物件名',
    'ＪＲ山手線 大崎駅 地下２地上３９階建 築１０年',
    '大崎駅',
    '新築賃貸マンション',
  ]) {
    assert.equal(key(building), '', building)
    assert.equal(compare(p({ building }), p({ building }), 'plan'), null)
  }
})

test('only a verified room plus consistent building location can produce an automatic match', () => {
  const a = p({ room: '＃１５０１号室' })
  const b = p({
    room: '1501',
    address: '品川区 大崎２-９',
    kind: 'rent',
    source: 'B',
    url: 'https://example.test/other',
    direction: '东南',
    area: 46.4,
  })
  assert.deepEqual(compare(a, JSON.parse(JSON.stringify(b))), {
    state: 'auto',
    reasons: ['building', 'address', 'room', 'floor', 'area', 'layout', 'direction'],
  })
  assert.equal(compare(a, p({ room: '1501', address: '' }))?.state, 'pending')
  assert.equal(compare(p({ room: 'Ａ－１５０１' }), p({ room: 'A1501' }))?.state, 'auto')
  for (const room of ['00', '10X', '150*', '****', '非公開', '101号室予定', '第15階', '不明', undefined]) {
    const guess = compare(p({ room }), p({ room }))
    assert.equal(guess?.state, 'pending')
    assert.ok(!guess?.reasons.includes('room'))
  }
})

test('unobserved floor can use a plan with area and layout, but never causes an automatic match', () => {
  const other = p({ floor: null, direction: null })
  assert.equal(compare(p(), other), null)
  for (const clue of ['plan', 'planSimilar'] as const) {
    const result = compare(p(), other, clue)
    assert.deepEqual(result, { state: 'pending', reasons: ['building', 'address', 'area', 'layout', clue] })
    assert.equal(compare(other, p({ area: null }), clue), null)
  }
  assert.equal(compare(p(), p({ direction: null }))?.state, 'pending')
  assert.equal(compare(p({ layout: '１Ｒ' }), p({ layout: 'ワンルーム' }))?.state, 'pending')
  assert.equal(compare(p({ layout: '2SLDK' }), p({ layout: '２ＬＤＫ＋Ｓ（納戸）' }))?.state, 'pending')
})

test('hard contradictions survive a missing field on a third listing, even with identical plans', () => {
  const a = p({ room: '1501' })
  const bridge = p({ address: '東京都品川区', direction: null })
  const b = p({ room: '1502' })
  assert.ok(!conflicts(a, bridge) && !conflicts(b, bridge))
  assert.ok(conflicts(a, b))
  for (const overrides of [
    { building: '大崎ウエストシティタワーズE棟' },
    { room: '1502' },
    { address: '東京都港区大崎2' },
    { address: '品川区上大崎２丁目' },
    { address: '東京都品川区大崎21' },
    { address: '品川区大崎2-9-2' },
    { floor: 14 },
    { layout: '2DK' },
    { direction: '北西' },
    { area: 47 },
    { floors: 10 },
    { built: '1998-02' },
  ]) {
    const candidate = p({ room: '1501', ...overrides })
    assert.ok(conflicts(a, candidate) && conflicts(candidate, a))
    assert.equal(compare(a, candidate, 'plan'), null)
  }
})

test('point proximity is supporting evidence only, never a unit key or district centroid match', () => {
  const exact = p({ lat: 35.627991, lng: 139.713122, address: '', room: '1501' })
  const nearby = p({ lat: 35.628012, lng: 139.713164, address: '', room: '1501' })
  assert.equal(compare(exact, nearby)?.state, 'auto')
  assert.ok(compare(exact, nearby)?.reasons.includes('location'))
  assert.ok(conflicts(exact, p({ lat: 35.63, lng: 139.74 })))
  const center = p({ lat: 35.62781, lng: 139.71637, address: '', room: '1501' })
  assert.ok(!compare(center, center)?.reasons.includes('location'))
  assert.equal(compare(center, center)?.state, 'pending')
  const noSpecs = p({ area: null, layout: '', floor: null, lat: 35.627991, lng: 139.713122 })
  assert.equal(compare(noSpecs, noSpecs), null)
})
