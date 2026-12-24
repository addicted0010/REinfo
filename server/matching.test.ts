import assert from 'node:assert/strict'
import sharp from 'sharp'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const first = '2024-06-01'
const next = '2024-06-02'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'reinfo-matching-'))
  let db = new Store(dir, dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    get store() {
      return db
    },
    restart() {
      db.close()
      db = new Store(dir, dir)
    },
    matches(query = '') {
      return db.matches(new URLSearchParams(query))
    },
    unit(id: string) {
      return db.get(id).unitId
    },
    capture(id: string, yen: number, day = first, extra: Partial<Capture> = {}) {
      const ad: Capture = {
        id,
        building: '大崎テストコート',
        address: '東京都品川区大崎１丁目２番３号',
        station: '大崎',
        walk: 6,
        area: 52.13,
        floor: 8,
        floors: 16,
        built: null,
        layout: '2LDK',
        direction: '南',
        kind: 'rent',
        source: 'Portal-' + id,
        url: 'https://example.test/' + id,
        history: [{ date: day, yen }],
        ...extra,
      }
      const result = db.capture(
        { day, source: ad.source, ward: 'shinagawa', kind: ad.kind, page: 1, total: 1 },
        [ad],
      )
      assert.equal(result?.seen, 1)
    },
  }
}

test('cross-portal review retains both listings and can be reversed from either state', (t) => {
  const f = fixture(t)
  f.capture('a', 210000)
  f.capture('b', 220000)
  f.store.watch('b', true)
  assert.notEqual(f.unit('a'), f.unit('b'))
  const candidates = f.matches('q=ＰＯＲＴＡＬ-b')
  assert.equal(candidates.total, 1)
  assert.equal(candidates.items[0].automatic, false)
  assert.ok(candidates.items[0].reasons.includes('area'))
  assert.equal(f.matches('q=港区').total, 0)
  assert.deepEqual(f.store.decide({ a: 'b', b: 'a', state: 'pending', action: 'confirm' }), { ok: true })
  assert.equal(f.unit('a'), f.unit('b'))
  assert.deepEqual(f.matches().counts, { pending: 0, confirmed: 1, excluded: 0 })
  assert.equal(f.matches('state=confirmed').items[0].automatic, false)
  f.restart()
  assert.equal(f.unit('a'), f.unit('b'))
  assert.equal(f.store.get('a').watch, false)
  assert.equal(f.store.get('b').watch, true)
  assert.deepEqual(f.store.get('a').history, [{ date: first, yen: 210000 }])
  assert.deepEqual(f.store.get('b').history, [{ date: first, yen: 220000 }])
  f.store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  assert.notEqual(f.unit('a'), f.unit('b'))
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'exclude' })
  assert.equal(f.matches('state=excluded').total, 1)
  f.store.decide({ a: 'a', b: 'b', state: 'excluded', action: 'undo' })
  assert.deepEqual(f.matches().counts, { pending: 1, confirmed: 0, excluded: 0 })
})

test('detail pages keep the earliest ID through merge and restart and recover both IDs on undo', (t) => {
  const f = fixture(t)
  f.capture('b', 220000)
  const originalB = f.store.get('b').pageId
  assert.match(originalB, /^RE-\d{6,}$/)
  f.capture('a', 210000)
  const originalA = f.store.get('a').pageId
  assert.match(originalA, /^RE-\d{6,}$/)
  assert.notEqual(originalA, originalB)

  function assertMergedPage() {
    for (const id of ['a', 'b']) {
      const page = f.store.get(id)
      assert.equal(page.pageId, originalB)
      assert.deepEqual(page.pageAliases, [originalA])
    }
  }
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'confirm' })
  assertMergedPage()
  f.restart()
  assertMergedPage()
  f.store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  assert.equal(f.store.get('a').pageId, originalA)
  assert.equal(f.store.get('b').pageId, originalB)
})

test('a newly collected offer can change the representative without changing the page ID', (t) => {
  const f = fixture(t)
  f.capture('b', 220000, first, { room: '801' })
  const pageId = f.store.get('b').pageId
  f.capture('a', 210000, next, { room: '801' })
  assert.equal(f.unit('b'), 'a')
  f.store.rebuildMatches()
  const summary = f.store.list(undefined, true)
  assert.equal(summary.length, 2)
  for (const row of summary) {
    assert.equal(row.pageId, pageId)
    assert.equal(row.pageAliases, undefined)
  }
  f.store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  assert.equal(f.store.get('b').pageId, pageId)
  assert.match(f.store.get('a').pageId, /^RE-\d{6,}$/)
  assert.notEqual(f.store.get('a').pageId, pageId)
})

