import assert from 'node:assert/strict'
import test from 'node:test'
import { suumoPage } from './suumo.ts'
import { listing } from './model.ts'

test('SUUMO monthly rent excludes optional upfront and recurring fees; unknowns stay null', () => {
  const offer = (id: number, management: string, deposit: string, key: string) => `
  <tr class="js-cassette_link">
    <td></td><td></td><td>5階</td>
    <td><span class="cassetteitem_price--rent">12.5万円</span>
    <span class="cassetteitem_price--administration">${management}</span></td>
    <td><span class="cassetteitem_price--deposit">${deposit}</span>
    <span class="cassetteitem_price--gratuity">${key}</span></td>
    <td><span class="cassetteitem_menseki">30.2m²</span></td>
    <td><a class="js-cassette_link_href" href="/chintai/jnc_${id}/"></a></td>
  </tr>`
  const html = `<title>港区の賃貸情報</title>
    <div class="cassetteitem"><div class="cassetteitem_detail-col1">東京都港区芝</div>
    <div class="cassetteitem_content-title">芝テスト</div>
    <table>${offer(1, '１３，０００円', '25万円', '12.3456万円')}
    ${offer(2, '-', '1ヶ月', '0円')}${offer(3, '1,23円', '12.34567万円', '1円〜2円')}</table></div>`
  const result = suumoPage(html, 'minato', 'rent', '2026-12-24')
  assert.deepEqual(
    result.rows.map((r) => [r.history[0].yen, r.managementYen, r.depositYen, r.keyMoneyYen]),
    [
      [125000, 13000, 250000, 123456],
      [125000, null, null, 0],
      [125000, null, null, null],
    ],
  )
})

const day = '2025-01-02'

function rental(age: string, routes: string[] = []) {
  const html = `<title>品川区の賃貸</title>
    <div class="cassetteitem"><div class="cassetteitem_detail-col1">東京都品川区大崎</div>
    <div class="cassetteitem_content-title">大崎テスト</div>
    <div class="cassetteitem_detail-col3"><div>${age}</div><div>地下1地上15階建</div></div>
    ${routes.map((route) => '<div class="cassetteitem_detail-text">' + route + '</div>').join('')}
    <table><tr class="js-cassette_link">
    <td></td><td></td><td>5階</td>
    <td><span class="cassetteitem_price--rent">12.5万円</span></td>
    <td><span class="cassetteitem_menseki">30.2m²</span></td>
    <td><a class="js-cassette_link_href" href="/chintai/jnc_123/"></a></td>
    </tr></table></div>`
  return suumoPage(html, 'shinagawa', 'rent', day).rows[0]
}

test('advertised rental age is dated without inventing a completion month', () => {
  for (const [label, years] of [
    ['新築', 0],
    ['築１２年', 12],
    ['築99年以上', null],
    ['築年不詳', null],
    ['新築予定', null],
    ['', null],
  ] as const) {
    const row = rental(label)
    assert.equal(row.floors, 15)
    assert.equal(row.built, null)
    const { details } = listing(row, 'catalog')
    assert.equal(details.ageYears, years)
    assert.equal(details.ageAsOf, years == null ? null : day)
  }
})

test('importing a rental age requires a pair with a valid calendar day', () => {
  const row = rental('築8年')
  for (const change of [
    { ageYears: null },
    { ageAsOf: null },
    { ageAsOf: '2025-01' },
    { ageAsOf: '2024-02-30' },
    { ageYears: -1 },
    { ageYears: 3.5 },
  ])
    assert.throws(() => listing({ ...row, ...change }, 'import'))
  const { ageYears, ageAsOf, ...legacy } = row
  assert.doesNotThrow(() => listing(legacy, 'import'))
})

test('the shortest station walk retains the station name and excludes bus connections', () => {
  const bus = [
    'ＪＲ山手線/品川駅 バス13分 (バス停)品川シーサイド駅前 歩1分',
    '都営バス 橋86/二ノ橋 歩2分',
    '都営 品97 千駄ヶ谷駅 行き/墓地下 歩3分',
  ]
  const row = rental('新築', [
    ...bus,
    'ＪＲ山手線/大崎駅 歩11分',
    '都営浅草線／五反田駅 徒歩６分',
    '池上線/大崎広小路駅 歩6分',
    'ＪＲ山手線/大崎駅 歩13分',
    'ＪＲ山手線/五反田駅 歩7分',
  ])
  assert.deepEqual([row.station, row.walk], ['五反田', 6])
  assert.deepEqual(row.routes, [
    { station: '五反田', line: '都営浅草線', walk: 6 },
    { station: '大崎広小路', line: '池上線', walk: 6 },
    { station: '五反田', line: 'JR山手線', walk: 7 },
    { station: '大崎', line: 'JR山手線', walk: 11 },
  ])
  const missing = rental('新築', bus)
  assert.deepEqual([missing.station, missing.walk], ['', null])
  assert.equal(missing.routes, undefined)
})

