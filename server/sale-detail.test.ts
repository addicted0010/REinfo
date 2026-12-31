import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { backfillSourcePoints } from './backfill-source-points.ts'
import { archive } from './fetch-public.ts'
import { dailyDetailLimit } from './detail-queue.ts'
import { saleDetail } from './sale-detail.ts'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const listing = {
  id: 'suumo-nc-12345678',
  source: 'SUUMO',
  kind: 'sale',
  url: 'https://suumo.jp/ms/chuko/tokyo/sc_minato/nc_12345678/',
  building: '芝テスト A棟',
  address: '東京都港区芝2',
  area: 62.47,
  layout: '2LDK',
  built: '2001-09',
} as const
const field = (key: string, text: string) => `<th>${key}<a>ヒント</a></th><td>${text}</td>`
const detail = (specs: string, photos = '') => `
  <link rel="canonical" href="${listing.url}">
  <h1>芝テスト Ａ棟</h1><p>南向きの窓、１階に店舗</p>
  <table><tr>${field('物件名', '芝テスト　Ａ棟')}${field('間取り', '２ＬＤＫ')}</tr>
  <tr>${field('専有面積', '６２．４７m<sup>2</sup>（壁芯）')}${field('住所', '<p>東京都港区芝２</p> [ 周辺環境 ]')}</tr>
  <tr>${field('完成時期（築年月）', '2001年9月')}${field('販売戸数', '1戸')}</tr>
  <tr>${specs}</tr></table>${photos}`

test('sale details use labelled fields and distinguish number of floors above ground from basement levels', () => {
  const html = detail(
    field('所在階／構造・階建', '１７階／ＲＣ２９階地下２階建') +
      field('所在階', '17階') +
      field('向き', '北西'),
  )
  assert.deepEqual(saleDetail(html, listing), { floor: 17, floors: 29, direction: '北西', images: [] })
  assert.deepEqual(
    saleDetail(
      detail(
        field('所在階', '地下１階') +
          field('構造・階建て', 'SRC地下2階付地上11階建て') +
          field('向き', '東南向き'),
      ),
      listing,
    ),
    { floor: -1, floors: 11, direction: '南東', images: [] },
  )
  assert.deepEqual(
    saleDetail(
      detail(field('所在階', '1階～2階') + field('向き', '南・東') + field('構造・階建', '地下3階建')),
      listing,
    ),
    { floor: null, floors: null, direction: null, images: [] },
  )
})

test('sale details reject a different listing, inconsistent descriptions and multi-unit offers', () => {
  const html = detail(field('所在階/構造・階建', '4階/RC9階建'))
  for (const changes of [
    { id: 'suumo-nc-222' },
    { kind: 'rent' as const },
    { source: 'Other' },
    { url: listing.url + 'other/' },
    { layout: '3LDK' },
    { area: 62.48 },
    { built: '2009-07' },
    { building: '芝テスト B棟' },
    { address: '東京都品川区芝2' },
  ])
    assert.throws(() => saleDetail(html, { ...listing, ...changes }))
  for (const changed of [
    html.replace('canonical', 'other'),
    html.replace('12345678', '99999999'),
    html.replace('1戸', '2戸'),
    html.replace('4階/', '12階/'),
    html.replace('港区', '品川区'),
    html.replace('６２．４７', '62.47～63'),
    html.replace('</tr>', field('所在階', '5階') + '</tr>'),
    html.replace('</tr>', field('間取り', '1LDK') + '</tr>'),
  ])
    assert.throws(() => saleDetail(changed, listing))
})

const src = (n: string) =>
  'https://img01.suumo.com/jj/resizeImage?src=' +
  encodeURIComponent('gazo/bukken/030/N010000/img/678/12345678/12345678_' + n + '.jpg') +
  '&w=220&h=165'
const image = (type: string, url: string) => `<img alt="${type}" rel="${url}">`

test('sale gallery keeps the original listing artwork, ranks rooms before repeated shots and skips unrelated images', () => {
  const gallery = [
    image('現地外観写真', src('0001')),
    image('リビング', src('0002')),
    image('リビング', src('0003')),
    image('キッチン', src('0004')),
    image('間取り図', src('0005')),
    image('間取り図', src('0005').replace('w=220', 'w=96')),
    image('周辺環境', src('0006')),
    image('担当者', src('0007')),
    image('間取り図', src('0008').replace('12345678_', '00001111_')),
    image('洋室', src('0009').replace('12345678', '00001111')),
    image('浴室', src('0010').replace('img01.suumo.com', 'example.test')),
    image('玄関', src('0011') + '&src=other.jpg'),
    image('玄関', src('0012').replace('678%2F12345678', '111%2F12345678')),
  ].join('')
  assert.deepEqual(saleDetail(detail('', gallery), listing).images, [
    { kind: 'plan', url: src('0005') },
    { kind: 'photo', url: src('0002') },
    { kind: 'photo', url: src('0004') },
    { kind: 'photo', url: src('0001') },
    { kind: 'photo', url: src('0003') },
  ])
})

