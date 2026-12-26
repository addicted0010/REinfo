import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import sharp from 'sharp'
import { Store } from './store.ts'
import type { Capture } from './suumo.ts'

const first = '2025-05-01',
  next = '2025-05-02'
const lease = {
  kind: 'rent' as const,
  managementYen: 12000,
  depositYen: 260000,
  keyMoneyYen: 260000,
  direction: null,
  built: null,
  ageYears: 12,
  ageAsOf: first,
}
// A shared block is compatible but cannot prove an exact-address match.
function partialLease(id: string) {
  const address = '東京都港区芝公園' + (id === 'a' ? '3' : id === 'b' ? '3-1' : '3-1-2')
  return { ...lease, address }
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-site-'))
  const store = new Store(root, root)
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  let page = 0
  function capture(id: string, extra: Partial<Capture> = {}, date = first, price?: number) {
    const row: Capture = {
      id,
      source: 'SUUMO',
      kind: 'sale',
      building: '芝公園テスト',
      address: '東京都港区芝公園3',
      station: '芝公園',
      walk: 5,
      area: 62.38,
      layout: '2LDK',
      floor: 6,
      floors: 15,
      direction: '南西',
      built: '2002-05',
      balconyArea: 8.1,
      history: [{ date, yen: price ?? (extra.kind === 'rent' ? 260000 : 70000000) }],
      url: 'https://example.test/' + id,
      ...extra,
    }
    assert.equal(
      store.capture(
        { source: row.source, ward: 'minato', kind: row.kind, day: date, page: ++page, total: page },
        [row],
      )?.seen,
      1,
    )
  }
  const groups = (...ids: string[]) => new Set(ids.map((id) => store.get(id).unitId)).size
  const matches = (query = '') => store.matches(new URLSearchParams('scope=suumo&' + query))
  return { store, capture, groups, matches }
}

test('same-day resale evidence joins multiple SUUMO ads, with independent proof for each pair after repricing', (t) => {
  const { store, capture, groups, matches } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd']) capture(id)
  assert.equal(groups('a', 'b', 'c', 'd'), 1)
  const confirmed = matches('state=confirmed')
  assert.equal(confirmed.total, 3)
  assert.ok(
    confirmed.items.every(
      (item) => item.automatic && item.reasons.includes('salePrice') && item.reasons.includes('balcony'),
    ),
  )
  assert.deepEqual(confirmed.suumo, { ads: 4, units: 1, multi: 1 })
  for (const id of ['a', 'b', 'c', 'd']) capture(id, {}, next, id === 'd' ? 68800000 : 70000000)
  store.rebuildMatches()
  assert.equal(groups('a', 'b', 'c', 'd'), 1)
  assert.equal(store.get('d').history.at(-1)?.yen, 68800000)
  assert.ok(matches('state=confirmed').items.every((i) => i.evidenceDay === first))
  capture('e', { floor: 7 })
  capture('f', { balconyArea: 6.8 })
  capture('g', { floor: null, direction: null })
  assert.equal(groups('a', 'e', 'f', 'g'), 4)
  assert.equal(groups('a', 'b', 'c', 'd'), 1)
  assert.equal(matches('priority=1').total, 0)
  assert.ok(matches().total > 0)
})

test('a new cross-site ad compares to the resolved local group and cannot circumvent an undo', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  for (const id of ['a', 'b', 'c']) capture(id, partialLease(id))
  assert.equal(groups('a', 'b', 'c'), 3)
  assert.equal(matches('priority=1').items[0].members?.length, 3)
  const plan = await picture(1)
  for (const id of ['a', 'b', 'c']) store.upload(id, 'plan', 'image/png', plan)
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c'), 1)
  capture('d', { ...lease, source: 'Other' })
  assert.equal(groups('a', 'b', 'c', 'd'), 1)
  assert.equal(matches('state=confirmed').total, 2)
  assert.equal(store.matches(new URLSearchParams('scope=cross&state=confirmed')).total, 1)
  store.decide({ a: 'a', b: 'b', state: 'confirmed', action: 'undo' })
  store.rebuildMatches()
  assert.equal(groups('a', 'b'), 2)
  assert.ok(matches().items.some((i) => i.reasons.includes('manualReview')))
  store.decide({ a: 'a', b: 'b', state: 'pending', action: 'exclude' })
  store.rebuildMatches()
  assert.equal(groups('a', 'b'), 2)
})

