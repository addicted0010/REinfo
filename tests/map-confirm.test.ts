import assert from 'node:assert/strict'
import test from 'node:test'
import { candidateName, confirmPlace, parsePlaceURL, queriesFor, type GooglePlace, type MapTarget } from '../scripts/map-confirm.ts'

const district = '品川区大崎二丁目'
const name = '架空ハイツ'
const number = '8-4'
const address = '〒141-0032 東京都品川区大崎２丁目８−４'
const marker = '!3d35.61821!4d139.72721'
const pin = { lat: 35.61821, lng: 139.72721 }
const url = (label = name, data = marker) =>
  'https://www.google.com/maps/place/' + encodeURIComponent(label) + '/@35.505,139.534,17z/data=!2m3' + data + '!16sfoo?entry=ttu'
const target: MapTarget = { name, names: [], numbers: [], district }
const place: GooglePlace = { title: name, address, url: url() }

test('Google place marker is independent of camera, query params and duplicated data', () => {
  const raw = url('Garden Tower', marker + '!1m3' + marker).replace('%20', '+')
  assert.deepEqual(parsePlaceURL(raw), { ...pin, label: 'Garden Tower' })
  assert.deepEqual(parsePlaceURL(url(name, encodeURIComponent(marker))), { ...pin, label: name })
  for (const bad of [
    url(name, ''), url(name, '!3d35.60'), url(name, '') + marker, url(name, marker + '!3d35.001!4d139.726'),
    url(name, marker + '!3d35!4d139'), url(name, marker + '!3d0.5!4dNaN'),
    url(name, '!3d90.01!4d139.7'), url(name, '!3d35.6!4d180.9'), url().replace('google.com', 'google.com.example.org'),
    url().replace('https:', 'http:'), url().replace('www.', 'user@www.'), url().replace('/place/', '/search/'),
    url().replace('/data=', '/directions/'), url().replace(/place\/[^/]+/, 'place/%FE'), 'not a URL',
  ]) assert.equal(parsePlaceURL(bad), undefined, bad)
})

test('name-only query first, then vetted alias and district without private listing details', () => {
  assert.deepEqual(queriesFor(target), [name, name + ' 東京都' + district])
  const alternative = { ...target, numbers: ['8-4'], names: [name, 'Kaku Heights', '架空ハイツ３０１', '2-8-4'] }
  assert.deepEqual(queriesFor(alternative), [name, 'Kaku Heights', name + ' 東京都' + district, 'Kaku Heights 東京都' + district])
  for (const unsafe of ['架空ハイツ B1203', '架空ハイツ 12万円', '架空ハイツ 302号室', 'URL https://invalid.com', '架空ハイツ\n秘密'])
    assert.deepEqual(queriesFor({ ...alternative, name: unsafe }), [])
  assert.deepEqual(queriesFor({ ...target, district: '品川区大崎2-8-4' }), [])
  const renamed = { ...target, name: '新ハイツ（旧名 旧ハイツ）' }
  assert.ok(queriesFor(renamed).includes('旧ハイツ'))
  assert.ok(candidateName(renamed, '新ハイツ'))
  assert.ok(!candidateName(renamed, '旧ハイツ'))
  assert.ok(candidateName({ ...renamed, names: ['旧ハイツ'] }, '旧ハイツ'))
})

test('equivalent writing keeps phase, geographical qualifiers and exact wing', () => {
  for (const [a, b] of [
    ['テストハイツⅡ', 'テストハイツ2'], ['架空マンション２号館', '架空マンション2号棟'],
    ['グリーンヒルズ髙輪', 'Green Hills Takanawa'], ['ウイング大崎', 'ウィング大崎'],
    ['THE CLASS 南麻布', 'ザ・クラス南麻布'], ['リビオタワー品川', 'Livio Tower Shinagawa'],
    ['Blue Residence (ブルーレジデンス)', 'ブルーレジデンス'],
  ]) assert.ok(candidateName({ ...target, name: a }, b), a)
  for (const [a, b] of [
    ['架空アパート2号棟', '架空アパート1号棟'], ['架空ハウスA棟', '架空ハウス'],
    ['架空ハウスE', '架空ハウス'], ['架空ハウス', '架空ハウスWEST'], ['東大崎ガーデン', '大崎ガーデン'],
    ['テストハイツⅡ', 'テストハイツI'], ['架空タワー(北館)', '架空タワー'],
    ['Blue Residence (ガーデンレジデンス)', 'Blue Residence'],
  ]) assert.ok(!candidateName({ ...target, name: a }, b), a)
  for (const suffix of ['A棟', '1号棟', 'WEST', 'イースト', 'B'])
    assert.ok(!candidateName({ ...target, name: name + suffix, names: [name] }, name))
})

test('use Google number even when an external source disagrees and reject internal conflicts', () => {
  const result = confirmPlace({ ...target, numbers: ['8-5'] }, place)
  assert.ok(result.ok)
  assert.deepEqual([result.lat, result.lng, result.number], [pin.lat, pin.lng, number])
  assert.match(result.method, /Google/)
  const prefixed = { ...place, url: url(address + ' ' + name), address: '' }
  assert.ok(candidateName(target, address + ' ' + name))
  assert.ok(confirmPlace(target, prefixed).ok)
  for (const raw of [address + ' ' + name, '住所： 東京都品川区大崎2丁目8番4号', '東京都品川区大崎2-8-4']) {
    const checked = confirmPlace(target, { ...place, address: raw })
    assert.ok(checked.ok && checked.number === number, raw)
  }
  for (const raw of ['東京都品川区大崎2-8-5', '東京都品川区大崎3丁目8-4', address + ' ほかのビル', address + ' A棟'])
    assert.equal(confirmPlace(target, { ...prefixed, address: raw }).ok, false, raw)
})

test('hold failed identity, non-building destinations, unresolved projects and implausible distances', () => {
  for (const patch of [
    { title: '別の建物' }, { url: url('別の建物') }, { title: '' }, { address: '' }, { address: '東京都港区三田2-8-4' },
    { category: '不動産仲介業' }, { category: '駐車場' }, { category: 'Restaurant' }, { url: url('駐車場 ' + name) },
    { url: url(name, '!3d35.72!4d139.8') }, { url: url(name, '!3d35.617743!4d139.726681') },
  ]) assert.ok(!confirmPlace(target, { ...place, ...patch }).ok, JSON.stringify(patch))
  const complex = '大崎ウエストシティタワーズ'
  assert.ok(!confirmPlace({ ...target, name: complex }, { ...place, title: complex, url: url(complex) }).ok)
  assert.deepEqual(confirmPlace({ ...target, ambiguous: '楼龄冲突' }, place), { ok: false, reason: '楼龄冲突' })
})

test('a chome alone needs a strict original name match and an explicit residential category', () => {
  const panel = { ...place, address: district }
  assert.ok(!confirmPlace(target, panel).ok)
  const residential = { ...panel, category: '集合住宅' }
  const ok = confirmPlace(target, residential)
  assert.ok(ok.ok && !ok.number)
  assert.ok(!confirmPlace({ ...target, name: '新ハイツ', names: [name] }, residential).ok)
  const street = confirmPlace(target, { ...place, address: '品川区大崎2丁目8' })
  assert.ok(street.ok && street.number === '8')
})