const day = '2025-01-11'
const next = '2025-01-12'
const batch = { day, source: 'SUUMO', kind: 'sale', ward: 'minato', page: 1, total: 1 }
const card: Capture = {
  ...listing,
  floor: null,
  floors: null,
  direction: null,
  station: '三田',
  walk: 6,
  balconyArea: 4.23,
  history: [{ date: day, yen: 92000000 }],
  images: ['0001', '0002', '0003'].map((n) => ({
    kind: 'photo',
    url: src(n).replace('w=220&h=165', 'w=92&h=69'),
  })),
}
const specs = field('所在階/構造・階建', '8階/RC16階地下2階建') + field('向き', '南西')

function fixture(t: TestContext, root = mkdtempSync(join(tmpdir(), 'reinfo-sale-detail-'))) {
  const store = new Store(root, root)
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  return store
}

const nearby = { lat: 35.6518, lng: 139.7512 }
const marker = `{lat:'35.6518', lng:'139.7512', icon:'', click:''}`
const vicinity = `
  <main id="mainContents"><section class="section_h2"><h2>周辺環境・地図</h2>
  <div id="googleMapCanvas"></div></section></main>
  <script>var googleMapsSettings = {
    initIdo: '35.6518', initKeido: '139.7512', markers: new Array(${marker})
  };</script>`

test('only the matching property vicinity map can supply a single nearby point', () => {
  const parse = (map: string) => saleDetail(detail(specs, map), listing).sourcePoint
  assert.deepEqual(parse(vicinity), nearby)
  assert.deepEqual(parse(vicinity.replace("icon:''", "icon:'/jj/jjcommon/img/map/icon_map_011.png'")), nearby)
  for (const ambiguous of [
    vicinity.replace('周辺環境・地図', '店舗案内'),
    vicinity.replace('mainContents', 'shop'),
    vicinity.replace(marker, ''),
    vicinity.replace(marker, marker + ',' + marker),
    vicinity.replace('35.6518', '35.6519'),
    vicinity.replaceAll('139.7512', '139.7012'),
    vicinity.replace("icon:''", "icon:'shop.png'"),
    vicinity + vicinity,
  ])
    assert.equal(parse(ambiguous), undefined)
})

test('only verified details add a source point, never an import or a replacement for manual coordinates', (t) => {
  for (const custom of [{}, { lat: 35.6514, lng: 139.7516 }]) {
    const store = fixture(t)
    store.capture(batch, [{ ...card, ...custom }])
    store.import([{ ...card, sourcePoint: { lat: 80, lng: 50 } }])
    const before = store.get(listing.id)
    assert.equal(before.sourcePoint, undefined)
    store.saveSaleDetail(store.detailWork(day)[0], day, detail(specs, vicinity))
    const after = store.get(listing.id)
    assert.deepEqual(after.sourcePoint, before.lat == null ? nearby : undefined)
    assert.deepEqual([after.lat, after.lng, after.address], [before.lat, before.lng, before.address])
    assert.deepEqual(store.list(undefined, true)[0].sourcePoint, after.sourcePoint)
  }
})

test('offline point replay defaults to read-only, verifies the cached page and changes only missing points', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-point-replay-'))
  const store = fixture(t, root)
  store.capture(batch, [card])
  store.saveSaleDetail(store.detailWork(day)[0], day, detail(specs))
  const before = store.get(listing.id)
  const jobs = store.imageWork(day, 60)
  const scope = { ...batch, ward: 'all', kind: listing.id }
  archive(root, scope, detail(specs, vicinity).replace('12345678', '98765432'))
  assert.equal(backfillSourcePoints(root, true).updated, 0)
  archive(root, scope, detail(specs, vicinity))
  assert.deepEqual(backfillSourcePoints(root), {
    dryRun: true,
    candidates: 1,
    missing: 0,
    available: 1,
    updated: 0,
  })
  assert.deepEqual(store.get(listing.id), before)
  assert.equal(backfillSourcePoints(root, true).updated, 1)
  assert.deepEqual(store.get(listing.id), { ...before, sourcePoint: nearby })
  assert.deepEqual(store.imageWork(day, 60), jobs)
  assert.equal(backfillSourcePoints(root, true).updated, 0)
  const db = new DatabaseSync(join(root, 'db/reinfo.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM match_dirty').get()!.n, 0)
  } finally {
    db.close()
  }
})