test('station route import is bounded, normalized and preserves the nearest walk', () => {
  const row = rental('築8年')
  const route = { station: '大崎駅', line: 'ＪＲ山手線', walk: 11 }
  for (const routes of [
    '大崎',
    [null],
    [{ ...route, walk: null }],
    [{ ...route, station: '' }],
    [{ ...route, line: 'x'.repeat(161) }],
    [{ ...route, walk: 1441 }],
    [{ ...route, walk: -1 }],
    [{ ...route, walk: 1.5 }],
    Array(33).fill(route),
  ])
    assert.throws(() => listing({ ...row, routes }, 'import'))
  const data = listing({ ...row, routes: [route, { station: '品川', walk: 5 }] }, 'import').details
  assert.deepEqual(data.routes, [
    { station: '品川', line: '', walk: 5 },
    { station: '大崎', line: 'JR山手線', walk: 11 },
  ])
  assert.deepEqual([data.station, data.walk], ['品川', 5])
  assert.deepEqual(listing({ ...row, ...data }, 'import').details, data)
})

test('resale balcony area requires a single, explicitly labelled square-metre measurement', () => {
  const row = (extra: string) =>
    suumoPage(
      `<title>港区 中古マンション</title>
      <div class="property_unit"><div class="property_unit-title"><a href="/ms/chuko/tokyo/sc_minato/nc_123/">港テスト</a></div>
      <dl><dt>所在地</dt><dd>東京都港区芝</dd></dl>
      <dl><dt>販売価格</dt><dd>1億円</dd></dl>
      <dl><dt>専有面積</dt><dd>58.86㎡（壁芯）</dd></dl>
      <dl><dt>専用庭</dt><dd>20m2</dd></dl>
      <dl><dt>合計面積</dt><dd>80m2</dd></dl>
      ${extra}</div>`,
      'minato',
      'sale',
      day,
    ).rows[0]
  const balcony = (text: string) => `<dl><dt>バルコニー</dt><dd>${text}</dd></dl>`
  for (const text of ['4.91m<sup>2</sup>', '4.91m2', '４．９１ ㎡', '4.91m²']) {
    const parsed = row(balcony(text))
    assert.equal(parsed.area, 58.86)
    assert.equal(parsed.balconyArea, 4.91)
    assert.equal(listing(parsed, 'catalog').details.balconyArea, 4.91)
  }
  for (const extra of [
    '',
    balcony('-'),
    balcony('4.91'),
    balcony('4.91m²～8.1m²'),
    balcony('4～8㎡'),
    balcony('4.91㎡・専用庭20㎡'),
    balcony('4.91㎡（合計）'),
    balcony('4<br>91m2'),
    balcony('4</dd><dd>91m2'),
    balcony('4.91㎡') + balcony('8㎡'),
    balcony('0m2'),
    balcony('9999999m2'),
  ]) {
    const parsed = row(extra)
    assert.equal('balconyArea' in parsed, false)
    assert.equal('balconyArea' in listing(parsed, 'catalog').details, false)
  }
  for (const value of [0, -1, NaN, '4.91', 9999999])
    assert.throws(() => listing({ ...row(''), balconyArea: value }, 'import'), { field: 'balconyArea' })
})

test('resale access handles quoted stations, multiple lines and bus-only ads', () => {
  const resale = (line: string) => {
    const html = `<title>港区 中古マンション</title>
      <div class="property_unit"><div class="property_unit-title"><a href="/ms/chuko/tokyo/sc_minato/nc_123/">港テスト</a></div>
      <dl><dt>所在地</dt><dd>東京都港区芝</dd></dl>
      <dl><dt>販売価格</dt><dd>1億円</dd></dl>
      <dl><dt>専有面積</dt><dd>50m2</dd></dl>
      <dl><dt>築年月</dt><dd>2000年3月</dd></dl>
      <dl><dt>沿線・駅</dt><dd>${line}</dd></dl></div>`
    const row = suumoPage(html, 'minato', 'sale', day).rows[0]
    assert.equal(row.built, '2000-03')
    assert.equal(row.ageYears, undefined)
    return [row.station, row.walk, row.routes]
  }
  assert.deepEqual(resale('ＪＲ山手線「品川」バス4分停歩3分'), ['', null, undefined])
  assert.deepEqual(resale('ＪＲ山手線「品川」バス4分 「港南」徒歩3分'), ['', null, undefined])
  assert.deepEqual(resale('山手線「田町駅」徒歩10分<br>三田線「三田」徒歩7分'), [
    '三田',
    7,
    [
      { line: '三田線', station: '三田', walk: 7 },
      { line: '山手線', station: '田町', walk: 10 },
    ],
  ])
})
