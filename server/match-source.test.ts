import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
// Different agencies publish different amounts of the same address.
function partialLease(id: string) {
  const address = '東京都港区芝公園' + (id === 'a' ? '3' : id === 'b' ? '3-1' : '3-1-2')
  return { ...lease, address }
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-site-'))
  let store = new Store(root, root)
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
  return {
    get store() {
      return store
    },
    restart() {
      store.close()
      store = new Store(root, root)
      store.rebuildMatches()
    },
    capture,
    groups,
    matches,
  }
}

test('same-day resale evidence joins multiple SUUMO ads, with independent proof for each pair after repricing', (t) => {
  const { store, capture, groups, matches } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd']) capture(id)
  assert.equal(groups('a', 'b', 'c', 'd'), 1)
  const confirmed = matches('state=confirmed')
  assert.equal(confirmed.total, 3)
  assert.ok(
    confirmed.items.every(
      (item) => item.automatic && item.reasons.includes('salePrice') && item.reasons.includes('exactListing'),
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
  assert.equal(groups('a', 'e', 'g'), 3)
  assert.equal(groups('a', 'b', 'c', 'd', 'f'), 1)
  assert.equal(matches('priority=1').total, 0)
  assert.ok(matches().total > 0)
})

test('a new cross-site ad compares to the resolved local group and cannot circumvent an undo', (t) => {
  const { store, capture, groups, matches } = fixture(t)
  for (const id of ['a', 'b', 'c']) capture(id, lease)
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

test('a shared drawing and two interior photos cannot make up for missing same-day prices', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  const [plan, firstPhoto, secondPhoto] = await Promise.all([1, 2, 3].map(picture))
  const unknown = { balconyArea: undefined, direction: null }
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
  assert.equal(groups('a', 'b', 'c'), 3)
  assert.equal(matches('state=confirmed').total, 0)
  capture('d', { ...unknown, floor: 9 })
  store.upload('d', 'photo', 'image/png', secondPhoto)
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c', 'd'), 4)
})

test('matching the exact address overcomes repetition on other floors without merging across floors', (t) => {
  const { capture, groups } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd', 'e']) capture(id, { ...lease, floor: id < 'd' ? 6 : 5 })
  assert.equal(groups('a', 'b', 'c'), 1)
  assert.equal(groups('d', 'e'), 1)
  assert.equal(groups('a', 'd'), 2)
})

test('compatible address prefixes merge on each floor, regardless of plans or facing', async (t) => {
  const { store, capture, groups } = fixture(t)
  for (const id of ['a', 'b', 'c']) capture(id, partialLease(id))
  capture('d', { ...partialLease('a'), floor: 5 })
  capture('e', { ...partialLease('b'), floor: 5 })
  assert.equal(groups('a', 'b', 'c'), 1)
  assert.equal(groups('d', 'e'), 1)
  const plan = await picture(1)
  for (const id of ['a', 'b', 'c']) store.upload(id, 'plan', 'image/png', plan)
  await store.indexPlans()
  assert.equal(groups('a', 'b', 'c', 'd', 'e'), 2)
  capture('x', { floor: 10, direction: '東' })
  capture('y', { floor: 10, direction: '西' })
  capture('z', { floor: 10, direction: null })
  assert.equal(groups('x', 'y', 'z'), 1)
})

test('a normalized building name can match blank addresses, missing numbers or a longer prefix', (t) => {
  const f = fixture(t)
  const addresses = [
    '東京都港区芝公園三丁目１番２号',
    '港区芝公園3-1',
    '港区芝公園3',
    '港区芝公園',
    '港区',
    '',
    '',
  ]
  for (const kind of ['rent', 'sale'] as const) {
    const ids = addresses.map((address, i) => {
      const id = kind + i
      const building = i % 2 ? '芝公園・テスト Ａ棟' : '芝公園テストA棟'
      f.capture(id, { kind, address, building })
      return id
    })
    assert.equal(f.groups(...ids), 1)
    f.restart()
    assert.equal(f.groups(...ids), 1)
  }
  // Suppressing the address cannot turn a generic title into a building ID.
  for (const id of ['x', 'y']) f.capture(id, { building: '建物名非公開', address: '' })
  assert.equal(f.groups('x', 'y'), 2)
  assert.deepEqual(f.matches('state=confirmed').suumo, { ads: 14, units: 2, multi: 2 })
})

test('an incomplete address cannot bridge incompatible wards, towns or street numbers', (t) => {
  const f = fixture(t)
  const left = '東京都港区芝公園3-1-2'
  for (const [i, [short, right]] of [
    ['', '東京都品川区芝公園3-1-2'],
    ['東京都港区', '東京都港区芝浦3-1-2'],
    ['東京都港区芝公園', '東京都港区芝公園31-1-2'],
    ['東京都港区芝公園3', '東京都港区芝公園3-2-2'],
    ['東京都港区芝公園3-1', '東京都港区芝公園3-1-9'],
  ].entries()) {
    const building = '芝公園コート' + i
    f.capture('a' + i, { building, address: left })
    f.capture('b' + i, { building, address: short })
    assert.equal(f.groups('a' + i, 'b' + i), 1)
    f.capture('c' + i, { building, address: right })
    assert.equal(f.groups('a' + i, 'b' + i, 'c' + i), 3)
  }
  f.restart()
  assert.equal(f.matches('state=confirmed').total, 0)
})

test('only the advertised price matters when agency charges are missing or inconsistent', (t) => {
  const { capture, groups } = fixture(t)
  capture('a', lease)
  capture('b', { ...lease, managementYen: undefined })
  capture('c', { ...lease, managementYen: 18000, depositYen: 0, keyMoneyYen: 0 })
  assert.equal(groups('a', 'b', 'c'), 1)
  capture('d', { ...lease, managementYen: 13000 }, first, 259000)
  assert.equal(groups('a', 'd'), 2)
})

test('similar plans and repeated equal lease quotes cannot bridge contradictory addresses', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  const ids = ['a', 'b', 'c']
  const addresses = ['東京都港区芝公園3-1-2', '東京都港区芝公園3', '東京都港区芝公園3-1-3']
  const plans: Buffer[] = []
  for (const [i, id] of ids.entries()) {
    capture(id, { ...lease, address: addresses[i] })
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
  for (const [i, id] of ids.entries()) capture(id, { ...lease, address: addresses[i], ageAsOf: next }, next)
  assert.equal(groups(...ids), 3)
  assert.equal(matches('state=confirmed').total, 0)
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
    { address: '東京都港区芝公園31' },
    { address: '東京都港区芝浦3' },
    { address: '東京都品川区芝公園3' },
    { building: '芝公園テスト別館' },
    { kind: 'sale' },
    { source: 'Other' },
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

test('a missing room number never bridges two different known rooms', (t) => {
  const { capture, groups } = fixture(t)
  const base = { kind: 'rent' as const, direction: null, built: null, balconyArea: undefined }
  for (const [i, [left, right]] of [
    [{ room: '601' }, { room: '602' }],
    [{ room: 'Ｎ２号室' }, { room: 'N3' }],
    [{ room: 'N2' }, { room: 'S2' }],
  ].entries()) {
    const spec = { ...base, building: '芝レジデンス' + i }
    capture('a' + i, { ...spec, ...left })
    capture('b' + i, spec)
    assert.equal(groups('a' + i, 'b' + i), 1)
    capture('c' + i, { ...spec, ...right })
    assert.equal(groups('a' + i, 'b' + i, 'c' + i), 3)
  }
  capture('n', { ...base, room: 'Ｎ２号室' })
  capture('other', { ...base, room: 'N3' })
  capture('same', { ...base, room: 'N-2' })
  assert.equal(groups('n', 'same'), 1)
  assert.equal(groups('n', 'other'), 2)
})

test('layout, direction, balconies, storey count and construction date are not required for exact rentals or sales', (t) => {
  const { capture, groups, matches } = fixture(t)
  for (const kind of ['rent', 'sale'] as const) {
    const ids = ['a', 'b', 'c'].map((id) => kind + id)
    capture(ids[0], { kind })
    capture(ids[1], { kind, layout: '', direction: null, built: null })
    capture(ids[2], {
      kind,
      layout: '2SLDK',
      direction: '北',
      balconyArea: 5.2,
      floors: 17,
      built: '2004-09',
    })
    assert.equal(groups(...ids), 1)
  }
  assert.equal(matches('state=confirmed&method=auto').total, 4)
})

// An asymmetric footprint with interior walls, openings and a bathroom. A
// rotation preserves it, whereas a reflection swaps the handedness.
function drawing() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
    <rect width="128" height="128" fill="white"/>
    <g fill="none" stroke="black" stroke-width="4">
      <path d="M12 8H77V32H115V119H37V91H12Z M77 32V54H53 M37 91H57V72H98V119"/>
      <path d="M12 37H43V8 M12 56H30V37 M37 91V73H12 M77 54H94V32"/>
      <rect x="19" y="14" width="17" height="16"/>
      <path d="M72 119V97H98 M82 97V85H98 M37 105H53V119"/>
    </g></svg>`
  return sharp(Buffer.from(svg)).png()
}

// Signature indexing and registration can run on separate worker passes.
async function indexDrawings(store: Store) {
  for (let i = 0; i < 5; i++) if (!(await store.indexPlans())) return
  assert.fail('Image comparison queue did not drain')
}

test('a rotation or unrelated illustration cannot block or undo an exact match', async (t) => {
  const { capture, groups, store, matches } = fixture(t)
  for (const [id, image] of [
    ['a', await drawing().toBuffer()],
    ['b', await drawing().rotate(90).toBuffer()],
    ['c', await picture(1)],
  ] as const) {
    capture(id, lease)
    store.upload(id, 'plan', 'image/png', image)
  }
  await indexDrawings(store)
  assert.equal(groups('a', 'b', 'c'), 1)
  const merged = matches('state=confirmed')
  assert.equal(merged.total, 2)
  assert.ok(merged.items.every((i) => i.automatic && i.reasons.includes('exactListing')))
  assert.equal(matches('priority=1').total, 0)
})

test('checking two later drawings preserves the original price evidence of a repriced third ad', async (t) => {
  const f = fixture(t)
  const ids = ['a', 'b', 'c']
  for (const id of ids) f.capture(id)
  for (const id of ids) f.capture(id, {}, next, id === 'b' ? 75000000 : 70000000)
  assert.equal(f.groups(...ids), 1)
  // The A/C check may temporarily hold A/B and B/C. Neither may lose
  // its original comparison date while B has a different asking price.
  f.store.upload('a', 'plan', 'image/png', await drawing().toBuffer())
  await indexDrawings(f.store)
  f.store.upload('c', 'plan', 'image/png', await drawing().rotate(90).toBuffer())
  await indexDrawings(f.store)
  f.restart()
  assert.equal(f.groups(...ids), 1)
  const merged = f.matches('state=confirmed')
  assert.equal(merged.total, 2)
  assert.ok(merged.items.every((i) => i.automatic && i.evidenceDay === first))
  assert.equal(f.store.get('b').history.at(-1)?.yen, 75000000)
})

test('registration detects a reflection even with asymmetric margins', async (t) => {
  if (!existsSync(join(import.meta.dirname, '../.local/vision/bin/python'))) {
    t.skip('Optional plan registration worker is unavailable')
    return
  }
  const f = fixture(t)
  f.capture('a', lease)
  f.capture('b', lease)
  const reflected = await drawing()
    .flop()
    .extend({ top: 8, bottom: 14, left: 20, right: 12, background: '#fff' })
    .toBuffer()
  f.store.upload('a', 'plan', 'image/png', await drawing().toBuffer())
  f.store.upload('b', 'plan', 'image/png', reflected)
  await indexDrawings(f.store)
  assert.equal(f.groups('a', 'b'), 2)
  assert.ok(f.matches('priority=1').items[0].reasons.includes('mirrorPlan'))
  f.restart()
  assert.equal(await f.store.indexPlans(), 0)
  assert.equal(f.groups('a', 'b'), 2)
})

test('late mirror evidence after repricing stays reviewable and respects manual decisions across restarts', async (t) => {
  const f = fixture(t)
  const changed = { ...partialLease('c'), layout: '3LDK', direction: '北', managementYen: 9000 }
  f.capture('a', { ...lease, direction: '南' })
  f.capture('b', changed)
  assert.equal(f.groups('a', 'b'), 1)
  const page = f.store.get('a').pageId
  f.capture('a', { ...lease, direction: '南' }, next, 255000)
  f.capture('b', changed, next)
  f.store.upload('a', 'plan', 'image/png', await drawing().toBuffer())
  await indexDrawings(f.store)
  assert.equal(f.groups('a', 'b'), 1)
  f.store.upload('b', 'plan', 'image/png', await drawing().flop().toBuffer())
  await indexDrawings(f.store)
  assert.equal(f.groups('a', 'b'), 2)
  f.restart()
  const review = f.matches('priority=1')
  assert.equal(review.total, 1)
  assert.equal(review.evidence?.mirrorPlan, 1)
  assert.ok(review.items[0].reasons.includes('mirrorPlan'))
  assert.equal(review.items[0].evidenceDay, first)
  const pair = { a: 'a', b: 'b' }
  f.store.decide({ ...pair, action: 'confirm', state: 'pending' })
  f.restart()
  assert.equal(f.groups('a', 'b'), 1)
  assert.equal(f.matches('state=confirmed&method=manual').total, 1)
  assert.equal(f.store.get('b').pageId, page)
  assert.equal(f.store.get('a').history.at(-1)?.yen, 255000)
  f.store.decide({ ...pair, action: 'undo', state: 'confirmed' })
  f.restart()
  assert.equal(f.groups('a', 'b'), 2)
  assert.ok(f.matches('priority=1').items[0].reasons.includes('manualReview'))
  f.store.decide({ ...pair, action: 'exclude', state: 'pending' })
  f.restart()
  assert.equal(f.groups('a', 'b'), 2)
  assert.equal(f.matches('state=excluded').total, 1)
})

test('ads without drawings cannot bridge a mirror pair or lose the link between them', async (t) => {
  const { store, capture, groups, matches } = fixture(t)
  const ids = ['a', 'b', 'c', 'd']
  for (const id of ids) capture(id)
  for (const id of ids) capture(id, {}, next, id === 'b' ? 75000000 : 70000000)
  assert.equal(groups(...ids), 1)
  store.upload('a', 'plan', 'image/png', await drawing().toBuffer())
  store.upload('c', 'plan', 'image/png', await drawing().flop().toBuffer())
  await indexDrawings(store)
  store.rebuildMatches()
  assert.equal(groups(...ids), 4)
  const review = matches('priority=1')
  assert.equal(review.evidence?.mirrorPlan, 1)
  const links = review.items[0].links
  assert.ok(links, 'all four advertisements should remain in the same review group')
  assert.equal(links.length, 6)
  assert.ok(links.every((l) => l.evidenceDay === first))
  assert.ok(links.find((l) => l.a === 'a' && l.b === 'c')?.reasons.includes('mirrorPlan'))
  assert.equal(links.filter((l) => l.reasons.includes('mirrorPeer')).length, 5)
})

test('mirror filter keeps whole groups, filters before paging and drops a resolved pair', async (t) => {
  const { store, capture, matches } = fixture(t)
  for (const id of ['a', 'b', 'c']) capture(id, { building: '東レジデンス' })
  for (const id of ['d', 'e']) capture(id, { building: '西レジデンス' })
  for (const id of ['f', 'g']) capture(id, { floor: null })
  const left = await drawing().toBuffer(),
    right = await drawing().flop().toBuffer()
  for (const id of ['a', 'd']) store.upload(id, 'plan', 'image/png', left)
  for (const id of ['c', 'e']) store.upload(id, 'plan', 'image/png', right)
  await indexDrawings(store)
  const filtered = matches('priority=mirror&listing=b')
  assert.equal(filtered.total, 1)
  assert.equal(filtered.items[0].members?.length, 3)
  assert.ok(filtered.items[0].links?.some((l) => l.reasons.includes('mirrorPlan')))
  const firstPage = matches('priority=mirror&limit=1')
  assert.equal(firstPage.evidence?.mirrorPlan, 2)
  assert.equal(firstPage.total, 2)
  assert.equal(firstPage.items.length, 1)
  assert.ok(firstPage.counts.pending > firstPage.total)
  assert.notDeepEqual(firstPage.items, matches('priority=mirror&limit=1&offset=1').items)
  assert.equal(matches('priority=mirror&limit=1&offset=2').items.length, 0)
  store.decide({ a: 'd', b: 'e', action: 'exclude', state: 'pending' })
  store.rebuildMatches()
  assert.equal(matches('priority=mirror').total, 1)
  assert.equal(matches('priority=mirror&listing=e').total, 0)
})
