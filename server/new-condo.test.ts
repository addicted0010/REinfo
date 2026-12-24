import assert from 'node:assert/strict'
import test from 'node:test'
import { newCondoPage, newCondoUrl } from './new-condo.ts'

test('new development URLs and unexpected pages', () => {
  assert.equal(newCondoUrl('shinagawa'), 'https://suumo.jp/ms/shinchiku/tokyo/sc_shinagawa/')
  assert.equal(newCondoUrl('minato', 2), 'https://suumo.jp/ms/shinchiku/tokyo/sc_minato/?page=2')
  assert.throws(() => newCondoPage('<title>Access denied</title>', 'minato'))
  assert.throws(() => newCondoPage('<title>港区の新築マンション</title>', 'minato'))
})

const phase = (price: string, label = '') => `
  <li class="cassette_price-list_item">
    <div class="cassette_price-value"><span class="cassette_price-accent">${price}</span>
      &nbsp;${label ? '（' + label + '）' : ''}</div>
    <p class="cassette_price-description">1LDK～2LDK / 33m<sup>2</sup>～58m<sup>2</sup></p>
  </li>`
const field = (name: string, value: string) => `
  <div class="cassette_basic-item">
    <p class="cassette_basic-title">${name}</p>
    <p class="cassette_basic-value">${value}</p>
  </div>`
const card = (offers: string) => `
  <div class="cassette property_unit">
    <h2><a class="cassette_header-title" href="/ms/shinchiku/tokyo/sc_minato/nc_12345/?ad=4">テスト三田</a></h2>
    ${field('所在地', '港区三田１')}
    ${field('交通', '山手線/田町 徒歩9分')}
    ${field('引渡時期', '2028年4月予定')}
    <div class="cassette_price"><ul class="cassette_price-list">${offers}</ul></div>
    <p>間取りタイプ別価格 9900万円</p>
  </div>`
const page = (body: string) => `
  <title>【SUUMO】東京都港区の新築マンション・分譲マンション購入情報</title>
  <div class="sortbox_pagination"><span class="sortbox_pagination--current">1</span>
    <a href="/ms/shinchiku/tokyo/sc_minato/?page=2">2</a></div>
  <ul class="cassette_list"><li>${body}</li></ul>`

test('separate stable histories for phases, preserving price bands, unknowns and original notes', () => {
  const price = '1億6000万円台～2億円台※1000万円単位／予定'
  const first = phase(price, '第2期（一般定期借地権）')
  const second = phase('価格未定', '先着順')
  const { rows, total, skipped } = newCondoPage(page(card(first + second)), 'minato')
  assert.equal(total, 2)
  assert.equal(skipped, 0)
  assert.equal(rows.length, 2)
  assert.match(rows[0].id, /^suumo-new-12345-[a-f0-9]+$/)
  assert.deepEqual(rows[0], {
    id: rows[0].id,
    building: 'テスト三田',
    address: '東京都港区三田1',
    url: 'https://suumo.jp/ms/shinchiku/tokyo/sc_minato/nc_12345/',
    phase: '第2期（一般定期借地権）',
    priceText: price,
    low: 160000000,
    high: 200000000,
    layout: '1LDK～2LDK',
    areaText: '33m2～58m2',
    delivery: '2028年4月予定',
    access: '山手線/田町 徒歩9分',
  })
  assert.notEqual(rows[0].id, rows[1].id)
  assert.equal(rows[1].priceText, '価格未定')
  assert.equal(rows[1].low, null)
  assert.equal(rows[1].high, null)
  const changed = newCondoPage(
    page(card(phase('9980万円・1億300万円', '先着順') + first.replace('第2期', '第２期'))),
    'minato',
  )
  assert.deepEqual(
    changed.rows.map((r) => r.id),
    [rows[1].id, rows[0].id],
  )
  assert.equal(changed.rows[0].low, 99800000)
  assert.equal(changed.rows[0].high, 103000000)
})

test('single prices, ranges, and unknown labels keep the same unphased ad ID', () => {
  const quote = (text: string) => {
    const row = newCondoPage(page(card(phase(text))), 'minato').rows[0]
    assert.equal(row.id, 'suumo-new-12345')
    assert.equal(row.phase, '')
    return [row.low, row.high]
  }
  assert.deepEqual(quote('９，８００万円'), [98000000, 98000000])
  assert.deepEqual(quote('1億800万円～4億1020万円'), [108000000, 410200000])
  assert.deepEqual(quote('1億円～未定'), [null, null])
  assert.deepEqual(quote('2億円～1億円'), [null, null])
})

test('ignore unrelated links, reject duplicate phases and unexpected pagination', () => {
  const ad = card(phase('1億円'))
  for (const wrong of [
    ad.replace('sc_minato', 'sc_shinagawa'),
    ad.replace('/ms/shinchiku', '/tochi'),
    ad.replace('港区三田', '品川区大崎'),
  ]) {
    const result = newCondoPage(page(ad + wrong), 'minato')
    assert.equal(result.rows.length, 1)
    assert.equal(result.skipped, 1)
  }
  assert.throws(() => newCondoPage(page(ad + ad), 'minato'))
  assert.throws(() => newCondoPage(page(ad), 'shinagawa'))
  assert.throws(() => newCondoPage(page(ad), 'minato', 2))
  assert.throws(() => newCondoPage(page(ad).replace('page=2', 'page=3'), 'minato'))
})

test('parse later pages without counting recommended ads outside the results', () => {
  const ad = card(phase('1億円'))
  const html = page(ad).replace('current">1', 'current">2').replace('page=2', 'page=1') + ad
  const result = newCondoPage(html, 'minato', 2)
  assert.equal(result.total, 2)
  assert.equal(result.rows.length, 1)
})
