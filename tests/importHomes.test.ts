import assert from 'node:assert/strict'
import test from 'node:test'
import { findImages, parseHomes } from '../src/importHomes.ts'
import { listing } from '../server/model.ts'

// Minimal offline fixtures based on the archive's visible headings and table labels.
const url = 'https://www.homes.co.jp/archive/b-27224887/u-705871/'
const page = (body: string, link = url) => `
  <link rel="canonical" href="${link}">
  <h1>【募集中あり】レジディア大井町 <span>１Ｒ</span> ６階</h1>
  <h2>部屋情報</h2>${body}`
const details = `
  <h3>物件概要</h3><table>
  <tr><th>所在地</th><td>東京都品川区大井1丁目22-3</td></tr>
  <tr><th>交通</th><td><ul><li>JR京浜東北・根岸線 / 大井町駅 徒歩3分</li><li>別駅 徒歩10分</li></ul></td></tr>
  <tr><th>AI予測価格</th><td>5,900万円 〜 8,760万円</td></tr>
  <tr><th>専有面積</th><td>27.08m<sup>2</sup></td></tr>
  <tr><th>所在階/階数</th><td>6階/13階</td></tr>
  <tr><th>主採光</th><td>南</td></tr>
  <tr><th>間取り</th><td>1R</td></tr></table>
  <h2>レジディア大井町の部屋情報</h2>
  <table><tr><th>専有面積</th><td>99.08㎡</td></tr></table>
  <h2>LIFULL HOME'S掲載の価格情報</h2>`
const rent = `
  <h4>レジディア大井町の賃貸掲載履歴</h4>
  <table>
    <tr><th>年/月</th><th>賃料</th></tr>
    <tr><td>2025年11月</td><td>14.8万円 / 月</td></tr>
    <tr><td>2023年11月〜2023年12月</td><td>11.8万円 / 月</td></tr>
    <tr><td>2012年4月～2013年5月</td><td>110,000円 / 月</td></tr>
  </table>`
const sale = `
  <h4>売買掲載履歴</h4>
  <table>
    <tr><th>年/月</th><th>価格</th></tr>
    <tr><td>2026年9月</td><td>1億<span>1,280</span>万円</td></tr>
    <tr><td>2026年7月〜8月</td><td>1億1480万円</td></tr>
    <tr><td>2026年6月</td><td>価格未定</td></tr>
  </table>`

test('a valid unit followed by over-limit markup yields no partial history or attachments', () => {
  const html = page(sale + '<div>'.repeat(257))
  assert.throws(() => parseHomes(html), /invalid_archive/)
  assert.throws(() => findImages(html), /invalid_archive/)
})

test('extracts just the unit, preserving month precision and integer yen', () => {
  const html = page(
    details +
      rent +
      `<h2>レジディア大井町の建物情報</h2>
    <dl><dt>築年月（築年数）</dt><dd>2005年12月 (築22年)</dd></dl>`,
  )
  const [entry] = parseHomes(html)
  assert.deepEqual(entry, {
    id: 'homes-705871-rent',
    source: 'LIFULL HOME’S',
    url,
    kind: 'rent',
    building: 'レジディア大井町',
    address: '東京都品川区大井1丁目22-3',
    station: '大井町',
    walk: 3,
    floor: 6,
    floors: 13,
    area: 27.08,
    layout: '1R',
    direction: '南',
    built: '2005-12',
    history: [
      { date: '2012-04', end: '2013-05', yen: 110000 },
      { date: '2023-11', end: '2023-12', yen: 118000 },
      { date: '2025-11', yen: 148000 },
    ],
  })
  assert.doesNotThrow(() => listing(entry, 'import'))
  assert.deepEqual(findImages(html), [])
})

