import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { searchRate, spacingMs } from '../scripts/map_search_rate.ts'

const start = Date.parse('2026-12-27T12:00:00+09:00')
test('search workers share a start interval and at most four active permits', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const a = searchRate(db),
    b = searchRate(db)
  assert.deepEqual(a.take(start), { state: 'granted', id: 1 })
  assert.deepEqual(b.take(start + 10), { state: 'wait', waitMs: spacingMs - 10 })
  for (let i = 1; i < 4; i++) assert.equal(b.take(start + i * spacingMs).state, 'granted')
  const now = start + 4 * spacingMs
  assert.equal(a.take(now).state, 'wait')
  a.finish(1, 'ok', 0, now)
  assert.equal(b.take(now).state, 'granted')
  assert.throws(() => a.finish(1, 'ok', 0, now))
  assert.equal(b.take(now + 180000).state, 'granted')
  assert.equal(a.status(now + 180000).errors, 4)
})

test('429 stops all workers, respects longer Retry-After, and pauses on three responses in Tokyo', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const a = searchRate(db),
    b = searchRate(db)
  let now = start
  for (const [i, seconds] of [90, 120, 240].entries()) {
    assert.equal(a.take(now).state, 'granted')
    assert.equal(a.finish(i + 1, 'limited', i === 0 ? 90 : 0, now).pauseSeconds, seconds)
    if (i < 2) assert.deepEqual(b.take(now + 1000), { state: 'wait', waitMs: seconds * 1000 - 1000 })
    now += seconds * 1000
  }
  assert.equal(b.take(now).state, 'paused')
  assert.equal(b.status(now).limited, 3)
  assert.equal(b.take(Date.parse('2026-12-28T00:00:00+09:00')).state, 'granted')
})

test('a cooldown started just before midnight still applies the next day', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const a = searchRate(db)
  const now = Date.parse('2026-12-27T23:59:59+09:00')
  a.take(now)
  a.finish(1, 'limited', 0, now)
  assert.deepEqual(a.take(now + 1000), { state: 'wait', waitMs: 59000 })
  assert.equal(a.status(now + 1000).limited, 0)
})