test('all property filters must agree on one listing, on either side of a pair', (t) => {
  const f = fixture(t)
  f.capture('a', 210000, first, { walk: 3, area: 52.1 })
  f.capture('b', 220000, first, { walk: 8, area: 52.13, built: '2021-10' })
  assert.equal(f.matches('maxWalk=3&maxArea=52.1').total, 1)
  assert.equal(f.matches('minArea=52.13&maxArea=52.13&maxWalk=8&maxAge=50&layouts=1K,2LDK').total, 1)
  assert.equal(f.matches('minArea=52.13&maxWalk=3').total, 0)
  assert.equal(f.matches('maxWalk=3&maxAge=50').total, 0)
  assert.equal(f.matches('layouts=1K,3LDK').total, 0)
  assert.equal(f.matches('maxAge=0').total, 0)
  assert.equal(f.matches().total, 1)
})

test('a portal age can satisfy the age limit while missing walk or age stays unknown', (t) => {
  const f = fixture(t)
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
  f.capture('a', 210000, today, { walk: null, ageYears: 5, ageAsOf: today })
  f.capture('b', 220000, today, { walk: 0 })
  assert.equal(f.matches('maxAge=5').total, 1)
  assert.equal(f.matches('maxAge=4').total, 0)
  assert.equal(f.matches('maxWalk=0').total, 1)
  assert.equal(f.matches('maxAge=5&maxWalk=10').total, 0)
})

test('property and text filters apply before paging, including tab counts and focused units', (t) => {
  const f = fixture(t)
  for (const [floor, walk] of [
    [2, 12],
    [3, 5],
    [4, 4],
    [5, 3],
    [6, 2],
    [7, 1],
  ]) {
    const room = floor === 7 ? '701' : ''
    f.capture('a' + floor, 210000, first, { floor, walk, room })
    f.capture('b' + floor, 220000, first, { floor, walk, room })
  }
  f.store.watch('a2', true)
  f.store.decide({ a: 'a5', b: 'b5', state: 'pending', action: 'exclude' })
  f.store.decide({ a: 'a6', b: 'b6', state: 'pending', action: 'confirm' })
  assert.equal(f.matches('limit=1').total, 3)
  const page = f.matches('maxWalk=5&limit=1&offset=1')
  assert.equal(page.total, 2)
  assert.equal(page.items.length, 1)
  const firstPage = f.matches('maxWalk=5&limit=1')
  assert.deepEqual([firstPage, page].map((p) => (p.items[0].a as Capture).id).sort(), ['a3', 'a4'])
  assert.deepEqual(page.counts, { pending: 2, confirmed: 2, excluded: 1 })
  assert.equal(f.matches('maxWalk=5&limit=1&offset=2').items.length, 0)
  const manual = f.matches('state=confirmed&method=manual&maxWalk=2')
  assert.equal(manual.total, 1)
  assert.equal(manual.items[0].automatic, false)
  assert.equal(manual.counts.confirmed, 2)
  assert.equal(f.matches('state=confirmed&method=auto&maxWalk=1').total, 1)
  assert.equal(f.matches('state=confirmed&method=manual&maxWalk=1').total, 0)
  assert.equal(f.matches('state=excluded&maxWalk=2').total, 0)
  const focus = f.matches('state=excluded&listing=b5&q=Portal-a5&maxWalk=3')
  assert.deepEqual(focus.counts, { pending: 0, confirmed: 0, excluded: 1 })
  assert.equal(focus.items.length, 1)
  assert.equal(focus.automaticCount, 1)
  assert.equal(f.matches('maxWalk=5&q=Portal-a2').counts.pending, 0)
})

