import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { defaultSettings } from '../src/collection-settings.ts'
import { run } from './collect.ts'
import { PublicReader, tokyoDay } from './fetch-public.ts'
import { Store } from './store.ts'
import { suumoUrl } from './suumo.ts'

const image = 'https://img01.suumo.com/front/gazo/fr/bukken/123/456/987_co.jpg'
const disabled = { ...defaultSettings, suumo: false, towers: false, rehouse: false }

function fixture(t: TestContext, reply: (url: URL) => Response) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-settings-run-'))
  const store = new Store(root, root)
  const requests: string[] = []
  const waits: number[] = []
  let time = Date.now()
  t.mock.method(Date, 'now', () => time)
  t.mock.method(timers, 'setTimeout', async (ms: number) => {
    waits.push(ms)
    time += ms
  })
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url.href)
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\nCrawl-delay: 9')
    return reply(url)
  })
  t.mock.method(console, 'log', () => {})
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  return { root, store, requests, waits }
}

function seedListings(store: Store) {
  const day = tokyoDay()
  for (const ward of ['shinagawa', 'minato'] as const) {
    for (const kind of ['sale', 'rent'] as const) {
      const number = (kind === 'sale' ? '11' : '22') + (ward === 'shinagawa' ? '1' : '2')
      store.capture({ source: 'SUUMO', day, ward, kind, page: 1, total: 1 }, [
        {
          id: 'suumo-' + (kind === 'sale' ? 'nc-' : 'jnc-') + number,
          building: 'テスト' + number,
          address: ward === 'minato' ? '東京都港区芝' : '東京都品川区大崎',
          floor: null,
          floors: null,
          area: 65,
          layout: '2LDK',
          built: null,
          direction: null,
          station: '',
          walk: null,
          kind,
          source: 'SUUMO',
          url: suumoUrl(ward, kind),
          history: [{ date: day, yen: 123000 }],
          images: [{ kind: 'plan', url: image.replace('987', number) }],
        },
      ])
    }
  }
  return day
}

test('status keeps the running quotas until release and then uses the saved settings', (t) => {
  const { store } = fixture(t, () => new Response(''))
  seedListings(store)
  const first = store.settings()
  assert.equal(store.claim('daily', first), true)
  const next = store.saveSettings({ ...first, imageLimit: 12, detailLimit: 0 })
  const during = store.status()
  assert.deepEqual(during.runningSettings, first)
  assert.deepEqual(during.settings, next)
  assert.equal(during.media.daily.limit, first.imageLimit)
  assert.equal(during.detail?.limit, first.detailLimit)
  store.release('daily')
  const after = store.status()
  assert.equal(after.runningSettings, undefined)
  assert.equal(after.media.daily.limit, 12)
  assert.equal(after.detail?.limit, 0)
  assert.equal(store.claim('daily', next), true)
  store.release('daily')
})

test('scheduled collection rejects early, outdated, and duplicate triggers without fetching', async (t) => {
  const { root, store, requests } = fixture(t, () => new Response(null, { status: 404 }))
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T07:59:59+09:00') })
  store.saveSettings({
    ...disabled,
    suumo: true,
    suumoSale: false,
    suumoCondo: false,
    suumoHouse: false,
    imageLimit: 1,
  })
  const day = tokyoDay()
  await run(root, root, false, day)
  t.mock.timers.tick(1000)
  await run(root, root, false, '2026-12-31')
  seedListings(store)
  await run(root, root, false, day)
  assert.deepEqual(requests, [])
  assert.equal(store.running(), false)
  assert.equal(store.tried(day), 0)
})

test('all sources off skips the entire run, including robots and media', async (t) => {
  const { root, store, requests } = fixture(t, () => new Response(''))
  store.saveSettings(disabled)
  await run(root, root)
  assert.equal(store.running(), false)
  const reader = new PublicReader(store)
  await assert.rejects(reader.read(image, true), /unsupported/)
  await assert.rejects(reader.read(suumoUrl('minato', 'sale')), /unsupported/)
  assert.deepEqual(requests, [])
})

test('a disabled category keeps its queued images while the selected category obeys its new daily budget', async (t) => {
  const { root, store, requests } = fixture(t, () => new Response(null, { status: 404 }))
  const day = seedListings(store)
  store.saveSettings({
    ...disabled,
    suumo: true,
    suumoSale: false,
    suumoCondo: false,
    suumoHouse: false,
    imageLimit: 1,
  })
  await run(root, root)
  assert.deepEqual(requests, ['https://img01.suumo.com/robots.txt', image.replace('987', '221')])
  assert.equal(store.tried(day), 1)
  assert.equal(store.imageWork(day, 10).length, 1)
  store.saveSettings({ ...store.settings(), suumoSale: true, suumoRent: false })
  assert.equal(store.imageWork(day, 10).length, 2)
})

test('each host observes its configured delay and any longer robots delay', async (t) => {
  const { store, waits } = fixture(t, (url) =>
    url.hostname === 'img01.suumo.com'
      ? new Response('image')
      : new Response('<title>List</title>', { headers: { 'content-type': 'text/html' } }),
  )
  const reader = new PublicReader(store, {
    ...defaultSettings,
    pageSeconds: 11,
    imageSeconds: 12,
    towersSeconds: 13,
    rehouseSeconds: 8,
  })
  await reader.read(suumoUrl('minato', 'sale'))
  await reader.read(image, true)
  await reader.read('https://towers.select/tokyo/minato-ku/sale/')
  await reader.read('https://www.rehouse.co.jp/rent/area/prefecture/13/city/13109/')
  assert.deepEqual(waits, [11000, 12000, 13000, 9000])
})

