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
  for (const id of ['a', 'b', 'c']) capture(id, lease)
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
  for (const id of ['a', 'b', 'c']) {
    capture(id, unknown)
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

test('equal terms with repeated apartments, missing evidence or opposed orientations do not trigger bulk inference', async (t) => {
  const { store, capture, groups } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd', 'e']) capture(id, { ...lease, floor: id < 'd' ? 6 : 5 })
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
    capture(id, lease)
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
  for (const id of ids) capture(id, { ...lease, ageAsOf: next }, next)
  assert.equal(groups(...ids), 1)
  assert.ok(matches('state=confirmed').items.every((i) => i.reasons.includes('repeatLease')))
  capture('other', { ...lease, floor: 2 })
  store.upload('other', 'plan', 'image/png', plans[0])
  await store.indexPlans()
  assert.equal(groups(...ids), 3)
})
