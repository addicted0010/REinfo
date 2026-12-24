import test from 'node:test'
import assert from 'node:assert/strict'
import { listing } from './model.ts'
import { collectSale, collectTowerRent, towerAsOf, towerUrl, type TowerWard } from './sale-source.ts'

const today = '2026-12-24'
const seedUrl = 'https://towers.select/tokyo/shinagawa-ku/park-city-osaki-the-tower/rooms/'

function page(ward: TowerWard, kind: 'sale' | 'rent', rows: string[], total = rows.length) {
  const sale = kind === 'sale'
  return `<link rel="canonical" href="${towerUrl(ward, kind)}">
    <p>情報基準日は2026-12-23。</p>
    <h2>${sale ? '売買' : '賃貸'}住戸（${total}件）</h2>
    <table><thead><tr>
    <th>建物名</th><th>${sale ? '価格' : '賃料'}</th><th>坪単価</th><th>専有面積</th>
    <th>間取り</th><th>所在階</th><th>方位</th><th>管理費</th>
    </tr></thead><tbody>${rows.join('')}</tbody></table>`
}

function row(ward: TowerWard, key: string, price: string) {
  return `<tr>
    <th scope="row"><a href="/tokyo/${ward}-ku/park-city-osaki-the-tower/rooms/${key}/">パークシティ大崎 ザ タワー</a></th>
    <td>${price}</td><td>300万円/坪</td><td>69.00 ㎡</td><td>3LDK・角部屋</td>
    <td>5 階</td><td>東</td><td>20,000 円</td>
    </tr>`
}

test('TOWERS.SELECT uses only the two public sale indexes, preserving source date and existing room ID', async () => {
  const urls: string[] = []
  const shinagawa = page('shinagawa', 'sale', [
    row('shinagawa', 'example1', '1億8,880 万円'),
    row('shinagawa', 'samefloor', '1億2,980万円<span>同じ広さの売出の約2.3倍</span>'),
  ])
  const minato = page('minato', 'sale', [row('minato', 'mt1', '21億 円'), row('minato', 'mt2', '8,000万円')])
  const result = await collectSale(
    async (url) => {
      urls.push(url)
      return url.includes('shinagawa') ? shinagawa : minato
    },
    today,
    undefined,
    [{ url: seedUrl + 'example1/', id: 'test-sale', kind: 'sale', station: '大崎' }],
  )
  assert.deepEqual(urls, [
    'https://towers.select/tokyo/shinagawa-ku/sale/',
    'https://towers.select/tokyo/minato-ku/sale/',
  ])
  assert.equal(towerAsOf(shinagawa), '2026-12-23')
  assert.equal(towerAsOf('情報基準日は2026-02-31。'), null)
  assert.equal(result[0].id, 'test-sale')
  assert.equal(result[0].station, '大崎')
  assert.notEqual(result[1].id, result[0].id)
  assert.equal(result[1].address, '東京都品川区北品川五丁目')
  assert.equal(result[1].floors, 40)
  assert.equal(result[2].address, '東京都港区')
  assert.deepEqual(
    result.map((x) => x.history[0].yen),
    [188800000, 129800000, 2100000000, 80000000],
  )
  for (const entry of result) {
    assert.equal(entry.history[0].date, today)
    assert.doesNotThrow(() => listing(entry, 'import'))
  }
})

test('rent stays separate and uses monthly rent alone without adding management fees', async () => {
  const source = page('shinagawa', 'rent', [
    row('shinagawa', 'example2', '50.8 万円/月').replace('5 階', '37 階').replace('3LDK', '2LDK'),
    row('shinagawa', 'other', '12.3456 万円/月').replace('>東<', '>—<'),
  ])
  const rentals = await collectTowerRent(
    async (url) => {
      assert.equal(url, 'https://towers.select/tokyo/shinagawa-ku/rent/')
      return source
    },
    today,
    'shinagawa',
    [{ url: seedUrl + 'example2/', id: 'test-rent', kind: 'rent' }],
  )
  assert.equal(rentals[0].id, 'test-rent')
  assert.equal(rentals[0].layout, '2LDK')
  assert.equal(rentals[0].floor, 37)
  assert.equal(rentals[0].kind, 'rent')
  assert.equal(rentals[0].history[0].yen, 508000)
  assert.equal(rentals[1].history[0].yen, 123456)
  assert.equal(rentals[1].direction, null)
  assert.doesNotThrow(() => listing(rentals[0], 'import'))
})

test('failed, partial or ambiguous pages never stand in for a complete ward', async () => {
  const ad = row('minato', 'abcd', '8,000万円')
  const html = page('minato', 'sale', [ad])
  for (const bad of [
    'Access denied',
    page('minato', 'sale', [ad], 2),
    page('minato', 'sale', [ad, ad]),
    html.replace('8,000万円', '未定'),
    html.replace('8,000万円', '80,00万円'),
    html.replace('8,000万円', '8,000万円/月'),
    html.replace('2026-12-23', '2026-12-25'),
    html.replace('>価格<', '>賃料<'),
    html.replace('/park-city-osaki-the-tower/', '/../../'),
    html.replace('href="/tokyo/', 'href="https://unrelated.test/tokyo/'),
  ])
    await assert.rejects(
      collectSale(async () => bad, today, 'minato'),
      /TOWERS.SELECT/,
    )
  await assert.rejects(
    collectSale(async () => html, today, 'shinagawa'),
    /TOWERS.SELECT/,
  )
  await assert.rejects(
    collectSale(
      async () => {
        throw new Error('HTTP 429')
      },
      today,
      'minato',
    ),
    /HTTP 429/,
  )
})

test('rental fees follow the actual headers and never reuse a sale maintenance column', async () => {
  const sample = row('minato', 'fee', '20万円/月').replace(
    '<td>20,000 円</td>',
    '<td>—</td><td>20,000 円</td><td>40.125 万円</td>',
  )
  const html = page('minato', 'rent', [sample]).replace(
    '<th>管理費</th>',
    '<th>礼金</th><th>管理費（月額）</th><th>敷金</th>',
  )
  const [item] = await collectTowerRent(async () => html, today, 'minato')
  assert.deepEqual(
    [item.managementYen, item.depositYen, item.keyMoneyYen, item.history[0].yen],
    [20000, 401250, null, 200000],
  )
  const [sale] = await collectSale(
    async () => page('minato', 'sale', [row('minato', 'sale', '1億円')]),
    today,
    'minato',
  )
  assert.equal(sale.managementYen, undefined)
})