test('a run keeps one settings snapshot and checks details only after both enabled sale lists finish', async (t) => {
  const { store, root, requests } = fixture(t, (url) => {
    if (url.pathname.includes('/nc_')) return new Response(null, { status: 404 })
    // Simulate another device disabling this source as page one arrives.
    if (requests.length === 2) store.saveSettings({ ...store.settings(), suumo: false })
    const ward = url.pathname.includes('minato') ? '港区' : '品川区'
    const page = url.searchParams.get('page') || '1'
    const id = (ward === '港区' ? '123' : '456') + page
    return new Response(
      `<title>${ward} 中古マンション</title><div class="pagination-current">${page}</div>
      <div class="pagination-parts"><a href="${url.pathname}?page=2">2</a></div>
      <div class="property_unit"><div class="property_unit-title"><a href="${url.pathname}nc_${id}/">部屋${id}</a></div>
      <dl><dt>所在地</dt><dd>東京都${ward}芝</dd></dl>
      <dl><dt>販売価格</dt><dd>1234万円</dd></dl>
      <dl><dt>専有面積</dt><dd>62㎡</dd></dl></div>`,
      { headers: { 'content-type': 'text/html' } },
    )
  })
  store.saveSettings({
    ...disabled,
    suumo: true,
    suumoRent: false,
    suumoHouse: false,
    suumoCondo: false,
    listLimit: 1,
    detailLimit: 1,
    imageLimit: 0,
  })
  const robots = 'https://suumo.jp/robots.txt'
  await run(root, root)
  assert.deepEqual(requests, [robots, suumoUrl('shinagawa', 'sale'), suumoUrl('minato', 'sale')])
  assert.equal(store.status().errors.length, 0)
  await run(root, root)
  assert.equal(requests.length, 3)
  store.saveSettings({ ...store.settings(), suumo: true, listLimit: 2 })
  await run(root, root)
  assert.deepEqual(requests.slice(3, 6), [
    robots,
    suumoUrl('shinagawa', 'sale', 2),
    suumoUrl('minato', 'sale', 2),
  ])
  assert.equal(requests.length, 7)
  assert.match(requests[6], /\/nc_\d+\/$/)
  assert.equal(store.status().errors.length, 0)
})

test('a sale missing just one floor precedes reserved rentals and ordinary sales within the shared cap', async (t) => {
  const { root, store, requests } = fixture(t, () => new Response(null, { status: 404 }))
  const day = tokyoDay()
  for (const [ward, kind, start, buildings] of [
    ['shinagawa', 'sale', 1, ['大崎コート', '大崎ガーデン']],
    ['minato', 'sale', 3, ['芝レジデンス', '芝レジデンス']],
    ['minato', 'rent', 5, ['芝ハイツ', '芝ハイツ']],
    ['shinagawa', 'rent', 7, ['大崎テラス']],
  ] as const) {
    const minato = ward === 'minato'
    const sale = kind === 'sale'
    const url = sale ? suumoUrl(ward, kind) + 'nc_' : 'https://suumo.jp/chintai/jnc_'
    store.capture(
      { source: 'SUUMO', day, ward, kind, page: 1, total: 1 },
      buildings.map((building, index) => ({
        source: 'SUUMO',
        id: (sale ? 'suumo-nc-' : 'suumo-jnc-') + (start + index),
        url: url + (start + index) + '/',
        kind,
        building,
        address: minato ? '東京都港区芝2' : '東京都品川区大崎1',
        area: 62.47,
        layout: '2LDK',
        built: '2001-09',
        balconyArea: sale ? 4.23 : undefined,
        floor: sale ? null : 4,
        floors: 16,
        direction: null,
        station: minato ? '三田' : '大崎',
        walk: 6,
        history: [{ date: day, yen: sale ? 92_000_000 : 180_000 }],
      })),
    )
  }
  // One of today's four requests already found the floor of the first sale ad.
  const known = store.detailWork(day).find((a) => a.id === 'suumo-nc-3')
  assert.ok(known)
  store.startRequest(day, Date.now(), 'detail', 1)
  store.saveSaleDetail(
    known,
    day,
    `<link rel="canonical" href="${known.url}"><table>
      <tr><th>物件名</th><td>芝レジデンス</td><th>住所</th><td>東京都港区芝2</td></tr>
      <tr><th>専有面積</th><td>62.47m²</td><th>間取り</th><td>2LDK</td></tr>
      <tr><th>所在階</th><td>8階</td></tr></table>`,
  )
  store.saveSettings({
    ...disabled,
    suumo: true,
    suumoCondo: false,
    suumoHouse: false,
    detailLimit: 4,
    rentDetailLimit: 1,
    imageLimit: 0,
  })
  await run(root, root)
  assert.deepEqual(store.status().detailUsage, {
    day,
    saleTried: 3,
    rentTried: 1,
    tried: 4,
    limit: 4,
    rentLimit: 1,
  })
  assert.equal(requests.length, 4)
  assert.equal(requests[0], 'https://suumo.jp/robots.txt')
  assert.equal(requests[1], suumoUrl('minato', 'sale') + 'nc_4/')
  assert.match(requests[2], /\/chintai\/jnc_[56]\/$/)
  assert.match(requests[3], /\/sc_shinagawa\/nc_[12]\/$/)
})
