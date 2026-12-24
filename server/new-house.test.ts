import assert from 'node:assert/strict'
import test from 'node:test'
import { newHousePage, newHouseUrl } from './new-house.ts'

test('new detached home URLs and unrelated responses', () => {
  assert.equal(newHouseUrl('shinagawa'), 'https://suumo.jp/ikkodate/tokyo/sc_shinagawa/')
  assert.equal(newHouseUrl('minato', 2), 'https://suumo.jp/ikkodate/tokyo/sc_minato/?page=2')
  assert.throws(() => newHousePage('<title>Access denied</title>', 'minato'))
  assert.throws(() => newHousePage('<title>港区の新築一戸建て</title>', 'minato'))
  assert.throws(() => newHousePage('<title>品川区の新築一戸建て</title>', 'minato'))
})

const title = '<title>【SUUMO】東京都港区の新築一戸建て・分譲住宅</title>'
const pager =
  '<ol class="pagination-parts"><li class="pagination-current">1</li><li><a href="/ikkodate/tokyo/sc_minato/?page=2">2</a></li></ol>'
function ad(id: string, price: string, name = 'サンプル第２期') {
  const fields = [
    ['物件名', name],
    ['販売価格', price],
    ['所在地', '東京都港区芝２'],
    ['沿線・駅', '三田線「芝公園」徒歩6分'],
    ['土地面積', '50.2㎡'],
    ['間取り', '2LDK+S（納戸）'],
    ['建物面積', '87.5m<sup>2</sup>～98.73m²'],
    ['引渡可能時期', '2027年4月'],
  ]
  return (
    '<div class="property_unit"><h2 class="property_unit-title"><a href="/ikkodate/tokyo/sc_minato/nc_' +
    id +
    '/?ref=1">駅徒歩6分</a></h2>' +
    fields.map(([k, v]) => '<dl><dt>' + k + '</dt><dd>' + v + '</dd></dl>').join('') +
    '</div>'
  )
}

test('new houses keep building and lot areas distinct, with a stable ID and original text', () => {
  const text = '1億2,980万円～1億4,980万円'
  const result = newHousePage(title + pager + ad('312', text), 'minato')
  assert.equal(result.total, 2)
  assert.deepEqual(result.rows, [
    {
      id: 'suumo-house-312',
      building: 'サンプル',
      phase: '第２期',
      priceText: text,
      url: 'https://suumo.jp/ikkodate/tokyo/sc_minato/nc_312/',
      address: '東京都港区芝２',
      low: 129800000,
      high: 149800000,
      areaText: '建物 87.5m2～98.73m² / 土地 50.2㎡',
      layout: '2LDK+S（納戸）',
      delivery: '2027年4月',
      access: '三田線「芝公園」徒歩6分',
    },
  ])
  assert.throws(() => newHousePage(title + pager + ad('312', text), 'minato', 2), /page number/)
  assert.throws(
    () => newHousePage(title + pager.replace('page=2', 'page=4') + ad('312', text), 'minato'),
    /pagination/,
  )
})

test('retains qualifying price labels, does not invent values for undecided or malformed amounts', () => {
  const quotes = ['未定', '1億円', '8900万円・9900万円台（予定）', '9,88万円', '9,700.5万円']
  const { rows } = newHousePage(title + quotes.map((q, i) => ad(String(i), q, '')).join(''), 'minato')
  assert.deepEqual(
    rows.map((r) => r.priceText),
    quotes,
  )
  assert.deepEqual(
    rows.map((r) => [r.low, r.high]),
    [
      [null, null],
      [100000000, 100000000],
      [89000000, 99000000],
      [null, null],
      [97005000, 97005000],
    ],
  )
  assert.equal(rows[0].building, rows[0].address)
})

test('distinguishes actual empty and land-only pages from an unrecognized response', () => {
  const land = ad('80', '未定').replace('/ikkodate/', '/tochi/')
  const mixed = land + ad('81', '7480万円 建物価格は含みません') + ad('82', '7880万円', '建築条件付き土地')
  assert.deepEqual(newHousePage(title + mixed, 'minato'), { rows: [], total: 1, skipped: 3 })
  assert.deepEqual(newHousePage(title + '<div class="pagination_set-hit">0<span>件</span></div>', 'minato'), {
    rows: [],
    total: 1,
    skipped: 0,
  })
  const { rows, skipped } = newHousePage(title + mixed + ad('83', '1億980万円'), 'minato')
  assert.equal(skipped, 3)
  assert.equal(rows[0].id, 'suumo-house-83')
  assert.throws(() => newHousePage(title + ad('92', '1億980万円').replace('建物面積', '別項目'), 'minato'))
  assert.throws(() => newHousePage(title + ad('80', '未定').replace('sc_minato', 'sc_shinagawa'), 'minato'))
})

test('handles later pages, fences off nearby suggestions and checks the advertised page count', () => {
  const last =
    '<span class="pagination-current">2</span><div class="pagination_set-hit">29件</div>' +
    '<select name="pc"><option value="20" selected>20件</option></select>'
  const page =
    title + last + '<section id="js-bukkenList">' + ad('18', '9900万円') + '</section>' + ad('19', '1億円')
  const result = newHousePage(page, 'minato', 2)
  assert.deepEqual(
    result.rows.map((r) => r.id),
    ['suumo-house-18'],
  )
  assert.equal(result.total, 2)
  assert.throws(() => newHousePage(page.replace('29件', '49件'), 'minato', 2), /pagination/)
  const noHits = title + '<span class="pagination_set-hit">０件</span>' + ad('27', '8880万円')
  assert.deepEqual(newHousePage(noHits, 'minato').rows, [])
})