test('malformed requests, stale submissions and illegal transitions do not change decisions', (t) => {
  const f = fixture(t)
  f.capture('a', 200000)
  f.capture('b', 190000)
  for (const query of [
    'state=auto',
    'limit=41',
    'offset=-1',
    'limit=1.2',
    'minArea=abc',
    'minArea=50&maxArea=49',
    'maxWalk=-1',
    'maxAge=1.5',
    'layouts=2LDK,unknown',
  ]) {
    assert.throws(() => f.matches(query), { status: 400, message: 'invalid_input' })
  }
  const proposal = { a: 'a', b: 'b', action: 'confirm', state: 'pending' }
  for (const body of [
    null,
    { ...proposal, b: 'a' },
    { ...proposal, action: 'merge' },
    { ...proposal, a: 2 },
  ]) {
    assert.throws(() => f.store.decide(body), { status: 400, message: 'invalid_input' })
  }
  assert.throws(() => f.store.decide({ ...proposal, action: 'undo' }), {
    status: 409,
    message: 'match_conflict',
  })
  assert.throws(() => f.store.decide({ ...proposal, b: 'missing' }), { status: 409, message: 'stale_match' })
  assert.equal(f.matches().total, 1)
  f.store.decide(proposal)
  assert.throws(() => f.store.decide(proposal), { status: 409, message: 'stale_match' })
  assert.throws(() => f.store.decide({ ...proposal, state: 'confirmed', action: 'exclude' }), {
    status: 409,
    message: 'match_conflict',
  })
  assert.equal(f.unit('a'), f.unit('b'))
  assert.equal(f.matches('state=confirmed').total, 1)
})

test('a rejected pair cannot rejoin through a third portal added the following day', (t) => {
  const f = fixture(t)
  f.capture('a', 200000)
  f.capture('b', 210000)
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'exclude' })
  f.restart()
  f.capture('c', 195000, next)
  assert.equal(f.matches('limit=1&offset=1').items.length, 1)
  assert.equal(f.matches().total, 2)
  f.store.decide({ a: 'a', b: 'c', state: 'pending', action: 'confirm' })
  assert.equal(f.unit('a'), f.unit('c'))
  assert.notEqual(f.unit('b'), f.unit('c'))
  assert.deepEqual(f.matches().counts, { pending: 0, confirmed: 1, excluded: 1 })
  assert.throws(() => f.store.decide({ a: 'b', b: 'c', state: 'pending', action: 'confirm' }), {
    status: 409,
    message: 'stale_match',
  })
  f.restart()
  assert.notEqual(f.unit('b'), f.unit('c'))
  f.store.decide({ a: 'a', b: 'b', state: 'excluded', action: 'undo' })
  assert.equal(f.matches().total, 1)
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'confirm' })
  assert.equal(f.unit('b'), f.unit('c'))
  assert.equal(f.matches('state=confirmed').total, 2)
})

test('new room numbers can trigger automatic matching, and undo survives a fresh comparison', (t) => {
  const f = fixture(t)
  f.capture('a', 200000, first, { room: '８０１号室' })
  f.capture('b', 210000)
  assert.equal(f.matches().total, 1)
  f.capture('b', 205000, next, { room: '801' })
  const auto = f.matches('state=confirmed')
  assert.equal(auto.total, 1)
  assert.equal(auto.items[0].automatic, true)
  assert.ok(auto.items[0].reasons.includes('room'))
  assert.equal(f.unit('a'), f.unit('b'))
  f.store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  f.restart()
  f.capture('c', 220000, next, { room: '802' })
  assert.notEqual(f.unit('a'), f.unit('b'))
  assert.equal(f.matches().total, 1)
  assert.equal(f.matches('state=confirmed').total, 0)
})

test('daily totals take one minimum per unit before the median, separate sale and skip imported or old quotes', (t) => {
  const f = fixture(t)
  f.capture('a', 240000)
  f.capture('b', 190000)
  f.capture('c', 310000, first, { floor: 10 })
  f.store.import([
    {
      id: 'imported',
      building: '別の建物',
      address: '品川区大崎',
      kind: 'rent',
      history: [{ date: first, yen: 90000 }],
    },
  ])
  const totals = { ward: '品川区', kind: 'rent', ads: 3, units: 3, median: 240000 }
  assert.deepEqual(f.store.status().units, [totals])
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'confirm' })
  assert.deepEqual(f.store.status().units, [{ ...totals, units: 2, median: 250000 }])
  f.capture('a', 245000, next, { room: '801' })
  f.capture('sale', 72000000, next, { kind: 'sale', room: '801' })
  assert.equal(f.unit('sale'), f.unit('a'))
  assert.notEqual(f.store.get('sale').pageId, f.store.get('a').pageId)
  assert.deepEqual(f.store.status().units, [
    { ...totals, ads: 1, units: 1, median: 245000 },
    { ...totals, ads: 1, units: 1, kind: 'sale', median: 72000000 },
  ])
  assert.deepEqual(
    f.store.get('a').history.map((o) => o.yen),
    [240000, 245000],
  )
})

const lease = { managementYen: 12000, depositYen: 210000, keyMoneyYen: 210000, direction: '' }