test('only current SUUMO sales enter detail work, watched first and missing pages skipped for the day', (t) => {
  const store = fixture(t)
  const other = {
    ...card,
    id: 'suumo-nc-87654321',
    url: listing.url.replace('12345678', '87654321'),
    images: [],
  }
  store.capture(batch, [other, card])
  store.capture({ ...batch, kind: 'rent' }, [
    { ...card, id: 'suumo-jnc-123', kind: 'rent', url: 'https://suumo.jp/chintai/jnc_123/', images: [] },
  ])
  store.capture({ ...batch, source: 'Other' }, [
    { ...card, id: 'other', source: 'Other', url: 'https://example.test/sale', images: [] },
  ])
  store.watch(listing.id, true)
  const targets = store.detailWork(day)
  assert.deepEqual(
    targets.map((r) => r.id),
    [listing.id, other.id],
  )
  const before = store.get(other.id)
  assert.throws(() => store.saveSaleDetail(targets[1], day, detail(specs, image('間取り図', src('0002')))))
  assert.deepEqual(store.get(other.id), before)
  assert.ok(store.imageWork(day, 60).every((job) => job.listing_id !== other.id))
  store.missSaleDetail(targets[1].id, day, 'missing')
  assert.deepEqual(
    store.detailWork(day).map((r) => r.id),
    [listing.id],
  )
  assert.deepEqual(store.detailWork(next), [])
})

test('verified detail upgrades pending thumbnails and reclassifies a plan without rewriting the quote or page ID', (t) => {
  const store = fixture(t)
  store.capture(batch, [card])
  const before = store.get(listing.id)
  const [target] = store.detailWork(day)
  const thumbnails = store.imageWork(day, 60)
  assert.equal(thumbnails.length, 3)
  const gallery = ['現地外観写真', '間取り図', 'リビング', '浴室', 'キッチン', '洋室', '玄関', '収納']
    .map((label, i) => image(label, src('000' + (i + 1))))
    .join('')
  store.saveSaleDetail(target, day, detail(specs, gallery))
  const after = store.get(listing.id)
  assert.deepEqual(
    [after.floor, after.floors, after.direction, after.balconyArea],
    [8, 16, '南西', card.balconyArea],
  )
  assert.deepEqual(after.history, before.history)
  assert.equal(after.pageId, before.pageId)
  assert.deepEqual(store.detailWork(day), [])
  const jobs = store.imageWork(day, 60).sort((a, b) => a.slot - b.slot)
  assert.deepEqual(
    jobs.map((j) => j.slot),
    [0, 1, 2, 3, 4, 5],
  )
  assert.deepEqual(
    jobs.map((j) => j.kind),
    ['plan', 'photo', 'photo', 'photo', 'photo', 'photo'],
  )
  const files = jobs.map((j) => new URL(j.url).searchParams.get('src')!)
  assert.equal(new Set(files).size, 6)
  assert.ok(files[0].endsWith('_0002.jpg'))
  assert.ok(files.some((file) => file.endsWith('_0001.jpg')))
  assert.ok(jobs.every((job) => Number(new URL(job.url).searchParams.get('w')) > 220))
  // A list image can finish after detail work has replaced its slot.
  store.failImage(thumbnails[0], day, true)
  assert.deepEqual(
    store.imageWork(day, 60).sort((a, b) => a.slot - b.slot),
    jobs,
  )
})

test('a new daily price cannot repopulate unused verified gallery slots with raw thumbnails', (t) => {
  const store = fixture(t)
  store.capture(batch, [card])
  const [target] = store.detailWork(day)
  const gallery = image('間取り図', src('0002')) + image('リビング', src('0003'))
  store.saveSaleDetail(target, day, detail(specs, gallery))
  const jobs = store.imageWork(day, 60)
  assert.equal(jobs.length, 2)
  assert.equal(store.status().media.daily.delta, 2)
  assert.equal(store.status().media.daily.retired, 1)
  const quote = { date: next, yen: 91000000 }
  store.capture({ ...batch, day: next }, [{ ...card, history: [quote] }])
  assert.deepEqual(store.detailWork(next), [])
  assert.deepEqual(store.imageWork(next, 60), jobs)
  const after = store.get(listing.id)
  assert.deepEqual(after.history, [...card.history, quote])
  assert.deepEqual([after.floor, after.floors, after.direction], [8, 16, '南西'])
})

function resale(n: number, date: string, ward = 'minato'): Capture {
  return {
    ...card,
    id: 'suumo-nc-' + n,
    url: 'https://suumo.jp/ms/chuko/tokyo/sc_' + ward + '/nc_' + n + '/',
    address: (ward === 'minato' ? '東京都港区芝' : '東京都品川区大崎') + n,
    building: 'テスト' + n,
    history: [{ date, yen: 92000000 }],
    images: [],
  }
}

