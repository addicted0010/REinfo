import assert from 'node:assert/strict'
import test from 'node:test'
import data from '../data/wardGeo.json' with { type: 'json' }
import { wardPoint } from '../src/wardGeo.ts'

test('SUUMO full-width and Japanese chome addresses match a district, not a building', () => {
  const shinagawa = wardPoint('東京都品川区西五反田３', '')
  assert.deepEqual(shinagawa, {
    lat: 35.62781,
    lng: 139.71637,
    precision: 'block',
    source: data['品川区'].source,
  })
  assert.deepEqual(wardPoint('品川区 西五反田三丁目６番地', ''), shinagawa)
  const odaiba = wardPoint('東京都港区台場２-2', '')
  assert.deepEqual(odaiba, {
    lat: 35.62722,
    lng: 139.775903,
    precision: 'block',
    source: data['港区'].source,
  })
  assert.deepEqual(wardPoint('東京都港区台場２丁目２－１', ''), odaiba)
  assert.deepEqual(wardPoint('港区台場二丁目', ''), odaiba)
  assert.notDeepEqual(wardPoint('港区台場1', ''), odaiba)
  assert.ok(wardPoint('東京都港区麻布永坂町１６', ''))
  assert.ok(wardPoint('東京都港区麻布十番3-2', ''))
})

test('only known wards, valid chome and exact tower matches receive coordinates', () => {
  assert.deepEqual(wardPoint('東京都品川区', '大崎ウエストシティタワーズＷ棟'), wardPoint('品川区大崎２', ''))
  assert.deepEqual(wardPoint('東京都港区', 'シティタワー麻布十番'), wardPoint('港区三田1', ''))
  for (const address of [
    '',
    '東京都港区',
    '大阪府大阪市港区台場２',
    '東京都港区台場',
    '東京都港区台場２１-５',
    '品川区西五反田３５丁目',
  ]) {
    assert.equal(wardPoint(address, '大崎ウエストシティタワーズＷ棟'), undefined)
  }
  assert.equal(wardPoint('東京都品川区', '大崎ウエストシティタワーズ'), undefined)
})

test('district and tower indexes cover their named records without guessing coordinates', () => {
  for (const [ward, info] of Object.entries(data)) {
    for (const [town, center] of Object.entries(info.centers)) {
      const point = wardPoint('東京都' + ward + town, '')
      assert.ok(point && point.lat > 35.5 && point.lat < 35.75 && point.lng > 139.63 && point.lng < 139.85)
      assert.deepEqual([point.lat, point.lng], center)
    }
    for (const [building, [town]] of Object.entries(info.towers)) {
      assert.deepEqual(wardPoint(ward, building), wardPoint(ward + town, ''))
    }
  }
})
