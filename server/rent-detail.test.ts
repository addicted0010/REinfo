import assert from 'node:assert/strict'
import test from 'node:test'
import { rentDetail } from './rent-detail.ts'

const target = {
  id: 'suumo-jnc-123',
  url: 'https://suumo.jp/chintai/jnc_123/',
  source: 'SUUMO',
  kind: 'rent',
  building: '芝テスト Ａ棟',
  address: '東京都港区芝2',
  layout: '1LDK',
  area: 38.42,
  floor: 5,
  floors: 12,
  direction: null,
  built: null,
  station: '三田',
  walk: 6,
} as const
const field = (key: string, value: string) => `<tr><th>${key}</th><td>${value}</td></tr>`
const canonical = `<link rel="canonical" href="${target.url}">`
function detail(extra = '', gallery = '', title = '芝テスト A棟', floor = '5階') {
  return `${canonical}<h1 class="section_h1-header-title">${title}</h1>
  <table class="property_view_table">
  ${field('所在地', '東京都港区芝２丁目')}${field('間取り', '１ＬＤＫ')}
  ${field('専有面積', '38.42m<sup>2</sup>')}${field('階', floor)}</table>
  <table class="table_gaiyou">${field('SUUMO<br>物件コード', '405678')}${extra}</table>
  <ul id="js-view_gallery-list">${gallery}</ul>`
}

test('rental detail reads structured fields, not marketing copy, agency references or similar properties', () => {
  const html =
    detail(
      field('階建', '５階／地下２地上１２階建') +
        field('向き', '東南向き') +
        field('築年月', '2007年3月') +
        field('バルコニー面積', '3.1㎡') +
        field('取り扱い店舗物件コード', '501') +
        field('備考', '別部屋 502号室、北向き'),
    ) +
    '<table>' +
    field('号室', '123') +
    field('向き', '北') +
    '</table>'
  assert.deepEqual(rentDetail(html, target), {
    floor: 5,
    floors: 12,
    direction: '南東',
    built: '2007-03',
    room: null,
    balconyArea: 3.1,
    images: [],
  })
  const partial = detail(
    field('階建', 'B1階/12階地下2階建') +
      field('築年月', '築7年') +
      field('向き', '南・北') +
      field('バルコニー面積', '1～3㎡'),
    '',
    undefined,
    '地下1階',
  )
  assert.deepEqual(rentDetail(partial, { ...target, floor: null }), {
    floor: -1,
    floors: 12,
    direction: null,
    built: null,
    room: null,
    balconyArea: null,
    images: [],
  })
})

test('a unit number requires a labelled room field or an unambiguous suffix on this building', () => {
  assert.equal(rentDetail(detail(field('部屋番号', 'Ａ－５０２号室')), target).room, 'A502')
  assert.equal(rentDetail(detail('', '', '芝テスト A棟 ５０３号室'), target).room, '503')
  assert.equal(rentDetail(detail('', '', '芝テスト A棟 Ｎ２号室'), target).room, 'N2')
  const building = 'チュリス西麻布'
  const label = building + '（チュリスニシアザブ） 401号室'
  assert.equal(rentDetail(detail('', '', label), { ...target, building }).room, '401')
  assert.throws(() => rentDetail(detail('', '', building + '（ウエストタワー）'), { ...target, building }))
  assert.equal(rentDetail(detail(field('号室', '5XX')), target).room, null)
  assert.equal(rentDetail(detail('', '', '芝テスト A棟 5＊＊号室'), target).room, null)
  assert.throws(
    () => rentDetail(detail(field('部屋番号', '502'), '', '芝テスト A棟 503号室'), target),
    /does not match listing/,
  )
})

