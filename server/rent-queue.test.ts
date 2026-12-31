import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { Store } from './store.ts'
import { run } from './collect.ts'
import { tokyoDay } from './fetch-public.ts'
import type { Capture } from './suumo.ts'
import { DatabaseSync } from 'node:sqlite'

// Agents sometimes publish only the first part of the address.
function address(n: number) {
  if (n === 3) return '東京都港区芝2'
  if (n === 5) return '東京都港区芝2-1-3'
  return '東京都港区芝2-1'
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-proof-'))
  const store = new Store(root, root)
  const db = new DatabaseSync(join(root, 'db', 'reinfo.sqlite'))
  const day = tokyoDay()
  const ad = (n: number): Capture => ({
    id: 'suumo-jnc-' + n,
    url: 'https://suumo.jp/chintai/jnc_' + n + '/',
    source: 'SUUMO',
    kind: 'rent',
    building: '芝テスト',
    address: address(n),
    layout: '1LDK',
    area: n < 3 ? 37.22 : 38.42,
    floor: n < 3 ? 4 : n === 6 ? 2 : 5,
    floors: 12,
    direction: null,
    built: null,
    station: '三田',
    walk: 6,
    ageYears: 12,
    ageAsOf: day,
    managementYen: 10000,
    depositYen: 180000,
    keyMoneyYen: 180000,
    history: [{ date: day, yen: 180000 }],
    images: [
      { kind: 'photo', url: n + '_go.jpg' },
      { kind: 'photo', url: n + '_ro.jpg' },
    ],
  })
  const group = [3, 4, 5].map((n) => ad(n).id!)
  store.capture(
    { day, ward: 'minato', kind: 'rent', source: 'SUUMO', page: 1, total: 1 },
    [1, 2, 3, 4, 5].map(ad),
  )
  store.capture({ day, ward: 'shinagawa', kind: 'rent', source: 'SUUMO', page: 1, total: 1 }, [
    { ...ad(6), address: '東京都品川区大崎1' },
  ])
  t.after(() => {
    db.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  // Keep a genuine pending pair alongside the automatically merged triple.
  store.decide({ a: ad(1).id, b: ad(2).id, state: 'confirmed', action: 'undo' })
  const matches = () => store.matches(new URLSearchParams('scope=suumo&priority=1'))
  return { root, store, db, day, group, matches, ad }
}

function page(url: string, room: string, area = 38.42, direction = '南') {
  const n = Number(/jnc_(\d+)/.exec(url)![1])
  const location = address(n)
  return `<html><title>芝テスト</title><link rel="canonical" href="${url}"><h1 class="section_h1-header-title">芝テスト</h1>
 <table class="property_view_table"><tr><th>所在地</th><td>${location}</td><th>階</th><td>${n < 3 ? 4 : 5}階</td></tr>
 <tr><th>間取り</th><td>１ＬＤＫ</td><th>専有面積</th><td>${area}m2</td><th>向き</th><td>${direction}</td></tr></table>
 <table class="table_gaiyou"><tr><th>号室</th><td>${room}</td><th>築年月</th><td>2014年3月</td>
 <th>SUUMO物件コード</th><td>405678</td></tr></table>
 <ul id="js-view_gallery-list"><li><img class="property_view_object-img" alt="間取り図" src="https://img01.suumo.com/front/gazo/fr/bukken/678/405678/405678_co.jpg"></li></ul></html>`
}
test('targeted checks prioritize whole groups, fill media holes, rematch on each write and share the daily cap', async (t) => {
  const { root, store, day, group, matches } = fixture(t)
  assert.deepEqual(matches().suumo, { units: 1, ads: 3, multi: 1 })
  assert.deepEqual(matches().evidence, {
    groups: 1,
    multi: 0,
    rent: 1,
    rentalAds: 2,
    reviewedRent: 0,
    missingPlan: 1,
    missingPhoto: 1,
    missingDirection: 1,
    planConflict: 0,
    mirrorPlan: 0,
    ambiguous: 0,
    queued: 1,
    pendingImages: 4,
  })
  const settings = store.saveSettings({ ...store.settings(), detailLimit: 4, rentDetailLimit: 3 })
  for (const id of group) store.watch(id, true)
  assert.deepEqual(
    store.rentWork(day).map((x) => x.id),
    group,
  )
  const urls: string[] = []
  t.mock.method(console, 'log', () => {})
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (u: URL) => {
    urls.push(u.href)
    return u.pathname === '/robots.txt'
      ? new Response('User-agent: *\nAllow: /')
      : new Response(page(u.href, '501'), { headers: { 'content-type': 'text/html' } })
  })
  await run(root, root, true)
  assert.equal(urls.length, 4)
  assert.ok(urls.slice(1).every((url) => /chintai\/jnc_[345]/.test(url)))
  assert.equal(store.rentWork(day).length, 0)
  assert.equal(store.status().detailUsage.tried, 3)
  assert.equal(store.status().detailUsage.rentTried, 3)
  assert.equal(matches().suumo.multi, 1)
  assert.equal(matches().total, 1)
  for (const id of group) {
    const l = store.get(id)
    assert.equal(l.direction, '南')
    assert.equal(l.built, '2014-03')
    assert.equal(l.room, '501')
    assert.equal(l.history[0].yen, 180000)
  }
  assert.equal(store.imageWork(day, 30).filter((j) => j.kind === 'plan').length, 3)
  store.saveSettings({ ...settings, rentDetailLimit: 40 })
  assert.equal(store.rentWork(day).length, 1)
  store.startRequest(day, Date.now(), 'detail', 1)
  assert.equal(store.rentWork(day).length, 0)
  await run(root, root, true)
  assert.equal(urls.length, 4)
})

test('rental details cover priority reviews, ordinary candidates, then automatic groups', (t) => {
  const { db, store, day, group, ad } = fixture(t)
  const more = [7, 8].map((n) => ({ ...ad(n), area: 40 + n }))
  store.capture({ day, ward: 'minato', kind: 'rent', source: 'SUUMO', page: 2, total: 2 }, more)
  // Isolate scheduling from the visual matching algorithm.
  db.prepare(
    `INSERT INTO match_pairs VALUES(?,?,'芝テスト','pending',0,'["plan","priceConflict"]',?,'')`,
  ).run(more[0].id!, more[1].id!, day)
  assert.deepEqual(
    store.rentWork(day).map((r) => r.id),
    [ad(1).id, ad(2).id, ...more.map((r) => r.id), ...group],
  )
})

test('an exact pair receives details after a pending pair and splits on different room numbers', (t) => {
  const { store, day, matches, ad } = fixture(t)
  const existing = store.rentWork(day).map((item) => item.id)
  const pair = [7, 8].map((n) => ({ ...ad(n), area: 39.42 }))
  store.capture({ day, ward: 'minato', kind: 'rent', source: 'SUUMO', page: 2, total: 2 }, pair)
  assert.equal(matches().suumo.units, 2)
  assert.equal(matches().evidence?.rentalAds, 2)
  const work = store.rentWork(day)
  assert.deepEqual(
    work.map((item) => item.id),
    [...existing, ...pair.map((item) => item.id)],
  )
  const [a, b] = work.slice(existing.length)
  store.saveRentDetail(a, day, page(a.url, '501', 39.42))
  assert.equal(store.get(a.id).unitId, store.get(b.id).unitId)
  store.saveRentDetail(b, day, page(b.url, '502', 39.42))
  assert.notEqual(store.get(a.id).unitId, store.get(b.id).unitId)
  assert.deepEqual(
    store.rentWork(day).map((item) => item.id),
    existing,
  )
})

test('source settings, checked dates, identity conflicts and incomplete rental lists gate enrichment', async (t) => {
  const { store, root, group, day, db, matches, ad } = fixture(t)
  const first = store.rentWork(day).find((item) => item.id === ad(1).id)!
  const original = store.get(first.id)
  assert.throws(() => store.saveRentDetail(first, day, page(first.url, '401', 34.2)), /does not match/)
  assert.deepEqual(store.get(first.id), original)
  store.saveRentDetail(first, day, page(first.url, '401', 37.22))
  assert.equal(matches().evidence?.reviewedRent, 1)
  assert.equal(store.imageWork(day, 1)[0].kind, 'plan')
  store.missRentDetail(group[1], day, 'failed')
  assert.equal(store.rentWork(day).length, 3)
  assert.equal(store.rentWork('2025-01-01').length, 0)
  assert.equal(store.rentWork(day, { ...store.settings(), suumoRent: false }).length, 0)
  assert.equal(store.rentWork(day, { ...store.settings(), rentDetailLimit: 0 }).length, 0)
  assert.equal(store.rentWork(day, { ...store.settings(), detailLimit: 0 }).length, 0)
  assert.equal(store.rentWork(day, { ...store.settings(), suumoSale: false }).length, 3)
  db.exec("UPDATE captures SET total=2 WHERE ward='minato'")
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(''))
  await run(root, root, true)
  assert.equal(network.mock.callCount(), 0)
})

