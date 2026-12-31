import assert from 'node:assert/strict'
import test from 'node:test'
import { mapSearch } from '../src/map-search.ts'
import {
  batchOptions,
  batchWindow,
  dailyBatch,
  pendingToday,
  positiveCount,
  recordChecks,
  reviewKey,
  tokyoDay,
} from '../scripts/map-batch.ts'

const address = '〒141-0032 東京都品川区大崎２丁目９番１号'

test('daily selection scales up in place and counts resolved slots against the cap', () => {
  const queue = Array.from({ length: 350 }, (_, i) => ({ district: '品川区大崎二丁目', name: 'コート' + i }))
  const keys = queue.map(reviewKey)
  const leads = new Set(keys.slice(200))
  const day = '2026-12-27'
  const first = dailyBatch(queue, leads, {}, day, 10)
  assert.deepEqual(Object.keys(first).sort(), [...keys.slice(0, 5), ...keys.slice(200, 205)].sort())
  assert.deepEqual(dailyBatch(queue.slice(5), leads, first, day, 10), first)
  const expanded = dailyBatch(queue.slice(5), leads, first, day, 300)
  assert.equal(Object.keys(expanded).length, 300)
  assert.ok(Object.keys(first).every((k) => expanded[k] === day))
  assert.deepEqual(dailyBatch(queue.slice(5), leads, expanded, day, 300), expanded)
  assert.equal(Object.keys(dailyBatch(queue, leads, expanded, day, 400)).length, 350)
  assert.equal(reviewKey({ ...queue[0], name: 'コート ０' }), keys[0])
  assert.notEqual(reviewKey({ ...queue[0], district: '品川区大崎三丁目' }), keys[0])
})

test('uncapped runs include the entire backlog and slicing an export never consumes names', () => {
  const day = '2026-12-27'
  const queue = Array.from({ length: 3912 }, (_, i) => ({ district: '港区港南一丁目', name: 'コート' + i }))
  const keys = queue.map(reviewKey)
  const leads = new Set(keys.slice(-30))
  const opts = batchOptions(['--all-pending', '--next', '100'], day)
  assert.ok(opts.daily)
  assert.equal(opts.limit, Infinity)
  assert.equal(opts.next, 100)
  const first = dailyBatch(queue, leads, { [keys[0]]: '2026-12-26' }, day, 20)
  const assigned = dailyBatch(queue, leads, first, day, opts.limit)
  assert.equal(Object.keys(assigned).length, queue.length)
  assert.ok(Object.values(assigned).every((d) => d === day))
  const checked = recordChecks(assigned, {}, day, keys.slice(0, 100))
  const reduced = dailyBatch(queue, leads, assigned, day, 5, checked)
  assert.deepEqual(reduced, assigned)
  const rest = pendingToday(queue, reduced, checked, day)
  assert.deepEqual(rest, queue.slice(100))
  assert.deepEqual(batchWindow(queue, reduced, checked, day, 5, opts.next).batch, [])
  const resumed = dailyBatch(queue, leads, reduced, day, opts.limit, checked)
  assert.deepEqual(pendingToday(queue, resumed, checked, day), rest)
  assert.deepEqual(batchWindow(queue, resumed, checked, day, opts.limit, opts.next).batch, queue.slice(100, 200))
  const completed = recordChecks(assigned, checked, day, rest.map(reviewKey))
  const tomorrow = '2026-12-28'
  const extra = { district: '港区港南一丁目', name: '新コート' }
  const more = [...queue, extra]
  const fresh = dailyBatch(more, leads, assigned, tomorrow, undefined, completed)
  assert.deepEqual(pendingToday(more, fresh, completed, tomorrow), [extra])
})

test('an oversized assignment remains visible while daily exports stop at 1800 and resume after midnight', () => {
  const day = '2026-12-31'
  const queue = Array.from({ length: 3912 }, (_, i) => ({ district: '港区港南一丁目', name: 'コート' + i }))
  const leads = new Set<string>()
  const opts = batchOptions(['--daily', '--next', '80'], day)
  const limited = dailyBatch(queue, leads, {}, day)
  assert.equal(Object.keys(limited).length, 1800)
  assert.deepEqual(batchWindow(queue, limited, {}, day, opts.limit, opts.next).batch, queue.slice(0, 80))

  const assigned = dailyBatch(queue, leads, limited, day, batchOptions(['--all-pending'], day).limit)
  const checked = recordChecks(assigned, {}, day, queue.slice(0, 1790).map(reviewKey))
  const current = batchWindow(queue, assigned, checked, day, opts.limit, opts.next)
  assert.equal(current.today.length, 2122)
  assert.equal(current.checkedToday, 1790)
  assert.deepEqual(current.eligible, queue.slice(1790, 1800))
  assert.deepEqual(current.batch, current.eligible)
  const finished = recordChecks(assigned, checked, day, current.batch.map(reviewKey))
  const paused = batchWindow(queue, assigned, finished, day)
  assert.equal(paused.today.length, 2112)
  assert.deepEqual(paused.batch, [])
  assert.deepEqual(batchWindow(queue, assigned, finished, day, 1805, 80).batch, queue.slice(1800, 1805))
  assert.deepEqual(batchWindow(queue, assigned, finished, day, Infinity, 80).batch, queue.slice(1800, 1880))

  let history = assigned
  let searched = finished
  for (const [date, size] of [['2027-01-01', 1800], ['2027-01-02', 312], ['2027-01-03', 0]] as const) {
    history = dailyBatch(queue, leads, history, date, undefined, searched)
    const { batch } = batchWindow(queue, history, searched, date)
    assert.equal(batch.length, size)
    searched = recordChecks(history, searched, date, batch.map(reviewKey))
  }
  assert.equal(Object.keys(searched).length, 3912)
})