test('wing aliases respect the tower and a floor label is never a room number', () => {
  const west = { ...target, building: '白金ザ・スカイ West' }
  const page = (name: string) => detail(field('向き', '東'), '', '白金ザ・スカイ ' + name)
  assert.equal(rentDetail(page('西棟'), west).direction, '東')
  assert.equal(rentDetail(page('WEST棟 5F号室'), west).room, null)
  assert.equal(rentDetail(page('西棟 ５階'), west).room, null)
  assert.equal(rentDetail(page('西棟 ５０１号室'), west).room, '501')
  for (const name of ['', '東棟', 'EAST', 'WEST棟 6F号室'])
    assert.throws(() => rentDetail(page(name), west), /does not match listing/)
  assert.equal(rentDetail(detail(field('号室', '12F')), target).room, null)
})

test('rental identity checks reject redirects, mismatched URLs, names, layouts and conflicting specifications', () => {
  const specs =
    field('階建', '5階/12階建') +
    field('向き', '南') +
    field('築年月', '2020年12月') +
    field('号室', '503') +
    field('バルコニー面積', '3.2m2')
  const html = detail(specs)
  for (const bad of [html.replace(canonical, ''), canonical + html, html.replace('jnc_123', 'jnc_555')])
    assert.throws(() => rentDetail(bad, target), /unexpected rental detail URL/)
  for (const changes of [
    { kind: 'sale' as const },
    { source: 'Other' },
    { url: target.url + '?bc=5' },
    { id: 'suumo-bc-123' },
  ])
    assert.throws(() => rentDetail(html, { ...target, ...changes }), /unexpected rental detail URL/)
  for (const changes of [
    { address: '東京都品川区芝２' },
    { building: '芝テスト B棟' },
    { layout: '2LDK' },
    { area: 38.41 },
    { floor: 4 },
    { floors: 13 },
    { direction: '北' },
    { built: '2021-04' },
    { room: '504' },
    { balconyArea: 5 },
  ])
    assert.throws(() => rentDetail(html, { ...target, ...changes }), /does not match listing/)
  for (const bad of [
    detail(field('階建', '3階/12階建')),
    detail(field('階建', '5階/3階建')),
    html.replace('38.42', '38.42～39.1'),
    html.replace('１ＬＤＫ', ''),
    html.replace('property_view_table', 'other'),
  ])
    assert.throws(() => rentDetail(bad, target), /does not match listing/)
})

test('rental images use the verified primary offer code, label and original path, with rooms before facades', () => {
  const url = (suffix: string) =>
    'https://img01.suumo.com/front/gazo/fr/bukken/678/405678/405678_' + suffix + '.jpg'
  const img = (name: string, src: string) =>
    `<img class="property_view_object-img" alt="${name}" data-src="${src}">`
  const html =
    detail(
      '',
      [
        img('建物外観', url('go')),
        img('キッチン', url('2o')),
        img('キッチン', url('2o')),
        img('居室・リビング　洋室です', url('ro')),
        img('その他部屋・スペース　寝室', url('10o')),
        img('その他部屋・スペース　他の号室', url('11o')),
        img('間取り図', url('co')),
        img('寝室', url('s1o')),
        img('別の物件', url('3o')),
        img('居室　※同タイプ別部屋', url('4o')),
        img('間取り図', url('5o')),
        img('キッチン', url('6o').replace('img01.suumo.com', 'example.invalid')),
        img('キッチン', url('7o').replaceAll('405678', '505678')),
        img('キッチン', url('8o') + '?size=100'),
      ].join(''),
    ) + img('玄関', url('9o'))
  assert.deepEqual(rentDetail(html, target).images, [
    { kind: 'plan', url: url('co') },
    { kind: 'photo', url: url('ro') },
    { kind: 'photo', url: url('2o') },
    { kind: 'photo', url: url('10o') },
    { kind: 'photo', url: url('go') },
  ])
  assert.deepEqual(rentDetail(html.replace('SUUMO<br>物件コード', '店舗物件コード'), target).images, [])
  const direct = { ...target, id: 'suumo-bc-405678', url: 'https://suumo.jp/chintai/bc_405678/' }
  const directHtml = html.replace(target.url, direct.url)
  assert.equal(rentDetail(directHtml, direct).images.length, 5)
  assert.throws(
    () => rentDetail(directHtml.replace('>405678<', '>555555<'), direct),
    /does not match listing/,
  )
})