test('a timeout stops the batch and counts against the shared limit after resuming', async (t) => {
  const { store, root, db } = fixture(t)
  store.saveSettings({ ...store.settings(), detailLimit: 2, rentDetailLimit: 2 })
  t.mock.method(console, 'log', () => {})
  t.mock.method(timers, 'setTimeout', async () => {})
  let pages = 0
  t.mock.method(globalThis, 'fetch', async (u: URL) => {
    if (u.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /')
    if (++pages === 1) throw Object.assign(Error(), { code: 'UND_ERR_CONNECT_TIMEOUT' })
    return new Response(page(u.href, '401', 37.22), { headers: { 'content-type': 'text/html' } })
  })
  const original = process.exitCode
  try {
    await run(root, root, true)
    assert.equal(process.exitCode, 1)
    assert.equal(pages, 1)
    assert.equal(store.status().detailUsage.rentTried, 1)
    assert.equal(store.status().errors.length, 1)
  } finally {
    process.exitCode = original
  }
  await run(root, root, true)
  assert.equal(pages, 2)
  assert.equal(store.status().detailUsage.tried, 2)
  assert.equal(store.status().errors.length, 0)
  assert.equal(db.prepare("SELECT count(*) n FROM suumo_requests WHERE outcome='network'").get()?.n, 1)
})

test('upgrading settings adds the rental sublimit without touching source switches or revisions', (t) => {
  const { db, store, root } = fixture(t)
  const settings = store.saveSettings({
    ...store.settings(),
    rehouse: false,
    towers: false,
    detailLimit: 200,
  })
  db.exec("UPDATE collection_settings SET settings=json_remove(settings,'$.rentDetailLimit')")
  const reopened = new Store(root, root)
  try {
    assert.deepEqual(reopened.settings(), settings)
  } finally {
    reopened.close()
  }
})
