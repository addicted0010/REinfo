import assert from 'node:assert/strict'
import test from 'node:test'
import {
  activeFilterCount,
  emptyFilters,
  layoutKey,
  matchesProperty,
  parsePropertyFilters,
  propertyAge,
  propertyParams,
} from '../src/property-filters.ts'
const asOf = '2026-12-24'
const full = {
  ...emptyFilters,
  minArea: '45.5',
  maxArea: '80',
  layouts: ['1LDK', '2LDK'],
  maxWalk: '10',
  maxAge: '10',
}
const row = { area: 45.5, layout: '２ＬＤＫ＋Ｓ（納戸）', walk: 10, built: '2016-01' }
test('multiple layouts are alternatives, all active fields must match with inclusive bounds', () => {
  assert.equal(activeFilterCount(full), 4)
  assert.equal(matchesProperty(row, full, asOf), true)
  assert.equal(matchesProperty({ ...row, area: 80, layout: '1SLDK' }, full, asOf), true)
  for (const missing of [
    { area: null },
    { area: 45.49 },
    { area: 80.01 },
    { walk: 11 },
    { walk: null },
    { layout: '2DK' },
    { layout: '' },
    { built: null },
    { built: '2015-12' },
  ]) {
    assert.equal(matchesProperty({ ...row, ...missing }, full, asOf), false, JSON.stringify(missing))
  }
  assert.equal(matchesProperty({}, emptyFilters), true)
  assert.equal(
    matchesProperty(
      { walk: 0, ageYears: 0, ageAsOf: asOf },
      { ...emptyFilters, maxWalk: '0', maxAge: '0' },
      asOf,
    ),
    true,
  )
})
test('age uses completed years, never invents an exact build date or treats a missing age as new', () => {
  assert.equal(propertyAge({ built: '2017-01' }, asOf), 9)
  assert.equal(propertyAge({ built: '2016-12' }, asOf), 10)
  assert.equal(propertyAge({ built: '2027-02' }, asOf), null)
  assert.equal(propertyAge({ ageYears: 4, ageAsOf: '2025-12-10' }, asOf), 5)
  assert.equal(propertyAge({ ageYears: 0, ageAsOf: '2026-09-12' }, asOf), 0)
  assert.equal(propertyAge({ ageYears: 2 }, asOf), null)
  assert.equal(propertyAge({ built: '2024-07', ageYears: 8, ageAsOf: asOf }, asOf), 2)
})
test('room labels normalize studio and storage variants without conflating DK and LDK', () => {
  for (const [label, key] of [
    ['ワンルーム', '1R'],
    ['２ＳＬＤＫ', '2LDK'],
    ['3LDK + 2S（納戸）', '3LDK'],
    ['2SDK', '2DK'],
    ['2K', '2K'],
    ['3LDK・角部屋', '3LDK'],
    ['6LDK', '5LDK+'],
    ['1LK', 'other'],
    ['未定', ''],
  ])
    assert.equal(layoutKey(label), key)
})
test('property API filters survive URL encoding and reject invalid ranges or unbounded arguments', () => {
  const all = { ...full, layouts: ['5LDK+', 'other'] }
  assert.deepEqual(
    parsePropertyFilters(new URLSearchParams(new URLSearchParams(propertyParams(all)).toString())),
    all,
  )
  assert.deepEqual(propertyParams(emptyFilters), {})
  for (const param of [
    'minArea=55&maxArea=40',
    'minArea=-1',
    'maxWalk=1.45',
    'maxAge=3a',
    'layouts=A,B',
    'maxAge=301',
    'minArea=Infinity',
    'maxWalk=-4',
  ])
    assert.throws(() => parsePropertyFilters(new URLSearchParams(param)))
  assert.equal(parsePropertyFilters(new URLSearchParams('maxWalk=０９')).maxWalk, '9')
})

test('a selected station and its walking limit must match the same route', () => {
  const listing = {
    station: '五反田',
    walk: 4,
    routes: [
      { station: '五反田', line: 'JR山手線', walk: 4 },
      { station: '大崎', line: 'りんかい線', walk: 12 },
      { station: '大崎', line: 'JR山手線', walk: 11 },
    ],
  }
  const osaki = { ...emptyFilters, stations: ['大崎'], maxWalk: '10' }
  assert.equal(matchesProperty(listing, osaki), false)
  assert.equal(matchesProperty(listing, { ...osaki, maxWalk: '11' }), true)
  assert.equal(matchesProperty(listing, { ...osaki, stations: ['大崎', '五反田'] }), true)
  assert.equal(matchesProperty({ station: '大崎広小路', walk: 1 }, osaki), false)
  assert.equal(matchesProperty({ station: 'Osaki Station', walk: 10 }, osaki), true)
  assert.equal(matchesProperty({ station: '大崎駅' }, osaki), false)
  assert.equal(matchesProperty({ station: '大崎駅' }, { ...osaki, maxWalk: '' }), true)
  assert.equal(matchesProperty({ walk: 3 }, osaki), false)
  assert.equal(matchesProperty({ station: '大崎', walk: 0 }, { ...osaki, maxWalk: '0' }), true)
})

test('station parameters roundtrip through the match API as exact distinct names', () => {
  const input = { ...full, stations: ['品川', '五反田', '大崎'] }
  assert.deepEqual(parsePropertyFilters(new URLSearchParams(propertyParams(input))), input)
  assert.equal(activeFilterCount(input), 5)
  assert.deepEqual(
    parsePropertyFilters(new URLSearchParams('stations=大崎駅,Osaki+Station&stations=品川')).stations,
    ['大崎', '品川'],
  )
  assert.throws(() => parsePropertyFilters(new URLSearchParams({ stations: 'x'.repeat(161) })))
  assert.throws(() => parsePropertyFilters(new URLSearchParams({ stations: 'bad\ninput' })))
})
