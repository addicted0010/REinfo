import assert from 'node:assert/strict'
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { app } from './index.ts'
import type { Store } from './store.ts'

type Listing = ReturnType<Store['get']>
const url = 'https://example.test/room/1'
const home = {
  id: 'a-sale',
  building: '大崎・テスト',
  kind: 'sale',
  floor: 2,
  floors: 10,
  source: 'Test',
  url,
  history: [{ date: '2021-04', end: '2021-05', yen: 60000000 }],
}

async function start(t: TestContext, catalog?: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'reinfo-api-'))
  const db = join(dir, 'db')
  const options = { dataDir: dir, catalogDir: dir, dist: dir, referenceDir: dir }
  if (catalog) writeFileSync(join(dir, 'homes.json'), JSON.stringify(catalog))
  let server = app(options)
  let origin = ''
  async function open() {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert(address && typeof address !== 'string')
    origin = 'http://127.0.0.1:' + address.port
  }
  async function close() {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  t.after(async () => {
    await close()
    rmSync(dir, { recursive: true, force: true })
  })
  await open()

  const request = (path: string, options?: RequestInit) => fetch(origin + path, options)
  async function call<T = Listing>(path: string, method = 'GET', data?: unknown, expect = 200): Promise<T> {
    const res = await request(path, {
      method,
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const response = await res.json()
    assert.equal(res.status, expect, JSON.stringify(response))
    return response as T
  }
  return {
    dir,
    db,
    request,
    call,
    get origin() {
      return origin
    },
    list: () => call<Listing[]>('/api/listings'),
    async restart() {
      await close()
      server = app(options)
      await open()
    },
  }
}

test('catalog is additive across restarts, does not erase watches or infer sales from missing records', async (t) => {
  const { dir, list, restart, call } = await start(t, [home])
  assert.equal((await list())[0].watch, false)
  assert.equal((await call('/api/listings/a-sale', 'PATCH', { watch: true })).watch, true)
  const later = { date: '2022-01-01', yen: 57000000 }
  writeFileSync(join(dir, 'homes.json'), JSON.stringify([{ ...home, history: [later] }]))
  await restart()
  rmSync(join(dir, 'homes.json'))
  await restart()
  const after = await list()
  assert.equal(after.length, 1)
  assert.equal(after[0].watch, true)
  assert.deepEqual(after[0].history, [...home.history, later])
})

test('optional local map references load independently and only from known indexes', async (t) => {
  const { dir, call } = await start(t)
  const path = '/api/map-references'
  const registry = { 品川区大崎一丁目: { 架空ハイツ: ['2-3', 2] } }
  const towers = { 港区三田一丁目: { 架空タワー: [35.65, 139.74] } }
  writeFileSync(join(dir, 'other.json'), '{"unrelated":true}')
  assert.deepEqual(await call(path), { registry: {}, towers: {}, vicinity: {}, pins: {} })
  writeFileSync(join(dir, 'registryGeo.json'), JSON.stringify(registry))
  assert.deepEqual(await call(path), { registry, towers: {}, vicinity: {}, pins: {} })
  writeFileSync(join(dir, 'towerGeo.json'), JSON.stringify(towers))
  assert.deepEqual(await call(path), { registry, towers, vicinity: {}, pins: {} })
  const vicinity = { '品川区大崎一丁目/架空ハイツ': { number: '2-3', kind: 'candidate' } }
  writeFileSync(join(dir, 'nearbyGeo.json'), JSON.stringify(vicinity))
  assert.deepEqual(await call(path), { registry, towers, vicinity, pins: {} })
  const pins = { '品川区大崎一丁目/架空ハイツ': { provider: 'OSM', number: '2-3' } }
  writeFileSync(join(dir, 'propertyPins.json'), JSON.stringify(pins))
  assert.deepEqual(await call(path + '?file=other.json'), { registry, towers, vicinity, pins })
})

test('map history returns all quotes by listing and date while the summary stays compact', async (t) => {
  const { request, call } = await start(t)
  const path = '/api/map-history'
  assert.deepEqual(await call(path), {})
  const first = { date: '2020-02-29', yen: 62000000 }
  const last = { date: '2022-01-01', end: '2022-01-05', yen: 57000000 }
  const rent = { ...home, id: 'b-rent', kind: 'rent', history: [{ date: '2022-03', yen: 240000 }] }
  await call('/api/import', 'POST', [{ ...home, history: [last, ...home.history, first] }, rent])
  const response = await request(path, { headers: { 'Accept-Encoding': 'gzip' } })
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.deepEqual(await response.json(), {
    [home.id]: [first, ...home.history, last],
    [rent.id]: rent.history,
  })
  assert.deepEqual((await call<Listing[]>('/api/summary'))[0].history, [first, last])
})

test('manual observations support backfill and retries while conflicting dates remain untouched', async (t) => {
  const { call, list } = await start(t)
  const created = await call('/api/listings', 'POST', { ...home, lat: 35.61, lng: 139.72, url: '' }, 201)
  assert.notEqual(created.id, home.id)
  assert.equal(created.watch, true)
  assert.equal(created.lng, 139.72)
  const path = '/api/listings/' + created.id + '/history'
  const quote = { date: '2020-02-29', yen: 60000000 }
  await call(path, 'POST', quote)
  const repeated = await call(path, 'POST', quote)
  assert.deepEqual(repeated.history, [quote, ...home.history])
  assert.deepEqual(await call(path, 'POST', { ...quote, yen: 1000 }, 409), {
    error: 'history_conflict',
    field: 'date',
  })
  assert.deepEqual((await list())[0], repeated)
})

test('JSON imports handle rent and sale at a shared URL separately, merge by URL or ID, and roll back bad batches', async (t) => {
  const { call, list } = await start(t, [home])
  const rent = { ...home, id: undefined, kind: 'rent', history: [{ date: '2020-03', yen: 100000 }] }
  const updated = { ...home, id: undefined, history: [{ date: '2021-04', end: '2021-09', yen: 60000000 }] }
  assert.deepEqual(await call('/api/import', 'POST', [rent, updated, home]), {
    added: 1,
    updated: 1,
    skipped: 1,
  })
  assert.deepEqual(await call('/api/import', 'POST', [rent, updated]), { added: 0, updated: 0, skipped: 2 })
  const before = await list()
  assert.equal(before.length, 2)
  assert.deepEqual(before[0].history, updated.history)
  const extra = { ...home, history: [{ date: '2022-10', yen: 60000000 }] }
  const conflict = { ...home, history: [{ date: '2021-04', yen: 42 }] }
  assert.deepEqual(await call('/api/import', 'POST', [extra, conflict], 409), {
    error: 'history_conflict',
    field: 'date',
    row: 2,
  })
  await call('/api/import', 'POST', [{ ...home, kind: 'rent' }], 409)
  await call('/api/import', 'POST', [{ ...rent, url: '' }], 400)
  assert.deepEqual(await list(), before)
})

test('invalid values, schemes and incomplete coordinates do not create listings', async (t) => {
  const { call, list } = await start(t)
  for (const invalid of [
    { url: 'javascript:alert(1)' },
    { mediaUrl: 'file:///tmp/private' },
    { lat: 35 },
    { lat: 35, lng: 181 },
    { walk: '3' },
    { floor: 11 },
    { area: 0 },
    { built: '1999-16' },
    { building: '  ' },
    { history: [] },
    { history: [{ date: '2021-04-31', yen: 10 }] },
    { history: [{ date: '2020-02', yen: 0 }] },
    { history: [{ date: '2020-02', end: '2020-01', yen: 10 }] },
    { history: [{ date: '2020-02', yen: 1.5 }] },
  ])
    await call('/api/listings', 'POST', { ...home, ...invalid }, 400)
  await call('/api/listings/missing', 'PATCH', { watch: true }, 404)
  assert.deepEqual(await list(), [])
})

test('width and whitespace variants refer to one room, a different tower does not', async (t) => {
  const { call, list } = await start(t, [{ ...home, building: '大崎 Ｅ棟' }])
  const equivalent = { ...home, building: '大崎E棟', id: undefined }
  assert.deepEqual(await call('/api/import', 'POST', [equivalent]), { added: 0, updated: 0, skipped: 1 })
  await call('/api/import', 'POST', [{ ...home, building: '大崎W棟' }], 409)
  assert.equal((await list()).length, 1)
})

test('photo and plan uploads are scoped to each listing and deduplicated by kind', async (t) => {
  const { call, list, request, origin, restart } = await start(t, [home])
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const upload = (kind: string, bytes = png, mime = 'image/png') =>
    request('/api/listings/a-sale/media?kind=' + kind, {
      method: 'POST',
      headers: { origin, 'Content-Type': mime },
      body: bytes,
    })
  assert.equal((await upload('photo', Buffer.from('<svg></svg>'))).status, 400)
  assert.equal((await upload('photo', png, 'image/jpeg')).status, 400)
  assert.equal((await upload('other')).status, 400)
  for (const kind of ['photo', 'photo', 'plan']) assert.equal((await upload(kind)).status, 200)
  await restart()
  const images = (await list())[0].media
  assert.deepEqual(
    images.map((image) => image.kind),
    ['photo', 'plan'],
  )
  const served = await request(images[0].url)
  assert.equal(served.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png)
  await call(images[0].url.replace('a-sale', 'b-sale'), 'GET', undefined, 404)
  assert.deepEqual((await call(images[0].url, 'DELETE')).media, [images[1]])
  assert.equal((await request(images[0].url)).status, 404)
})

test('only same-origin changes are accepted, static assets stay in dist, lost storage stops writes', async (t) => {
  const { request, call, dir, db } = await start(t)
  for (const headers of [{}, { origin: 'https://example.test' }] as HeadersInit[]) {
    assert.equal((await request('/api/listings', { method: 'POST', headers })).status, 403)
  }
  writeFileSync(join(dir, 'index.html'), '<p>RE Info</p>')
  assert.equal(await (await request('/map')).text(), '<p>RE Info</p>')
  symlinkSync(import.meta.filename, join(dir, 'secret.ts'))
  assert.equal((await request('/secret.ts')).status, 404)
  renameSync(db, db + '-offline')
  try {
    await call('/api/listings', 'POST', home, 503)
  } finally {
    renameSync(db + '-offline', db)
  }
})

test('different known room numbers on a shared page stay separate', async (t) => {
  const { call, list } = await start(t)
  const a = await call('/api/listings', 'POST', { ...home, room: '201' }, 201)
  const b = await call('/api/listings', 'POST', { ...home, room: '202' }, 201)
  assert.notEqual(a.id, b.id)
  assert.equal(b.room, '202')
  await call('/api/import', 'POST', [{ ...home, id: a.id, room: '202' }], 409)
  assert.equal((await list()).length, 2)
})

test('review a cross-portal pair through the API, preserve original ads and reject stale or cross-site edits', async (t) => {
  const { call, request, restart } = await start(t)
  const row = { ...home, address: '東京都品川区大崎2丁目', area: 56.7, layout: '2LDK' }
  const second = {
    ...row,
    source: 'Second',
    url: 'https://example.test/ad/2',
    id: 'b-sale',
    history: [{ date: '2021-04', yen: 58200000 }],
  }
  await call('/api/import', 'POST', [row, second])
  const url = '/api/matches?state=pending&listing=a-sale&q=' + encodeURIComponent('大崎')
  type Result = { counts: { pending: number }; total: number; items: { a: Listing; b: Listing }[] }
  const page = await call<Result>(url)
  assert.equal(page.total, 1)
  const { a, b } = page.items[0]
  assert.deepEqual([a.id, b.id], ['a-sale', 'b-sale'])
  const action = { a: a.id, b: b.id, state: 'pending', action: 'confirm' }
  const denied = await request('/api/matches', {
    method: 'POST',
    headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  })
  assert.equal(denied.status, 403)
  await call('/api/matches', 'POST', action)
  await call('/api/matches', 'POST', action, 409)
  assert.equal((await call<Result>(url)).total, 0)
  await restart()
  const rows = await call<Listing[]>('/api/summary')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].unitId, rows[1].unitId)
  assert.deepEqual(
    rows.map((x) => x.history[0].yen),
    [60000000, 58200000],
  )
  await call('/api/matches', 'POST', { ...action, state: 'confirmed', action: 'undo' })
  assert.equal((await call<Result>(url)).total, 1)
})
