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
