import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const day = '2026-05-11'

function fixture(t: TestContext, kind: 'rent' | 'sale') {
  const dir = mkdtempSync(join(tmpdir(), 'reinfo-match-priority-'))
  const store = new Store(dir, dir)
  const db = new DatabaseSync(join(dir, 'db', 'reinfo.sqlite'))
  t.after(() => {
    db.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const id = (n: number) => (n === 0 ? 'other' : (kind === 'rent' ? 'suumo-jnc-' : 'suumo-nc-') + n)
  function capture(numbers: number[], date = day) {
    const source = numbers[0] === 0 ? 'Other' : 'SUUMO'
    const rows = numbers.map(
      (n): Capture => ({
        id: id(n),
        source,
        kind,
        building: '芝テストコート',
        address: '東京都港区芝2',
        station: '三田',
        walk: 5,
        floor: n === 1 ? 3 : n < 4 ? 5 : 8,
        floors: 12,
        direction: null,
        area: 53.42,
        layout: '2LDK',
        built: '2004-05',
        url: !n
          ? 'https://example.test/other'
          : kind === 'rent'
            ? `https://suumo.jp/chintai/jnc_${n}/`
            : `https://suumo.jp/ms/chuko/tokyo/sc_minato/nc_${n}/`,
        history: [{ date, yen: kind === 'rent' ? 225000 : 75000000 }],
        images: [
          { kind: 'plan', url: n + '_co.jpg' },
          { kind: 'photo', url: n + '_go.jpg' },
          { kind: 'photo', url: n + '_ro.jpg' },
        ],
      }),
    )
    store.capture({ source, kind, day: date, page: 1, total: 1, ward: 'minato' }, rows)
  }
  // Set the review queue explicitly so the tests isolate scheduling from scoring.
  function pairs(...links: [number, number, ('pending' | 'confirmed' | 'excluded')?][]) {
    db.exec('DELETE FROM match_pairs')
    const insert = db.prepare("INSERT INTO match_pairs VALUES(?,?,'芝テストコート',?,0,'[]',?,'')")
    for (const [x, y, state = 'pending'] of links) {
      const [a, b] = [id(x), id(y)].sort()
      insert.run(a, b, state, day)
    }
  }
  return { store, id, capture, pairs }
}

test('plan priority covers every member of a same-floor SUUMO pair or larger group before review', (t) => {
  const { store, id, capture, pairs } = fixture(t, 'rent')
  capture([1, 2, 3, 4, 5, 6])
  pairs()
  const jobs = store.imageWork(day, 5)
  assert.deepEqual(
    jobs.map((j) => j.url),
    ['2_co.jpg', '3_co.jpg', '4_co.jpg', '5_co.jpg', '6_co.jpg'],
  )
  store.failImage(jobs[0], day, false)
  assert.deepEqual(
    store.imageWork(day, 4).map((j) => j.url),
    ['3_co.jpg', '4_co.jpg', '5_co.jpg', '6_co.jpg'],
  )
  store.watch(id(1), true)
  assert.equal(store.imageWork(day, 1)[0].listing_id, id(1))
})

test('pending SUUMO groups take image priority over cross-site pairs without promoting facades', (t) => {
  const { store, capture, pairs } = fixture(t, 'rent')
  capture([2, 4, 5, 6])
  capture([0])
  pairs([0, 2], [4, 5], [4, 6], [5, 6])
  const jobs = store.imageWork(day, 6)
  assert.deepEqual(jobs.map((j) => j.url).sort(), [
    '4_co.jpg',
    '4_ro.jpg',
    '5_co.jpg',
    '5_ro.jpg',
    '6_co.jpg',
    '6_ro.jpg',
  ])
})

test('detail priority favours pending SUUMO groups after watches and new ads, preserving retries and quota', (t) => {
  const { store, id, capture, pairs } = fixture(t, 'sale')
  const old = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  capture(old, '2026-05-04')
  capture([...old, 11])
  capture([0])
  store.watch(id(7), true)
  store.missSaleDetail(id(8), '2026-05-04', 'missing')
  store.missSaleDetail(id(9), '2026-05-05', 'failed')
  store.missSaleDetail(id(10), day, 'failed')
  pairs([0, 2], [1, 3, 'excluded'], [3, 4, 'confirmed'], [4, 5], [5, 6], [6, 8], [6, 9], [6, 10])
  assert.deepEqual(
    store.detailWork(day, 6).map((r) => r.id),
    [7, 11, 4, 5, 6].map(id),
  )
  assert.deepEqual(
    store.detailWork(day).map((r) => r.id),
    [7, 11, 4, 5, 6, 1, 2, 3, 8].map(id),
  )
})
