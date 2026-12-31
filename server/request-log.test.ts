import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { PublicReader } from './fetch-public.ts'
import { Store } from './store.ts'
import { networkCode } from './request-log.ts'
import { suumoReport } from '../scripts/suumo-report.ts'

const day = '2026-12-31'
const list = 'https://suumo.jp/ms/chuko/tokyo/sc_shinagawa/'
const detail = list + 'nc_12345/'
const page = (html: string) => new Response(html, { headers: { 'content-type': 'text/html' } })
function fixture(t: TestContext, response: () => Response) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-journal-'))
  const store = new Store(root, root)
  const db = new DatabaseSync(join(root, 'db/reinfo.sqlite'), { readOnly: true })
  t.after(() => {
    db.close()
    store.close()
    rmSync(root, { recursive: true })
  })
  // Tokyo is already on the following calendar date.
  let now = Date.parse('2026-12-30T16:00:00Z')
  t.mock.method(Date, 'now', () => (now += 25000))
  const calls = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /')
    return response()
  })
  return {
    store,
    db,
    calls,
    reader: new PublicReader(store),
    rows: () => db.prepare('SELECT * FROM suumo_requests ORDER BY id').all(),
  }
}

for (const [label, make, outcome, status] of [
  [
    'maintenance redirect',
    () => Response.redirect('https://suumo.jp/maintenance.html?private=secret', 302),
    'maintenance',
    302,
  ],
  ['maintenance body', () => page('<title>メンテナンス中</title>'), 'maintenance', 200],
  ['challenge', () => page('<title>Access Denied</title>'), 'verification', 200],
  [
    'rate limit',
    () => new Response(null, { status: 429, headers: { 'retry-after': '172800' } }),
    'http',
    429,
  ],
] as const) {
  test(label + ' suspends the host, is journaled once and never reaches the parser', async (t) => {
    const { store, reader, calls, rows } = fixture(t, make)
    const process = t.mock.fn()
    await assert.rejects(reader.text(detail, process))
    await assert.rejects(new PublicReader(store).text(list), /paused/)
    assert.equal(process.mock.callCount(), 0)
    assert.equal(calls.mock.callCount(), 2)
    const events = rows()
    assert.deepEqual(
      events.map((r) => [r.day, r.resource, r.status, r.outcome]),
      [
        [day, 'robots', 200, 'ok'],
        [day, 'detail', status, outcome],
      ],
    )
    if (status === 429) assert.equal(events[1].retry_after_ms, 172800000)
    assert.doesNotMatch(JSON.stringify(events), /secret|https:|nc_12345/)
  })
}

test('an over-limit page is invalid content, never retried or passed to the collector', async (t) => {
  const { reader, calls, rows } = fixture(t, () => page('<title>SUUMO</title>' + '<div>'.repeat(257)))
  const consume = t.mock.fn()
  await assert.rejects(reader.text(list, consume), /invalid-content/)
  assert.equal(consume.mock.callCount(), 0)
  assert.equal(calls.mock.callCount(), 2)
  assert.deepEqual(
    rows().map((row) => [row.resource, row.outcome]),
    [['robots', 'ok'], ['list', 'invalid-content']],
  )
})

test('interrupted transfers and malformed pages stay distinct from rejected data and HTTP errors', async (t) => {
  const responses = [
    () => {
      throw new TypeError('secret', {
        cause: new AggregateError([Object.assign(Error('private'), { code: 'ECONNRESET' })]),
      })
    },
    () => page('<title>SUUMO</title>'),
    () => new Response(null, { status: 500 }),
    () => Response.redirect('https://suumo.jp/library/tokyo/', 302),
    () => Response.redirect('https://example.org/unknown', 302),
    () => page('<title>SUUMO</title>'),
    () => page('<title>SUUMO</title>'),
  ]
  const { reader, store, db, rows } = fixture(t, () => responses.shift()!())
  await assert.rejects(reader.text(detail), /network ECONNRESET/)
  await assert.rejects(reader.text(detail), /missing-canonical/)
  await assert.rejects(reader.text(detail), /HTTP 500/)
  await assert.rejects(reader.text(detail), /redirected to building/)
  await assert.rejects(reader.text(detail), /redirect/)
  await assert.rejects(
    reader.text(list, () => {
      throw Error('SUUMO pagination changed')
    }),
    /pagination/,
  )
  await new PublicReader(store).text(list)
  assert.deepEqual(
    rows()
      .slice(1)
      .map((r) => [r.outcome, r.code, r.parse_issue]),
    [
      ['network', 'ECONNRESET', null],
      ['missing-canonical', null, null],
      ['http', null, null],
      ['listing-redirect', null, null],
      ['redirect', null, null],
      ['ok', null, 'pagination'],
      ['ok', null, null],
      ['ok', null, null],
    ],
  )
  assert.equal(networkCode(new DOMException('secret', 'TimeoutError')), 'TimeoutError')
  assert.equal(networkCode({ code: 'unexpected-secret' }), 'NETWORK_ERROR')
  assert.doesNotMatch(JSON.stringify(rows()), /secret|private|https:/)
  const report = suumoReport(db, day, day).days[0]
  assert.equal(report.html.attempts, 7)
  assert.equal(report.html.usable, 1)
  assert.equal(report.robots.attempts, 2)
  assert.equal(report.issues['detail network ECONNRESET'].first.htmlNo, 1)
  assert.equal(report.issues['list 200 parse pagination'].first.htmlNo, 6)
})

test('a successful retry retains the original list failure; each dispatch has its own ordinal', async (t) => {
  let first = true
  const { reader, rows } = fixture(t, () => {
    if (first) {
      first = false
      return new Response(null, { status: 502 })
    }
    return page('<title>List</title>')
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = reader.text(list)
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(30001)
  await pending
  assert.deepEqual(
    rows().map((r) => [r.resource, r.attempt, r.status]),
    [
      ['robots', 1, 200],
      ['list', 1, 502],
      ['list', 2, 200],
    ],
  )
})

test('a pending request survives a crash and the journal retains 30 Tokyo dates', (t) => {
  const { store, rows, db } = fixture(t, () => page(''))
  for (const date of ['2026-12-01', '2026-12-02', day])
    store.startRequest(date, Date.parse(date), 'detail', 1)
  store.pruneRequests(day)
  assert.deepEqual(
    rows().map((r) => r.day),
    ['2026-12-02', day],
  )
  assert.equal(suumoReport(db, day, day).days[0].detail.pending, 1)
})