test('strong cross-source lease evidence survives repricing while a human undo always wins', (t) => {
  const f = fixture(t)
  f.capture('a', 210000, first, lease)
  f.capture('b', 210000, first, lease)
  assert.equal(f.matches().automaticCount, 1)
  assert.equal(f.matches('state=confirmed&method=manual').total, 0)
  assert.equal(f.unit('a'), f.unit('b'))
  f.capture('b', 200000, next, lease)
  f.capture('a', 210000, next, lease)
  f.restart()
  f.store.rebuildMatches()
  const confirmed = f.matches('state=confirmed&method=auto')
  assert.equal(confirmed.total, 1)
  assert.equal(confirmed.items[0].evidenceDay, first)
  assert.ok(confirmed.items[0].reasons.includes('management'))
  assert.equal(f.store.get('a').depositYen, lease.depositYen)
  f.store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  f.store.rebuildMatches()
  assert.equal(f.matches().automaticCount, 0)
  assert.ok(f.matches().items[0].reasons.includes('manualReview'))
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'exclude' })
  f.store.rebuildMatches()
  assert.equal(f.matches('state=excluded').total, 1)
  assert.notEqual(f.unit('a'), f.unit('b'))
})
test('different dates, missing evidence and conflicting charges prevent automatic lease linkage', (t) => {
  const f = fixture(t)
  f.capture('a', 210000, first, lease)
  f.capture('b', 210000, next, lease)
  assert.equal(f.matches().total, 1)
  f.capture('a', 210000, next, { ...lease, managementYen: 11000 })
  assert.ok(f.matches().items[0].reasons.includes('feeConflict'))
  f.capture('c', 210000, first, { floor: 3, direction: '' })
  f.capture('d', 210000, first, { floor: 3, direction: '' })
  assert.equal(f.matches().total, 2)
  f.capture('e', 210000, first, { floor: 6, floors: null })
  f.capture('f', 210000, first, { floor: 6, floors: null })
  assert.equal(f.matches().automaticCount, 1)
  assert.equal(f.unit('e'), f.unit('f'))
})
test('a new rival with another facing dissolves the inference across a missing facing', (t) => {
  const f = fixture(t)
  f.capture('a', 210000, first, lease)
  f.capture('b', 210000, first, { ...lease, direction: '西' })
  assert.equal(f.unit('a'), f.unit('b'))
  f.capture('c', 210000, next, { ...lease, direction: '東', source: 'Portal-b' })
  assert.notEqual(f.unit('a'), f.unit('b'))
  assert.equal(f.matches().total, 2)
  assert.ok(f.matches().items.every((i) => i.reasons.includes('ambiguous')))
})

// Different encodings of the same assets, followed by unrelated variants.
async function picture(seed: number, jpeg = false) {
  const data = Buffer.alloc(128 * 128 * 3)
  for (let i = 0; i < data.length; i++) {
    const x = ((i / 24) | 0) % 16,
      y = (i / (384 * 8)) | 0
    data[i] = (x * 71 + y * 23 + x * y * seed * 11 + seed * 37 + (i % 3) * 13) % 256
  }
  const img = sharp(data, { raw: { width: 128, height: 128, channels: 3 } })
  return (jpeg ? img.jpeg({ quality: 97, chromaSubsampling: '4:4:4' }) : img.png()).toBuffer()
}

test('two distinct photo matches plus a plan link sales, reused images cannot support the link', async (t) => {
  const f = fixture(t)
  for (const id of ['a', 'b']) {
    f.capture(id, 50000000, first, { kind: 'sale' })
    for (const seed of [1, 2])
      f.store.upload(
        id,
        seed === 1 ? 'plan' : 'photo',
        id === 'a' ? 'image/png' : 'image/jpeg',
        await picture(seed, id === 'b'),
      )
  }
  await f.store.indexPlans()
  assert.equal(f.matches().total, 1)
  assert.ok(f.matches().items[0].reasons.includes('planSimilar'))
  assert.ok(f.matches().items[0].reasons.includes('photo1'))
  f.store.upload('a', 'photo', 'image/jpeg', await picture(2, true))
  await f.store.indexPlans()
  assert.equal(f.matches().total, 1)
  for (const id of ['a', 'b']) f.store.upload(id, 'photo', 'image/png', await picture(3))
  await f.store.indexPlans()
  assert.equal(f.matches().automaticCount, 1)
  assert.ok(f.matches('state=confirmed').items[0].reasons.includes('photo2'))
  f.capture('c', 50000000, first, { kind: 'sale', floor: 9 })
  f.store.upload('c', 'photo', 'image/jpeg', await picture(3, true))
  await f.store.indexPlans()
  assert.equal(f.matches().automaticCount, 0)
  assert.equal(f.matches().total, 1)
})
test('image queue favours two-sided evidence, skips facade priority and respects watches', (t) => {
  const f = fixture(t)
  const photos = (id: string): Capture['images'] => [
    { kind: 'plan', url: id + '_co.jpg' },
    { kind: 'photo', url: id + '_go.jpg' },
    { kind: 'photo', url: id + '_ro.jpg' },
  ]
  f.capture('z', 210000, first, { floor: 2, images: photos('z') })
  for (const id of ['a', 'b']) f.capture(id, 210000, first, { direction: '', images: photos(id) })
  assert.deepEqual(
    f.store.imageWork(first, 4).map((a) => a.url),
    ['a_co.jpg', 'b_co.jpg', 'a_ro.jpg', 'b_ro.jpg'],
  )
  f.store.watch('z', true)
  assert.equal(f.store.imageWork(first, 1)[0].listing_id, 'z')
})