test('keeps sale and rent separate, ignores other rooms and collapses duplicate tables', () => {
  const other = sale.replace('売買掲載履歴', '別の建物の売買掲載履歴').replace('1,280', '4,590')
  const building = sale.replace('<th>価格</th>', '<th>価格</th><th>面積</th>').replace('1,280', '3,800')
  const neighbors = '<h2>同じ建物の部屋情報</h2>' + sale.replace('1,280', '4,000')
  const rows = parseHomes(page(details + rent + sale + rent + other + building + neighbors))
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['sale', 'rent'],
  )
  assert.deepEqual(rows[0].history, [
    { date: '2026-07', end: '2026-08', yen: 114800000 },
    { date: '2026-09', yen: 112800000 },
  ])
  assert.equal(rows[1].history.length, 3)
  const [minimal] = parseHomes(page(sale))
  assert.equal(minimal.area, null)
  assert.equal(minimal.floor, 6)
})

test('matches existing W tower record and handles contiguous Japanese title spans', () => {
  const html = page(details + sale, 'https://www.homes.co.jp/archive/b-27230217/u-35593725/')
    .replace('レジディア大井町 <span>１Ｒ</span> ６階', '大崎ウエストシティタワーズＷ棟<span>1LDK</span>15階')
    .replace('1R', '1LDK')
    .replace('6階/13階', '15階/39階')
    .replace('27.08m<sup>2</sup>', '46.39㎡')
    .replace('売買掲載履歴', '大崎ウエストシティタワーズW棟の売買掲載履歴')
  const [entry] = parseHomes(html)
  assert.equal(entry.id, 'homes-35593725-sale')
  assert.equal(entry.building, '大崎ウエストシティタワーズW棟')
  assert.equal(entry.floor, 15)
  assert.equal(entry.area, 46.39)
})

test('rejects non-unit archives, mixed origins, invalid periods and conflicting prices', () => {
  for (const html of [
    '',
    '<html>Access denied</html>',
    page(details),
    page(rent, url.replace('u-705871/', '')),
    page(rent, url.replace('homes.co.jp', 'homes.co.jp.example.com')),
    page(rent, url + '?query'),
    page(rent).replace('canonical', 'alternate'),
    page(rent.replace('2025年11月', '2025年13月')),
    page(sale + sale.replace('1,280', '1,250')),
  ])
    assert.throws(() => parseHomes(html), /invalid_archive/)
  assert.throws(() => findImages(''), /invalid_archive/)
})

test('only proposes local room attachments; rejects remote media, ads and thumbnails', () => {
  const html = page(`
    <ul>
      <li>1 / 17枚<img src="./room_files/plan%20one.PNG" alt="1 / 17"><p>間取り |</p></li>
      <li><img src="room_files/living.jpeg" alt="2 / 17"><p>リビング/ダイニング | 説明</p></li>
      <li><img src="room_files/front.webp" alt="外観"></li>
    </ul>
    <img src="room_files/living.jpeg" alt="居間">
    <img src="room_files/thumb.jpg" alt="サムネイル 1">
    <img src="room_files/person.jpg" alt="会社の担当者とリビング">
    <img src="room_files/icon.png" alt="間取りアイコン">
    <img src="https://example.com/other.jpg" alt="外観">
    <img src="//example.com/other.jpg" alt="外観">
    <img src="/files/remote.jpg" alt="外観">
    <img src="./room_files/%2e%2e/hidden.png" alt="間取図">
    <img src="other/a.jpg" alt="外観"><img src="room_files/a.jpg" alt="間取図">
    <a href="/archive/b-1/u-2/"><img src="room_files/wrong.png" alt="間取り"></a>
    <h2>レジディア大井町の部屋情報</h2><img src="room_files/neighbor.jpg" alt="寝室">
    ${details}${rent}`)
  assert.deepEqual(findImages(html), [
    { kind: 'plan', name: 'plan one.PNG' },
    { kind: 'photo', name: 'living.jpeg' },
    { kind: 'photo', name: 'front.webp' },
  ])
})

test('uses property heading even when the archive name precedes it', () => {
  const html =
    '<h1><a href="/archive/">不動産アーカイブ</a></h1>' +
    page(details + rent).replace('【募集中あり】', '〖募集中あり〗')
  assert.equal(parseHomes(html)[0].building, 'レジディア大井町')
})
