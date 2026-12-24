import assert from 'node:assert/strict'
import test from 'node:test'
import { listing } from './model.ts'
import { collectRent, rentalUrl } from './rental-source.ts'

const day = '2024-01-01'
const section = (key: string, price = '16.8', details = '10階 / ワンルーム / 31.08㎡ / 南西向き') => `
  <div class="property-section">
    <div class="rent-info-wrapper"><p class="price-text"><span>${price}</span>万円</p>
      <div class="management-fee">管理費等 10,000円</div>
    </div>
    <div class="property-description"><div>敷金/礼金/保証金 1ヶ月/2ヶ月/-</div><p>${details}</p></div>
    <a href="/rent/bkdetail/${key}/" data-test="detail-button">詳細を見る</a>
  </div>`
const card = (sections: string, type = '分譲賃貸マンション') => `
  <div class="property-index-lease-card">
    <div class="description-section"><h2 class="property-title">テスト棟</h2>
      <p class="description-tag">${type}</p>
      <div class="content"><p>品川区小山４丁目</p><p>東急目黒線 武蔵小山駅 徒歩3分</p><p>2003年02月 築</p></div>
    </div>
    ${sections}
  </div>`
const page = (cards: string, range = '1~1件表示 / 1件中', next = '') => `
  <title>【三井のリハウス】東京都品川区の賃貸物件情報</title>
  <main>${range}<section class="property-index-lease-list">${cards}</section>
  ${next ? '<a href="' + next + '">次へ</a>' : ''}</main>`

test('rental cards carry distinct ad IDs and monthly rent in JPY, ignoring management fees and office listings', async () => {
  const first = card(section('4Ab321') + section('C8', '13.055', '地下1階 / 1K / 29.30㎡ / -'))
  const other = card(section('off1'), '店舗・事務所')
  const html = page(first + other, '1~3件表示 / 3件中')
  const rows = await collectRent(async () => html, day, 'shinagawa')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], {
    id: 'rehouse-rent-4ab321',
    kind: 'rent',
    source: '三井のリハウス',
    building: 'テスト棟',
    url: 'https://www.rehouse.co.jp/rent/bkdetail/4Ab321/',
    address: '東京都品川区小山4丁目',
    station: '武蔵小山',
    walk: 3,
    routes: [{ line: '東急目黒線', station: '武蔵小山', walk: 3 }],
    built: '2003-02',
    floor: 10,
    floors: null,
    direction: '南西',
    managementYen: 10000,
    layout: 'ワンルーム',
    area: 31.08,
    history: [{ date: day, yen: 168000 }],
  })
  assert.equal(rows[1].floor, -1)
  assert.equal(rows[1].history[0].yen, 130550)
  assert.equal(rows[1].direction, null)
  for (const record of rows) assert.doesNotThrow(() => listing(record, 'import'))
})

test('rental cards retain multiple station walks and ignore bus connections', async () => {
  const html = page(card(section('X'))).replace(
    '東急目黒線 武蔵小山駅 徒歩3分',
    '東急目黒線 武蔵小山駅 徒歩9分<br>東急目黒線 西小山駅 徒歩６分</p><p>ＪＲ山手線 目黒駅 バス10分 徒歩1分',
  )
  const [row] = await collectRent(async () => html, day, 'shinagawa')
  assert.deepEqual([row.station, row.walk], ['西小山', 6])
  assert.deepEqual(row.routes, [
    { line: '東急目黒線', station: '西小山', walk: 6 },
    { line: '東急目黒線', station: '武蔵小山', walk: 9 },
  ])
})

test('rental collection only requests expected ward pages and timestamps across the new year', async () => {
  const html = (a: string) => page(card(section(a, '17', '3LDK / 74.8㎡ / 北向き')))
  const pages = new Map([
    [rentalUrl('shinagawa'), html('AA')],
    [
      rentalUrl('minato'),
      page(card(section('BB')), '1~1件表示 / 2件中', rentalUrl('minato', 2)).replaceAll('品川区', '港区'),
    ],
    [
      rentalUrl('minato', 2),
      html('CC').replaceAll('品川区', '港区').replace('1~1件表示 / 1件中', '2~2件表示 / 2件中'),
    ],
  ])
  const seen: string[] = []
  const rows = await collectRent(async (url) => {
    seen.push(url)
    return pages.get(url)!
  }, day)
  assert.deepEqual(seen, [...pages.keys()])
  assert.equal(rows.length, 3)
  assert.equal(rows[0].floor, null)
  assert.equal(rows[2].area, 74.8)
  const before = await collectRent(async () => html('AA'), '2023-12-31', 'shinagawa')
  assert.equal(rows[0].id, before[0].id)
  assert.equal(rows[0].history[0].date, day)
  assert.equal(before[0].history[0].date, '2023-12-31')
})

test('missing cards, wrong ward, ambiguous price, missing or unsafe pagination, or duplicate ads fail a ward', async () => {
  const ok = card(section('AD'))
  for (const html of [
    '<html>access denied</html>',
    page(ok).replaceAll('品川区', '港区'),
    page(ok).replace('万円', '円'),
    page(ok).replace('31.08㎡', '-'),
    page(ok).replace('/rent/bkdetail/AD/', 'https://example.org/'),
    page(ok, '1~2件表示 / 2件中'),
    page(ok, '1~1件表示 / 2件中'),
    page(ok, '1~1件表示 / 2件中', 'https://example.org/next'),
    page(ok + ok, '1~2件表示 / 2件中'),
  ])
    await assert.rejects(
      collectRent(async () => html, day, 'shinagawa'),
      /三井のリハウス/,
    )
})

test('ambiguous management fees are not inferred from the rent, deposit or a month multiplier', async () => {
  const html = page(card(section('M'))).replace('10,000円', '1ヶ月')
  const [entry] = await collectRent(async () => html, day, 'shinagawa')
  assert.equal(entry.managementYen, null)
  assert.equal(entry.history[0].yen, 168000)
})
