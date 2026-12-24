import assert from 'node:assert/strict'
import test from 'node:test'
import sample from '../data/rent-samples.json' with { type: 'json' }
import { lineKey, railLines, stationKey } from '../src/rail.ts'

const names = new Set(railLines.flatMap((line) => line.stations))

test('station catalog has stable canonical names and one entry per stop on a line', () => {
  assert.equal(new Set(railLines.map((l) => l.name)).size, railLines.length)
  for (const { name, stations, color } of railLines) {
    assert.equal(lineKey(name), name)
    assert.equal(new Set(stations).size, stations.length)
    assert.match(color, /^#[a-f0-9]{6}$/i)
    for (const station of stations) assert.equal(stationKey(station + '駅'), station)
  }
  const yamanote = railLines.find((l) => l.name === 'JR山手線')!.stations
  const pos = yamanote.indexOf('品川')
  assert.deepEqual(yamanote.slice(pos, pos + 4), ['品川', '大崎', '五反田', '目黒'])
  const atOsaki = railLines.filter((l) => l.stations.includes('大崎')).map((l) => l.name)
  assert.deepEqual(new Set(atOsaki), new Set(['JR山手線', 'JR埼京線', 'JR湘南新宿ライン', 'りんかい線']))
})

test('station aliases preserve distinct stations and every populated rental sample has a match', () => {
  for (const row of sample.rows) if (row.station) assert.ok(names.has(stationKey(row.station)), row.station)
  for (const osaki of ['大崎駅', '大崎站', 'ＯＳＡＫＩ Station', 'Ōsaki'])
    assert.equal(stationKey(osaki), '大崎')
  assert.equal(stationKey('Osaki Hirokouji Station'), '大崎広小路')
  assert.equal(stationKey('Takanawa Gateway Station Station'), '高輪ゲートウェイ')
  assert.equal(stationKey('モノレール浜松町駅'), '浜松町')
  assert.equal(stationKey('明治神宮前〈原宿〉駅'), '明治神宮前')
  assert.notEqual(stationKey('品川駅'), stationKey('北品川駅'))
  assert.equal(stationKey(' 未来 駅 '), '未来')
  assert.equal(stationKey(''), '')
})

test('rail names in listings normalize prefixes and provider variants', () => {
  assert.equal(lineKey('ＪＲ京浜東北・根岸線'), 'JR京浜東北線')
  assert.equal(lineKey('ＪＲ横須賀線（東京～横浜）'), 'JR横須賀線')
  assert.equal(lineKey('湘南新宿ライン宇須'), 'JR湘南新宿ライン')
  assert.equal(lineKey('新交通ゆりかもめ'), 'ゆりかもめ')
  assert.equal(lineKey('都営地下鉄三田線'), '都営三田線')
  assert.equal(lineKey('南北線'), '東京メトロ南北線')
  assert.equal(lineKey('未知の路線'), '未知の路線')
  assert.equal(lineKey(''), '')
})
