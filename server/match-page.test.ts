import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { app } from './index.ts'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const day = '2025-06-01'
const ids = ['suumo-nc-101', 'suumo-nc-102', 'suumo-nc-103', 'suumo-nc-104']
const memberIds = (members?: unknown[]) => members?.map((m) => (m as { id: string }).id).sort()
const confirm = (members: string[]) => ({ action: 'confirm', state: 'pending', members })

function sale(id: string, extra: Partial<Capture> = {}): Capture {
  return {
    id,
    source: 'SUUMO',
    url: 'https://example.test/' + id,
    building: id === ids[3] ? '大崎・コート' : '大崎コート',
    address: '東京都品川区大崎１丁目２番３号',
    station: '大崎',
    walk: id === ids[3] ? 3 : 8,
    area: 73.21,
    balconyArea: 9.32,
    built: '2013-07',
    floor: null,
    floors: null,
    direction: null,
    layout: '2LDK',
    kind: 'sale',
    history: [{ date: day, yen: 98_000_000 }],
    ...extra,
  }
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-match-page-'))
  let store = new Store(root, root)
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    root,
    get store() {
      return store
    },
    restart() {
      store.close()
      store = new Store(root, root)
      store.rebuildMatches()
    },
    capture(rows: Capture[], page = 1) {
      const batch = { source: rows[0].source, ward: 'shinagawa', kind: 'sale', day, page, total: 2 }
      assert.equal(store.capture(batch, rows)?.seen, rows.length)
    },
    matches(params = 'scope=suumo') {
      return store.matches(new URLSearchParams(params))
    },
  }
}

test('SUUMO folds a complete pending group before pagination and keeps all evidence when one ad matches', (t) => {
  const f = fixture(t)
  const other = { building: '大崎グラン', floor: 8 }
  f.capture([
    ...ids.map((id) => sale(id)),
    sale('e', { building: '大崎ガーデン' }),
    sale('f', { building: '大崎ガーデン' }),
    sale('g', other),
  ])
  f.capture([sale('h', { ...other, source: 'TOWERS.SELECT' })])
  f.store.watch(ids[3], true)
  assert.equal(f.matches('').total, 8)
  assert.equal(f.matches('scope=all').total, 8)
  assert.equal(f.matches('scope=same').total, 7)
  assert.equal(f.matches('scope=cross').total, 1)
  assert.throws(() => f.matches('scope=unknown'), { status: 400 })
  const first = f.matches('scope=suumo&limit=1')
  assert.equal(first.total, 2)
  assert.equal(first.items.length, 1)
  assert.deepEqual(first.counts, { pending: 2, confirmed: 0, excluded: 0 })
  assert.deepEqual(first.suumo, { units: 0, ads: 0, multi: 0 })
  assert.deepEqual(memberIds(first.items[0].members), ids)
  assert.equal(first.items[0].links?.length, 6)
  assert.ok(first.items[0].links?.every((l) => l.evidenceDay === day && l.reasons.includes('salePrice')))
  assert.equal(f.matches('scope=suumo&limit=1&offset=1').items[0].members, undefined)
  assert.equal(f.matches('scope=suumo&limit=1&offset=2').items.length, 0)
  for (const filter of ['maxWalk=3', 'q=大崎・', 'listing=' + ids[3], 'listing=' + ids[0] + '&maxWalk=3']) {
    const result = f.matches('scope=suumo&' + filter)
    assert.equal(result.total, 1)
    assert.equal(result.counts.pending, 1)
    assert.deepEqual(memberIds(result.items[0].members), ids)
    assert.equal(result.items[0].links?.length, 6)
  }
  assert.equal(f.matches('scope=suumo&maxWalk=2').total, 0)
  const otherTab = f.matches('scope=suumo&state=confirmed')
  assert.equal(otherTab.total, 0)
  assert.deepEqual(otherTab.counts, first.counts)
})

test('group POST rejects stale subsets, retains page IDs and quotes, and allows individual undo and exclusion', async (t) => {
  const f = fixture(t)
  f.capture(ids.slice(0, 3).map((id) => sale(id)))
  const stale = memberIds(f.matches().items[0].members)!
  assert.deepEqual(stale, ids.slice(0, 3))
  f.capture([sale(ids[3])], 2)
  f.store.append(ids[2], { date: '2025-06-02', yen: 97_000_000 })
  const originals = ids.map((id) => f.store.get(id))
  const pages = originals.map((l) => l.pageId).sort()
  assert.equal(new Set(pages).size, 4)

  const server = app({ dataDir: f.root, catalogDir: f.root, dist: f.root })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  async function post(members: string[], status: number) {
    const response = await fetch(origin + '/api/matches', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(confirm(members)),
    })
    assert.equal(response.status, status)
    if (status === 409) assert.deepEqual(await response.json(), { error: 'stale_match' })
    if (status === 200) assert.deepEqual(await response.json(), { ok: true })
  }
  try {
    await post(stale, 409)
    await post(ids.slice(1), 409)
    await post([...ids, ids[0]], 400)
    assert.equal(f.matches().counts.confirmed, 0)
    assert.deepEqual(memberIds(f.matches().items[0].members), ids)
    await post([...ids].reverse(), 200)
    await post(ids, 409)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  f.restart()
  const merged = f.matches('scope=suumo&state=confirmed&method=manual')
  assert.deepEqual(merged.counts, { pending: 0, confirmed: 3, excluded: 0 })
  assert.deepEqual(merged.suumo, { units: 1, ads: 4, multi: 1 })
  assert.equal(merged.total, 3)
  assert.ok(merged.items.every((i) => i.sizeA === 4 && i.sizeB === 4 && !i.automatic))
  for (const ad of originals) {
    const saved = f.store.get(ad.id)
    assert.equal(saved.pageId, pages[0])
    assert.deepEqual(saved.pageAliases, pages.slice(1))
    assert.deepEqual(saved.history, ad.history)
  }

  for (const item of merged.items) {
    const a = (item.a as { id: string }).id
    const b = (item.b as { id: string }).id
    f.store.decide({ a, b, action: 'undo', state: 'confirmed' })
    assert.notEqual(f.store.get(a).unitId, f.store.get(b).unitId)
    assert.throws(() => f.store.decide(confirm(ids)), { status: 409 })
    f.store.decide({ a, b, action: 'exclude', state: 'pending' })
  }
  f.restart()
  assert.equal(f.matches('scope=suumo&state=excluded').total, 3)
  assert.deepEqual(f.matches().suumo, { units: 0, ads: 0, multi: 0 })
  for (const ad of originals) {
    assert.equal(f.store.get(ad.id).pageId, ad.pageId)
    assert.deepEqual(f.store.get(ad.id).history, ad.history)
  }
})
