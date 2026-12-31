import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const first = '2025-03-01'
const next = '2025-03-02'

function sale(n: number, building: string, address = '東京都港区芝2') {
  return {
    id: 'suumo-nc-' + n,
    url: 'https://suumo.jp/ms/chuko/tokyo/sc_minato/nc_' + n + '/',
    source: 'SUUMO',
    kind: 'sale' as const,
    building,
    address,
    area: 62.47,
    layout: '2LDK',
    balconyArea: 4.23,
    built: '2001-09',
    floor: null,
    floors: null,
    direction: null,
    station: '三田',
    walk: 6,
  }
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-priority-'))
  const store = new Store(root, root)
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  function capture(day: string, cards: ReturnType<typeof sale>[]) {
    const batch = { source: 'SUUMO', kind: 'sale', ward: 'minato', day, page: 1, total: 1 }
    const rows: Capture[] = cards.map((card) => ({ ...card, history: [{ date: day, yen: 92_000_000 }] }))
    assert.equal(store.capture(batch, rows)?.seen, cards.length)
  }
  function read(day: string, id: string) {
    const target = store.detailWork(day).find((item) => item.id === id)
    assert.ok(target)
    store.saveSaleDetail(
      target,
      day,
      `<link rel="canonical" href="${target.url}"><table>
        <tr><th>物件名</th><td>${target.building}</td><th>住所</th><td>${target.address}</td></tr>
        <tr><th>専有面積</th><td>62.47m²</td><th>間取り</th><td>2LDK</td></tr>
        <tr><th>所在階/構造・階建</th><td>8階/RC16階建</td><th>向き</th><td>南</td></tr></table>`,
    )
  }
  const queue = (day: string, limit?: number) => store.detailWork(day, limit).map((item) => item.id)
  return { root, store, capture, read, queue }
}

test('watched sales come first, then the last missing floor, other duplicate checks and new listings', (t) => {
  const { store, capture, read, queue } = fixture(t)
  const many = [1, 2, 3].map((n) => sale(n, '芝コート'))
  const known = sale(4, '三田ガーデン')
  const last = sale(5, '三田ガーデン')
  const watched = sale(6, '芝パークタワー')
  const fresh = sale(7, '三田ハイツ')
  const backlog = [...many, known, last]
  capture(first, backlog)
  read(first, known.id)
  capture(next, [...backlog, fresh, watched])
  store.watch(watched.id, true)

  const work = queue(next)
  assert.deepEqual(work.slice(0, 2), [watched.id, last.id])
  assert.deepEqual(
    work.slice(2, -1).sort(),
    many.map((a) => a.id),
  )
  assert.equal(work.at(-1), fresh.id)
  // The shared detail allowance is consumed even by a rental request without a response.
  store.startRequest(next, Date.parse(next), 'detail', 1, true)
  assert.deepEqual(queue(next, 3), [watched.id, last.id])
  read(next, last.id)
  assert.equal(store.get(last.id).unitId, store.get(known.id).unitId)
  assert.deepEqual(queue(next, 2), [])
})

test('priority counts missing floors across the review group and breaks ties by exact address', (t) => {
  const { store, capture, read, queue } = fixture(t)
  // If each pair were ranked independently both 2 and 3 would appear to
  // finish a comparison with 1, but the three-ad group still needs two checks.
  const group = [1, 2, 3].map((n) => sale(n, '芝コート'))
  const prefix = [sale(4, '芝ガーデン'), sale(5, '芝ガーデン', '東京都港区芝2-1-3')]
  const same = [6, 7].map((n) => sale(n, '芝レジデンス', '東京都港区芝2-7-8'))
  capture(first, [...group, ...prefix, ...same])
  for (const known of [group[0], prefix[0], same[0]]) read(first, known.id)
  const candidates = store.matches(new URLSearchParams('scope=suumo'))
  assert.equal(candidates.total, 3)
  assert.ok(candidates.items.some((g) => g.members?.length === 3))
  assert.deepEqual(queue(first, 5), [same[1].id, prefix[1].id])
  assert.deepEqual(queue(first).slice(2).sort(), [group[1].id, group[2].id])
})

test('filling a floor promotes its remaining peer even with a more precise street address', (t) => {
  const { store, capture, read, queue } = fixture(t)
  const others = [sale(1, '芝コート'), sale(2, '芝コート')]
  const short = sale(3, '三田ガーデン')
  const full = sale(4, '三田ガーデン', '東京都港区芝2-1-3')
  capture(first, [...others, short, full])
  read(first, short.id)
  assert.deepEqual(queue(first, 2), [full.id])
  read(first, full.id)
  assert.equal(store.get(short.id).unitId, store.get(full.id).unitId)
  assert.deepEqual(
    queue(first).sort(),
    others.map((a) => a.id),
  )
})

test('a high priority match cannot bypass the retry interval or the current sale list', (t) => {
  const { store, capture, read, queue } = fixture(t)
  const known = sale(1, '芝コート')
  const failed = sale(2, '芝コート')
  const gone = sale(3, '芝コート')
  capture(first, [known, failed, gone])
  read(first, known.id)
  store.missSaleDetail(failed.id, first, 'failed')
  store.missSaleDetail(gone.id, first, 'missing')
  const sixDays = '2025-03-07'
  const sevenDays = '2025-03-08'
  capture(sixDays, [known, failed, gone])
  assert.deepEqual(queue(sixDays), [])
  capture(sevenDays, [known, failed])
  assert.deepEqual(queue(sevenDays), [failed.id])
  capture('2025-03-09', [known, gone])
  assert.deepEqual(queue('2025-03-09'), [gone.id])
})

test('an address upgrade preserves the last check across regrouping and removes it on first attempt', (t) => {
  const { root, store, capture, read } = fixture(t)
  const pair = [sale(1, '芝コート'), sale(2, '芝コート')]
  capture(first, pair)
  read(first, pair[0].id)
  const home = sale(6, '大崎ハイツ', '東京都品川区大崎1')
  store.capture({ source: 'SUUMO', kind: 'sale', day: first, ward: 'shinagawa', page: 1, total: 1 }, [
    { ...home, url: home.url.replace('minato', 'shinagawa'), history: [{ date: first, yen: 85_000_000 }] },
  ])
  const db = new DatabaseSync(join(root, 'db', 'reinfo.sqlite'))
  t.after(() => db.close())
  db.exec("DELETE FROM match_rules WHERE name='suumoAddressV2'")
  const upgraded = new Store(root, root)
  try {
    const queued = () =>
      db
        .prepare('SELECT listing_id FROM sale_review_queue')
        .all()
        .map((r) => r.listing_id)
    assert.deepEqual(queued(), [pair[1].id])
    assert.deepEqual(upgraded.detailWork(next), [])
    // A third ad changes the original two-ad group into a group with two gaps.
    const other = [sale(4, '芝ハイツ'), sale(5, '芝ハイツ')]
    capture(next, [sale(3, '芝コート'), ...pair, ...other])
    read(next, other[0].id)
    assert.deepEqual(
      upgraded.detailWork(next, 2).map((r) => r.id),
      [pair[1].id],
    )
    upgraded.missSaleDetail(pair[1].id, next, 'missing')
    assert.deepEqual(queued(), [])
    assert.deepEqual(
      upgraded.detailWork(next, 3).map((r) => r.id),
      [other[1].id],
    )
  } finally {
    upgraded.close()
  }
})