async function picture(seed: number) {
  const data = Buffer.alloc(128 * 128 * 3)
  for (let i = 0; i < data.length; i++) {
    const x = ((i / 24) | 0) % 16,
      y = (i / (384 * 8)) | 0
    data[i] = (x * 71 + y * 23 + x * y * seed * 11 + seed * 37 + (i % 3) * 13) % 256
  }
  return sharp(data, { raw: { width: 128, height: 128, channels: 3 } })
    .png()
    .toBuffer()
}

test('three brokers can share two interior photos, but a reused model on another floor invalidates that proof', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  const [plan, firstPhoto, secondPhoto] = await Promise.all([1, 2, 3].map(picture))
  const unknown = { balconyArea: undefined, direction: null }
  // No shared observation date, so the photos supply independent proof.
  for (const [id, day] of [
    ['a', first],
    ['b', next],
    ['c', '2025-05-03'],
  ]) {
    capture(id, unknown, day)
    store.upload(id, 'plan', 'image/png', plan)
    store.upload(id, 'photo', 'image/png', firstPhoto)
    store.upload(id, 'photo', 'image/png', secondPhoto)
  }
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c'), 1)
  assert.ok(matches('state=confirmed').items.every((item) => item.reasons.includes('photo2')))
  capture('d', { ...unknown, floor: 9 })
  store.upload('d', 'photo', 'image/png', secondPhoto)
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c', 'd'), 4)
  assert.equal(matches().items[0].members?.length, 3)
})

test('matching the exact address overcomes repetition on other floors without merging across floors', (t) => {
  const { capture, groups } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd', 'e']) capture(id, { ...lease, floor: id < 'd' ? 6 : 5 })
  assert.equal(groups('a', 'b', 'c'), 1)
  assert.equal(groups('d', 'e'), 1)
  assert.equal(groups('a', 'd'), 2)
})

test('partial addresses with repeated apartments and an ambiguous facing still prevent bulk inference', async (t) => {
  const { store, capture, groups } = fixture(t)
  for (const id of ['a', 'b', 'c']) capture(id, partialLease(id))
  capture('d', { ...partialLease('a'), floor: 5 })
  capture('e', { ...partialLease('b'), floor: 5 })
  const plan = await picture(1)
  for (const id of ['a', 'b', 'c']) store.upload(id, 'plan', 'image/png', plan)
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c', 'd', 'e'), 5)
  capture('x', { floor: 10, direction: '東' })
  capture('y', { floor: 10, direction: '西' })
  capture('z', { floor: 10, direction: null })
  assert.equal(groups('x', 'y', 'z'), 3)
})

test('an incomplete price match cannot bridge two agencies with conflicting fees', async (t) => {
  const { store, capture, groups } = fixture(t)
  capture('a', lease)
  capture('b', { ...lease, managementYen: undefined })
  capture('c', { ...lease, managementYen: 18000 })
  const plan = await picture(1)
  for (const id of ['a', 'b', 'c']) store.upload(id, 'plan', 'image/png', plan)
  await store.indexPlans()
  assert.equal(groups('a', 'c'), 2)
})

test('moderately similar plans require independent consecutive-day lease evidence and no reuse', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  const ids = ['a', 'b', 'c']
  const plans: Buffer[] = []
  for (const [i, id] of ids.entries()) {
    capture(id, partialLease(id))
    const bytes = Buffer.alloc(32 * 32, 255)
    for (let y = 4; y < 28; y++) bytes.fill(0, 32 * y + 4 + i, 32 * y + 20 + i)
    const plan = await sharp(bytes, { raw: { width: 32, height: 32, channels: 1 } })
      .png()
      .toBuffer()
    plans.push(plan)
    store.upload(id, 'plan', 'image/png', plan)
  }
  await store.indexPlans()
  assert.equal(groups(...ids), 3)
  for (const id of ids) capture(id, { ...partialLease(id), ageAsOf: next }, next)
  assert.equal(groups(...ids), 1)
  assert.ok(matches('state=confirmed').items.every((i) => i.reasons.includes('repeatLease')))
  capture('other', { ...lease, floor: 2 })
  store.upload('other', 'plan', 'image/png', plans[0])
  await store.indexPlans()
  assert.equal(groups(...ids), 3)
})