test('a late check consumes a current-day slot and same-day checks never take two slots', () => {
  const yesterday = '2028-02-29'
  const day = '2028-03-01'
  const queue = ['北館', '南館', '東館', '西館'].map((name) => ({ district: '品川区大崎二丁目', name }))
  const [a, b, c] = queue.map(reviewKey)
  const assigned = { [a]: yesterday, [b]: day }
  const checked = recordChecks(assigned, { [b]: day }, day, [a], yesterday)
  const remaining = queue.slice(2)
  const today = dailyBatch(remaining, new Set(), assigned, day, 3, checked)
  assert.deepEqual(today, { ...assigned, [c]: day })
  assert.deepEqual(batchWindow(remaining, today, checked, day, 3, 80).batch, [queue[2]])
  assert.deepEqual(batchWindow(remaining, today, checked, day, 2, 80).batch, [])
})

test('finish a previous Tokyo assignment before assigning the remaining names for today', () => {
  const yesterday = tokyoDay(new Date('2026-12-31T14:59:59.999Z'))
  const today = tokyoDay(new Date('2026-12-31T15:00:00.000Z'))
  assert.equal(yesterday, '2026-12-31')
  assert.equal(today, '2027-01-01')
  const queue = ['北館', '南館', '東館'].map((name) => ({ district: '品川区大崎二丁目', name }))
  const [a, b, c] = queue.map(reviewKey)
  const assigned = dailyBatch(queue, new Set(), {}, yesterday, 2)
  const opts = batchOptions(['--checked', 'keys.json', '--assigned-day', yesterday, '--next', '100'], today)
  assert.equal(opts.checkedFile, 'keys.json')
  assert.equal(opts.assignedDay, yesterday)
  assert.throws(() => recordChecks(assigned, {}, today, [a, c], opts.assignedDay))
  assert.throws(() => recordChecks(assigned, {}, today, [a, null], opts.assignedDay))
  assert.throws(() => recordChecks(assigned, {}, today, [b]))
  const checked = recordChecks(assigned, { [a]: yesterday }, today, [a, b, b], opts.assignedDay)
  assert.deepEqual(checked, { [a]: yesterday, [b]: today })
  const current = dailyBatch(queue, new Set(), assigned, today, opts.limit, checked)
  assert.deepEqual(pendingToday(queue, current, checked, today), [queue[2]])
  assert.throws(() => recordChecks(current, checked, today, [a, c], yesterday))
  assert.deepEqual(checked, { [a]: yesterday, [b]: today })
})

test('batch flags preserve manual exports and reject conflicting or invalid dates and counts', () => {
  const today = '2028-03-01'
  assert.equal(batchOptions([], today).daily, false)
  assert.equal(batchOptions(['--checked', 'keys.json'], today).daily, false)
  assert.equal(batchOptions(['--daily'], today).limit, 1800)
  assert.equal(batchOptions(['--next', '50'], today).daily, true)
  assert.equal(batchOptions(['--next', '80'], today).limit, 1800)
  assert.equal(batchOptions(['--checked', 'keys.json', '--next', '80'], today).limit, 1800)
  assert.equal(batchOptions(['--next', '50', '--limit', '500'], today).limit, 500)
  assert.equal(batchOptions(['--all-pending'], today).daily, true)
  assert.throws(() => batchOptions(['--all-pending', '--limit', '5'], today))
  assert.throws(() => batchOptions(['--next', '0'], today))
  assert.throws(() => batchOptions(['--limit', '-5'], today))
  assert.throws(() => batchOptions(['--assigned-day', today], today))
  const recovery = (day: string) => batchOptions(['--checked', 'keys.json', '--assigned-day', day], today)
  assert.equal(recovery('2028-02-29').assignedDay, '2028-02-29')
  for (const d of ['2027-02-29', '2028-02-30', '2028-03-02', '2028-2-28', 'invalid', ''])
    assert.throws(() => recovery(d), d)
})

