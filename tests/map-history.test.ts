import assert from 'node:assert/strict'
import test from 'node:test'
import { listing } from '../server/model.ts'
import { recordedDays, snapshot, type Histories } from '../src/map-history.ts'
import type { Listing } from '../src/types.ts'

function row(id: string, fields: Partial<Listing> = {}): Listing {
  const history = [{ date: '2024-02-01', yen: 110000 }]
  const { details } = listing({ id, building: 'A', kind: 'rent', area: 40, history }, 'import')
  return { ...details, history, id, pageId: id, media: [], watch: false, ...fields }
}

test('recorded days merge overlapping ranges, honor leap months and stop at Tokyo today', () => {
  const histories = {
    a: [
      { date: '2024-01', end: '2024-02', yen: 1 },
      { date: '2024-03-03', end: '2024-03-08', yen: 2 },
    ],
    b: [
      { date: '2024-01', yen: 3 },
      { date: '2024-02-29', end: '2024-03-01', yen: 4 },
      { date: '2024-03-03', yen: 5 },
    ],
    excluded: [{ date: '2024-03-02', yen: 6 }],
  }
  const days = recordedDays([row('b'), row('a')], histories, '2024-03-04')
  assert.equal(days.length, 63)
  assert.equal(days[0], '2024-01-01')
  assert.deepEqual(days.slice(-4), ['2024-02-29', '2024-03-01', '2024-03-03', '2024-03-04'])
  assert.deepEqual(recordedDays([row('a')], histories, '2024-01-01'), ['2024-01-01'])
  assert.deepEqual(recordedDays([row('a')], histories, '2023-12-31'), [])
})

test('snapshots preserve period precision, choose specific overlaps and never fill gaps with summaries', () => {
  const listings = [row('a'), row('missing'), row('constructor')]
  const month = { date: '2024-02', yen: 10 }
  const days = { date: '2024-01-31', end: '2024-02-02', yen: 20 }
  const single = { date: '2024-02-01', yen: 30 }
  const histories = {
    a: [days, month, single, { date: '2024-03-02', yen: 40 }],
  }
  const at = (day: string) => snapshot(listings, histories, day).map((l) => l.history)
  assert.deepEqual(at('2024-01-30'), [])
  assert.deepEqual(at('2024-01-31'), [[days]])
  assert.deepEqual(at('2024-02-01'), [[single]])
  assert.deepEqual(at('2024-02-02'), [[days]])
  assert.deepEqual(at('2024-02-29'), [[month]])
  assert.deepEqual(at('2024-03-01'), [])
  assert.deepEqual(at('2024-03-03'), [])
  assert.equal(listings[0].history[0].yen, 110000)
  assert.deepEqual(recordedDays(listings, {}, '2024-02-01'), [])
})

test('deduplicate by kind and unit after choosing the day, preserving winner order and stable ties', () => {
  const day = '2024-02-29'
  const listings = [
    row('z', { unitId: 'u' }),
    row('other'),
    row('sale', { kind: 'sale', unitId: 'u' }),
    row('cheap', { area: null, unitId: 'u' }),
    row('a', { unitId: 'u' }),
  ]
  const histories: Histories = {
    z: [
      { date: day, yen: 10 },
      { date: '2024-03-01', yen: 10 },
    ],
    other: [{ date: day, yen: 90 }],
    sale: [{ date: day, yen: 5000 }],
    cheap: [{ date: day, yen: 5 }],
    a: [
      { date: '2024-02', end: '2024-03', yen: 10 },
      { date: '2024-03', yen: 11 },
    ],
  }
  const ids = (rows: Listing[], date: string) => snapshot(rows, histories, date).map((l) => l.id)
  assert.deepEqual(ids(listings, day), ['other', 'sale', 'a'])
  assert.deepEqual(ids([...listings].reverse(), day), ['a', 'sale', 'other'])
  assert.deepEqual(ids(listings, '2024-03-01'), ['z'])
  assert.deepEqual(ids(listings, '2024-03-02'), ['a'])
  assert.deepEqual(ids([listings[3]], day), ['cheap'])
})