test('the daily detail budget survives resumed work and counts unsuccessful attempts', (t) => {
  const store = fixture(t)
  assert.equal(dailyDetailLimit, 540)
  const rows = Array.from({ length: dailyDetailLimit + 2 }, (_, i) => resale(19000000 + i, day))
  store.capture(batch, rows)
  const targets = store.detailWork(day)
  assert.equal(targets.length, dailyDetailLimit)
  store.missSaleDetail(targets[0].id, day, 'failed')
  assert.equal(store.detailWork(day).length, dailyDetailLimit - 1)
  for (const row of targets.slice(1)) store.missSaleDetail(row.id, day, 'missing')
  assert.deepEqual(store.detailWork(day), [])
  store.capture(
    { ...batch, day: next },
    rows.map((r) => ({ ...r, history: [{ date: next, yen: 92000000 }] })),
  )
  assert.equal(store.detailWork(next).length, 2)
})

test('detail progress uses both complete wards and separates first checks, missing fields and unavailable ads', (t) => {
  const store = fixture(t)
  const other = { ...batch, ward: 'shinagawa' }
  store.capture(batch, [card])
  assert.equal(store.status().detail, undefined)
  store.capture(other, [resale(87654321, day, other.ward)])
  assert.deepEqual(store.status().detail, {
    day,
    limit: dailyDetailLimit,
    tried: 0,
    total: 2,
    unseen: 2,
    complete: 0,
    unresolved: 0,
    shinagawa: 1,
    minato: 1,
    sampleDays: 0,
    avgNew: null,
    estimateDays: null,
  })
  store.saveSaleDetail(store.detailWork(day).find((row) => row.id === card.id)!, day, detail(specs))
  store.missSaleDetail('suumo-nc-87654321', day, 'missing')
  assert.deepEqual(store.status().detail, {
    day,
    limit: dailyDetailLimit,
    tried: 2,
    total: 2,
    unseen: 0,
    complete: 1,
    unresolved: 1,
    shinagawa: 0,
    minato: 0,
    sampleDays: 0,
    avgNew: null,
    estimateDays: 0,
  })
  store.capture({ ...batch, day: next }, [
    { ...card, history: [{ date: next, yen: 91000000 }] },
    resale(87654322, next),
  ])
  store.capture({ ...other, day: next, total: 2 }, [resale(87654321, next, other.ward)])
  assert.equal(store.status().detail?.day, day)
  store.capture({ ...other, day: next, page: 2, total: 2 }, [resale(87654323, next, other.ward)])
  assert.deepEqual(store.status().detail, {
    day: next,
    limit: dailyDetailLimit,
    tried: 0,
    total: 4,
    unseen: 2,
    complete: 1,
    unresolved: 1,
    shinagawa: 1,
    minato: 1,
    sampleDays: 1,
    avgNew: 2,
    estimateDays: 1,
  })
  const gap = '2025-01-14'
  store.capture({ ...batch, day: gap }, [resale(87654324, gap)])
  store.capture({ ...other, day: gap }, [resale(87654325, gap, other.ward)])
  assert.equal(store.status().detail?.sampleDays, 1)
  assert.equal(store.status().detail?.avgNew, 2)
})

test('the first-pass estimate accounts for intake and stops forecasting when intake consumes the budget', (t) => {
  const store = fixture(t)
  const rows = Array.from({ length: dailyDetailLimit }, (_, i) => resale(21000000 + i, next))
  const other = { ...batch, ward: 'shinagawa' }
  store.capture(batch, [card])
  store.capture(other, [resale(87654321, day, other.ward)])
  store.capture({ ...batch, day: next, total: 2 }, rows.slice(0, 200))
  store.capture({ ...batch, day: next, page: 2, total: 2 }, rows.slice(200))
  store.capture({ ...other, day: next }, [resale(87654321, next, other.ward)])
  assert.equal(store.status().detail?.avgNew, dailyDetailLimit)
  assert.equal(store.status().detail?.estimateDays, null)
  const date = '2025-01-13'
  store.capture(
    { ...batch, day: date },
    rows.map((r) => ({ ...r, history: [{ date, yen: 92000000 }] })),
  )
  store.capture({ ...other, day: date }, [resale(87654321, date, other.ward)])
  const stats = store.status().detail!
  assert.equal(stats.avgNew, dailyDetailLimit / 2)
  assert.equal(stats.unseen, dailyDetailLimit + 1)
  assert.equal(stats.estimateDays, 3)
})