test('opposed plans block a lease match even via another portal, explicit confirmation can override', async (t) => {
  const f = fixture(t)
  for (const id of ['a', 'b', 'c']) f.capture(id, 210000, first, lease)
  for (const [id, side] of [
    ['a', 0],
    ['b', 1],
  ] as const) {
    const bytes = Buffer.alloc(128 * 128, 255)
    for (let i = 0; i < bytes.length; i++) if (Math.floor(i / 8192) === side) bytes[i] = 0
    f.store.upload(
      id,
      'plan',
      'image/png',
      await sharp(bytes, { raw: { width: 128, height: 128, channels: 1 } })
        .png()
        .toBuffer(),
    )
  }
  await f.store.indexPlans()
  assert.notEqual(f.unit('a'), f.unit('b'))
  assert.equal(f.matches().automaticCount, 1)
  assert.equal(f.matches().total, 1)
  const result = f.matches().items[0]
  assert.ok(result.reasons.includes('planConflict'))
  f.store.decide({ a: 'a', b: 'b', state: 'pending', action: 'confirm' })
  assert.equal(f.unit('a'), f.unit('b'))
})

test('a common model photo vetoes near copies and repeated paired units on other floors stay separate', async (t) => {
  const f = fixture(t)
  for (const id of ['a', 'b']) {
    f.capture(id, 210000, id === 'a' ? first : next, { source: 'one-site' })
    for (const seed of [1, 2, 3])
      f.store.upload(id, seed === 1 ? 'plan' : 'photo', 'image/png', await picture(seed))
  }
  await f.store.indexPlans()
  assert.equal(f.unit('a'), f.unit('b'))
  for (const [id, floor] of [
    ['x', 2],
    ['y', 3],
    ['z', 4],
  ] as const) {
    f.capture(id, 210000, first, { floor })
    f.store.upload(id, 'photo', 'image/jpeg', await picture(2, true))
  }
  await f.store.indexPlans()
  assert.notEqual(f.unit('a'), f.unit('b'))
  assert.ok(f.matches().items[0].reasons.includes('photo1'))
  for (const id of ['a', 'b']) f.store.upload(id, 'photo', 'image/png', await picture(4))
  await f.store.indexPlans()
  assert.equal(f.unit('a'), f.unit('b'))
  f.capture('c', 210000, '2024-06-03', { floor: 7, source: 'one-site' })
  f.capture('d', 210000, '2024-06-04', { floor: 7, source: 'one-site' })
  assert.notEqual(f.unit('a'), f.unit('b'))
  assert.ok(f.matches().items[0].reasons.includes('ambiguous'))
})

test('station filters respect walking times on each side of a pair, including secondary stations', (t) => {
  const f = fixture(t)
  f.capture('a', 210000, first, {
    routes: [
      { station: '五反田', line: 'JR山手線', walk: 4 },
      { station: '大崎', line: 'りんかい線', walk: 11 },
    ],
  })
  f.capture('b', 220000, first, { station: '五反田', walk: 4 })
  const result = f.matches('stations=大崎&maxWalk=11')
  assert.equal(result.total, 1)
  assert.deepEqual(result.stations.sort(), ['五反田', '大崎'].sort())
  assert.equal(f.matches('stations=大崎&maxWalk=10').total, 0)
  assert.equal(f.matches('stations=大崎,五反田&maxWalk=4').total, 1)
})