test('exact SUUMO rental and resale matches need no direction, media, lease charges or total floors', (t) => {
  const { store, capture, groups, matches } = fixture(t)
  for (const kind of ['rent', 'sale'] as const) {
    const sparse = {
      kind,
      direction: null,
      floors: null,
      built: null,
      balconyArea: undefined,
      area: kind === 'rent' ? 57.36 : 50,
    }
    const ids = ['a', 'b', 'c'].map((id) => kind + id)
    capture(ids[0], sparse)
    const firstId = store.get(ids[0]).pageId
    capture(ids[1], { ...sparse, address: '東京都港区芝公園３丁目', layout: '２ＬＤＫ', direction: '東' })
    capture(ids[2], sparse)
    assert.equal(groups(...ids), 1)
    assert.equal(store.get(ids[1]).pageId, firstId)
    for (const id of ids) capture(id, sparse, next, id === ids[0] ? 270000 : 260000)
    store.rebuildMatches()
    assert.equal(groups(...ids), 1)
    assert.equal(store.get(ids[0]).history.at(-1)?.yen, 270000)
  }
  const confirmed = matches('state=confirmed')
  assert.deepEqual(confirmed.suumo, { ads: 6, units: 2, multi: 2 })
  assert.ok(
    confirmed.items.every(
      (i) => i.automatic && i.reasons.includes('exactListing') && i.evidenceDay === first,
    ),
  )
  store.decide({ a: 'renta', b: 'rentb', action: 'undo', state: 'confirmed' })
  store.rebuildMatches()
  assert.equal(groups('renta', 'rentb'), 2)
  store.decide({ a: 'renta', b: 'rentb', action: 'exclude', state: 'pending' })
  store.rebuildMatches()
  assert.equal(groups('renta', 'rentb'), 2)
})

test('equal pricing alone never substitutes for missing specs, a different day or a rounded area', (t) => {
  const { capture, groups } = fixture(t)
  const base = { kind: 'rent' as const, direction: null, built: null, balconyArea: undefined }
  const cases: Partial<Capture>[] = [
    { floor: null },
    { floor: 7 },
    { area: null },
    { area: 62.39 },
    { area: 62.3801 },
    { layout: '' },
    { layout: '2SLDK' },
    { address: '東京都港区芝公園3-1' },
    { address: '東京都品川区芝公園3' },
    { building: '芝公園テスト別館' },
    { kind: 'sale' },
    { source: 'Other' },
    { floors: 16 },
  ]
  for (const [i, diff] of cases.entries()) {
    const building = '芝テスト' + i
    capture('a' + i, { ...base, building })
    capture('b' + i, { ...base, building, ...diff }, first, 260000)
    assert.equal(groups('a' + i, 'b' + i), 2, JSON.stringify(diff))
  }
  capture('x', base)
  capture('y', base, first, 260001)
  capture('z', base, next)
  assert.equal(groups('x', 'y', 'z'), 3)
})

test('an unknown room, missing fee or absent drawing cannot bridge contradictory evidence', async (t) => {
  const { capture, groups, store, matches } = fixture(t)
  const base = { kind: 'rent' as const, direction: null, built: null, balconyArea: undefined }
  for (const [i, [left, right]] of [
    [{ room: '601' }, { room: '602' }],
    [{ room: 'Ｎ２号室' }, { room: 'N3' }],
    [{ room: 'N2' }, { room: 'S2' }],
    [{ managementYen: 5000 }, { managementYen: 6000 }],
    [{ direction: '東' }, { direction: '西' }],
    [{ balconyArea: 4 }, { balconyArea: 8 }],
  ].entries()) {
    const spec = { ...base, building: '芝レジデンス' + i }
    capture('a' + i, { ...spec, ...left })
    capture('b' + i, spec)
    capture('c' + i, { ...spec, ...right })
    assert.equal(groups('a' + i, 'b' + i, 'c' + i), 3)
  }
  for (const id of ['x', 'y', 'z']) capture(id, base)
  assert.equal(groups('x', 'y', 'z'), 1)
  for (const [id, left] of [
    ['x', 0],
    ['z', 16],
  ] as const) {
    const pixels = Buffer.alloc(1024, 255)
    for (let y = 2; y < 30; y++) pixels.fill(0, y * 32 + left, y * 32 + left + 12)
    const drawing = await sharp(pixels, { raw: { width: 32, height: 32, channels: 1 } })
      .png()
      .toBuffer()
    store.upload(id, 'plan', 'image/png', drawing)
  }
  await store.indexPlans()
  assert.equal(groups('x', 'y', 'z'), 3)
  const review = matches('listing=x').items
  assert.ok(review.some((group) => group.links?.some((link) => link.reasons.includes('planConflict'))))
})