test('only explicit checks advance the first pass and unsearched slots carry over', () => {
  const queue = ['北館', '南館', '東館'].map((name) => ({ district: '品川区大崎二丁目', name }))
  const [a, b, c] = queue.map(reviewKey)
  const day = '2026-12-27'
  const first = dailyBatch(queue, new Set(), {}, day, 2)
  assert.throws(() => recordChecks(first, {}, day, [a, c]))
  assert.throws(() => recordChecks(first, {}, day, a))
  const checked = recordChecks(first, {}, day, [a, a])
  assert.deepEqual(checked, { [a]: day })
  const tomorrow = '2026-12-28'
  assert.throws(() => recordChecks(first, checked, tomorrow, [b]))
  const second = dailyBatch(queue, new Set(), first, tomorrow, 3, checked)
  assert.deepEqual(second, { [a]: day, [b]: tomorrow, [c]: tomorrow })
  assert.equal(positiveCount('500'), 500)
  for (const invalid of ['0', '-1', '1.5', 'NaN', '9007199254740992'])
    assert.throws(() => positiveCount(invalid))
})

test('external searches contain only the building name and canonical district', () => {
  const listing = {
    address,
    building: '  大崎ウエストシティタワーズ　Ｅ棟 ',
    room: '1201',
    id: 'private-id',
    url: 'https://example.org/listing',
    history: [{ date: '2026-12-26', yen: 245000 }],
    lat: 35.62,
    lng: 139.72,
  }
  const result = mapSearch(listing)!
  assert.equal(result.district, '品川区大崎二丁目')
  assert.equal(result.name, '大崎ウエストシティタワーズ E棟')
  assert.equal(result.query, '大崎ウエストシティタワーズ E棟 東京都品川区大崎二丁目')
  const google = new URL(result.google)
  const yahoo = new URL(result.yahoo)
  const web = new URL(result.web)
  assert.equal(web.origin + web.pathname, 'https://www.google.com/search')
  assert.deepEqual([...web.searchParams], [['q', result.query + ' 物件概要 所在地']])
  assert.equal(google.origin + google.pathname, 'https://www.google.com/maps/search/')
  assert.equal(yahoo.origin + yahoo.pathname, 'https://map.yahoo.co.jp/search')
  assert.deepEqual(
    [...google.searchParams],
    [
      ['api', '1'],
      ['query', result.query],
    ],
  )
  assert.deepEqual([...yahoo.searchParams], [['q', result.query]])
  assert.deepEqual(result, mapSearch({ address: '品川区大崎2', building: listing.building }))
})

test('keep named wings and encode punctuation without adding URL parameters', () => {
  const result = mapSearch({ building: 'A&B + Court 2号棟', address: '港区麻布永坂町16番4号' })!
  assert.equal(result.query, 'A&B + Court 2号棟 東京都港区麻布永坂町')
  assert.equal(new URL(result.google).searchParams.get('query'), result.query)
  assert.deepEqual([...new URL(result.yahoo).searchParams], [['q', result.query]])
})

test('no search without a known district and a usable name', () => {
  for (const place of ['', '東京都', '港区', '品川区大崎10-9-1', '東京都新宿区高田馬場2'])
    assert.equal(mapSearch({ address: place, building: '架空ハイツ' }), undefined)
  for (const building of [
    '',
    '-',
    '非公開',
    '建物名不明',
    'マンション',
    '2号棟',
    '大崎駅 徒歩5分',
    '品川区大崎2丁目住宅',
  ])
    assert.equal(mapSearch({ address, building }), undefined, building)
})

test('suppress titles that embed room numbers, prices, advertising or contact details', () => {
  for (const building of [
    '架空タワー ３０１号室',
    '架空タワーＢ１２０３',
    '架空タワー #12',
    '架空タワー （12）',
    '架空タワー 12B',
    '架空タワー 8階',
    '架空タワー 5-7-1',
    '架空タワー 12万円',
    '架空タワー ２ＬＤＫ',
    '架空タワー【新価格】',
    '架空タワー 南向き',
    '架空タワー　売主限定',
    '架空タワー リノベ済...',
    '架空タワー 03-1234-5678',
    '架空タワー a@example.org',
    '架空タワー https://example.org',
    '架空タワー\n秘密',
    '架空タワー 35.62 139.72',
    '架空タワー 当日のご内見可能です',
    '架空タワー(事務所利用相談可)',
    '架空ハイツ(不完全',
  ])
    assert.equal(mapSearch({ address, building }), undefined, building)
})
