import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { Store } from './store.ts'
import { tokyoDay, archive, expire, PublicReader } from './fetch-public.ts'
import { due } from './schedule.ts'
import { suumoPage, validImage } from './suumo.ts'
import { compress } from './collect.ts'
import { collectionSchema, dailyImageLimit, imageBatchSize } from './collection-schema.ts'
const day = '2025-01-01'
const scope = { source: 'SUUMO', ward: 'shinagawa', kind: 'rent', page: 2, total: 3, day }
const image = 'https://img01.suumo.com/front/gazo/fr/bukken/123/456/987'
const html = `<title>品川区の賃貸</title>
<span class="pagination-current">2</span><div class="pagination-parts"><a href="/chintai/tokyo/sc_shinagawa/?page=3">3</a></div>
<div class="cassetteitem"><div class="cassetteitem_detail-col1">東京都品川区大崎</div>
<div class="cassetteitem_content-title">大崎サンプル</div>
<div class="cassetteitem_detail-col3">12階建</div>
<div class="cassetteitem_detail-text">山手線/大崎駅 歩6分</div>
<table><tr class="js-cassette_link"><td></td><td data-imgs="${image}_co.jpg,${image}_a.jpg,${image}_a.jpg"><img rel="${image}_co.jpg"></td>
<td>5階</td><td><span class="cassetteitem_price--rent">12.35万円</span>管理費1万円</td>
<td><span class="cassetteitem_madori">1LDK</span><span class="cassetteitem_menseki">42.5m²</span></td>
<td><a class="js-cassette_link_href" href="/chintai/jnc_1234/?bc=001"></a></td></tr></table></div>`
function rent() {
  return suumoPage(html, 'shinagawa', 'rent', day, 2)
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-test-'))
  const store = new Store(root, root)
  const db = new DatabaseSync(join(root, 'db/reinfo.sqlite'), { readOnly: true })
  t.after(() => {
    db.close()
    store.close()
    rmSync(root, { recursive: true })
  })
  return { root, store, db }
}
test('Tokyo daily start waits until 08:00 JST and resumes only an interrupted run', () => {
  assert.equal(tokyoDay(new Date('2024-12-31T15:00:00Z')), day)
  assert.equal(due(new Date('2024-12-31T21:15:00Z')), false)
  assert.equal(due(new Date('2024-12-31T22:59:59Z')), false)
  assert.equal(due(new Date('2024-12-31T22:59:59Z'), day, true), false)
  const start = new Date('2024-12-31T23:00:00Z')
  assert.equal(due(start), true)
  assert.equal(due(start, '2024-12-31'), true)
  assert.equal(due(start, day), false)
  assert.equal(due(start, day, true), true)
  assert.equal(due(new Date('2025-01-01T14:59:00Z'), day), false)
  assert.equal(due(new Date('2025-01-01T15:00:00Z'), day), false)
})
test('SUUMO rent groups use a stable ID on later pages and omit the management fee', () => {
  const { rows, total, skipped } = rent()
  assert.equal(total, 3)
  assert.equal(skipped, 0)
  const [r] = rows
  assert.equal(r.id, 'suumo-jnc-1234')
  assert.equal(r.url, 'https://suumo.jp/chintai/jnc_1234/')
  assert.equal(r.history[0].yen, 123500)
  assert.deepEqual([r.floor, r.floors, r.area, r.walk, r.station], [5, 12, 42.5, 6, '大崎'])
  assert.deepEqual(
    r.images?.map((i) => i.kind),
    ['plan', 'photo'],
  )
  assert.throws(() => suumoPage(html, 'shinagawa', 'rent', day, 3), /page number/)
  assert.throws(() => suumoPage(html, 'minato', 'rent', day, 2), /unexpected page/)
})
test('SUUMO resale prices in 億 and 万, floor space and partial dates', () => {
  const detail =
    '<title>港区 中古マンション</title><div class="property_unit"><div class="property_unit-title"><a href="/ms/chuko/tokyo/sc_minato/nc_123/">港サンプル</a></div>' +
    [
      ['販売価格', '1億2,350万円'],
      ['専有面積', '62.14㎡（壁芯）'],
      ['築年月', '2002年3月'],
      ['所在地', '東京都港区芝'],
    ]
      .map(([key, val]) => '<dl><dt>' + key + '</dt><dd>' + val + '</dd></dl>')
      .join('') +
    '</div>'
  const [r] = suumoPage(detail, 'minato', 'sale', day).rows
  assert.deepEqual([r.id, r.area, r.history[0].yen, r.built], ['suumo-nc-123', 62.14, 123500000, '2002-03'])
})
test('checkpoint, lease, error recovery and changed quotes do not overwrite conflicting data', (t) => {
  const { store } = fixture(t)
  assert.equal(store.claim('daily'), true)
  assert.equal(store.claim('daily'), false)
  store.release('daily')
  assert.equal(store.running(), false)
  store.noteError(scope, 'parse failed')
  const [r] = rent().rows
  assert.deepEqual(store.capture(scope, [r]), { added: 1, seen: 1, changed: 0, ignored: 0 })
  assert.equal(store.status().errors.length, 0)
  assert.equal(store.capture(scope, [r]), undefined)
  const conflict = { ...r, history: [{ yen: 121000, date: day }] }
  assert.throws(() => store.capture({ ...scope, page: 3 }, [conflict]), /invalid page/)
  assert.equal(store.done({ ...scope, page: 3 }), undefined)
  const next = '2025-01-02'
  const result = store.capture({ ...scope, day: next }, [{ ...r, history: [{ date: next, yen: 120000 }] }])
  assert.equal(result?.changed, 1)
  assert.deepEqual(store.get(r.id!).history, [
    { date: day, yen: 123500 },
    { date: next, yen: 120000 },
  ])
  assert.equal(store.lastRun(), next)
})
test('media is compressed and globally shared until the last link is removed', async (t) => {
  const { store, db } = fixture(t)
  const [r] = rent().rows
  const other = 'suumo-jnc-2222'
  store.capture(scope, [r, { ...r, id: other, url: 'https://suumo.jp/chintai/jnc_2222/' }])
  const jpg = await sharp({ create: { width: 1800, height: 900, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer()
  const plan = await compress(jpg, true)
  const meta = await sharp(plan).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 1600, 800])
  const [job] = store.imageWork(day, 2)
  assert.equal(job.kind, 'plan')
  store.saveImage(job, day, plan)
  const count = () => db.prepare('select count(*) as n from image_blobs').get()?.n
  assert.equal(count(), 1)
  for (const id of [r.id!, other]) {
    const media = store.get(id).media
    assert.equal(media.length, 1)
    assert.equal(count(), 1)
    assert.deepEqual(Buffer.from(store.media(id, media[0].id).content), plan)
    store.removeMedia(id, media[0].id)
  }
  assert.equal(count(), 0)
})
test('raw HTML is source-limited and expires after 30 days', (t) => {
  const { root } = fixture(t)
  archive(root, scope, html)
  archive(root, { ...scope, source: '三井のリハウス' }, html)
  const file = join(root, 'raw', day, 'SUUMO-shinagawa-rent-2.html.gz')
  assert.equal(existsSync(join(root, 'raw', day, '三井のリハウス-shinagawa-rent-2.html.gz')), false)
  expire(root, '2025-01-30')
  assert.equal(gunzipSync(readFileSync(file)).toString(), html)
  expire(root, '2025-01-31')
  assert.equal(existsSync(file), false)
})
test('block unexpected hosts and honor a source pause before connecting', async (t) => {
  const { store } = fixture(t)
  const reader = new PublicReader(store)
  assert.equal(validImage(image + '_co.jpg'), true)
  assert.equal(validImage(image + '_co.jpg?bad=1'), false)
  await assert.rejects(reader.read('https://localhost/'), /unsupported/)
  store.pause('suumo.jp', 'HTTP 403', Number.MAX_SAFE_INTEGER)
  await assert.rejects(reader.text('https://suumo.jp/'), /paused: HTTP 403/)
})

test('daily image budget resumes from the stored count and limits the final batch', () => {
  assert.equal(dailyImageLimit, 6000)
  assert.equal(imageBatchSize(4500), 60)
  assert.equal(imageBatchSize(5997), 3)
  assert.equal(imageBatchSize(6000), 0)
  assert.equal(imageBatchSize(6002), 0)
})

test('image intake counts new slots only and separates deferred retries from terminal outcomes', async (t) => {
  const { store, root } = fixture(t)
  const [r] = rent().rows
  store.capture(scope, [r])
  const [plan, photo] = store.imageWork(day, 2)
  store.failImage(plan, day, false)
  store.failImage(photo, day, true)
  assert.deepEqual(store.status().media.daily, {
    day,
    limit: 6000,
    initial: true,
    added: 2,
    attempted: 2,
    saved: 0,
    failed: 1,
    delta: 1,
  })
  assert.equal(store.imageWork(day, 5).length, 0)
  const second = new Store(root, root)
  try {
    assert.equal(second.tried(day), 2)
    assert.equal(second.status().media.daily.added, 2)
  } finally {
    second.close()
  }
  const next = '2025-01-02'
  store.capture({ ...scope, day: next }, [{ ...r, history: [{ date: next, yen: 123500 }] }])
  const bytes = await sharp({ create: { width: 200, height: 100, channels: 3, background: 'green' } })
    .webp()
    .toBuffer()
  store.saveImage(plan, next, bytes)
  assert.deepEqual(store.status().media.daily, {
    day: next,
    limit: 6000,
    initial: false,
    added: 0,
    attempted: 1,
    saved: 1,
    failed: 0,
    delta: -1,
  })
  assert.equal(store.tried(next), 1)
  assert.equal(store.imageWork(next, 5).length, 0)
})

test('first-day upgrade reconstructs the original queue, including already attempted jobs, once', (t) => {
  const { store, root } = fixture(t)
  store.capture(scope, rent().rows)
  store.failImage(store.imageWork(day, 1)[0], day, true)
  const db = new DatabaseSync(join(root, 'db/reinfo.sqlite'))
  try {
    db.exec('DROP TABLE image_intake')
    collectionSchema(db)
    collectionSchema(db)
    assert.deepEqual(store.status().media.daily, {
      day,
      limit: 6000,
      initial: true,
      added: 2,
      attempted: 1,
      failed: 1,
      saved: 0,
      delta: 1,
    })
  } finally {
    db.close()
  }
})

for (const [code, retry, minSeconds] of [
  [503, 3600, 3600],
  [429, 1, 86400],
  [429, 172800, 172800],
  [403, 0, 86400],
]) {
  test(`HTTP ${code} with Retry-After ${retry} persists the pause across readers without another request`, async (t) => {
    const { store, db } = fixture(t)
    const start = Date.now()
    const request = t.mock.method(
      globalThis,
      'fetch',
      async () => new Response('busy', { status: code, headers: { 'retry-after': String(retry) } }),
    )
    await assert.rejects(new PublicReader(store).read(image + '_co.jpg', true), new RegExp('HTTP ' + code))
    await assert.rejects(new PublicReader(store).read(image + '_co.jpg', true), /paused/)
    assert.equal(request.mock.callCount(), 1)
    const until = Number(
      db.prepare('SELECT until_ms FROM site_pause WHERE host=?').get('img01.suumo.com')?.until_ms,
    )
    assert.ok(until >= start + minSeconds * 1000)
    if (code === 403) assert.equal(until, Number.MAX_SAFE_INTEGER)
  })
}

test('a redirected listing never follows the building link or retries it as a network failure', async (t) => {
  const { store } = fixture(t)
  let time = Date.now()
  t.mock.method(Date, 'now', () => (time += 25000))
  const request = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(init.redirect, 'manual')
    return url.pathname === '/robots.txt'
      ? new Response('User-agent: *\nAllow: /')
      : Response.redirect('https://suumo.jp/library/', 301)
  })
  await assert.rejects(
    new PublicReader(store).text('https://suumo.jp/ms/chuko/tokyo/sc_minato/nc_123/'),
    /redirected/,
  )
  assert.equal(request.mock.callCount(), 2)
})

test('a verification page on the image host pauses downloads even if status is 200', async (t) => {
  const { store } = fixture(t)
  let time = Date.now()
  t.mock.method(Date, 'now', () => (time += 8000))
  const request = t.mock.method(globalThis, 'fetch', async (url: URL) =>
    url.pathname === '/robots.txt'
      ? new Response('User-agent: *\nAllow: /')
      : new Response('<html>verification</html>', { headers: { 'content-type': 'text/html' } }),
  )
  const reader = new PublicReader(store)
  await assert.rejects(reader.read(image + '_co.jpg', true), /verification required/)
  await assert.rejects(reader.read(image + '_a.jpg', true), /paused/)
  assert.equal(request.mock.callCount(), 2)
})

test('historical SUUMO age and walking information supplements only matching daily ads and is idempotent', (t) => {
  const { store } = fixture(t)
  const [{ routes: _, ...original }] = rent().rows
  store.capture(scope, [original])
  const revised = { ...original, ageYears: 8, ageAsOf: day, station: '目黒', walk: 4 }
  assert.equal(
    store.backfillSuumo(day, [
      { ...revised, area: 88 },
      { ...revised, address: '別の住所' },
      { ...revised, history: [{ date: day, yen: 80000 }] },
      { ...revised, source: 'Other' },
    ]),
    0,
  )
  assert.equal(store.backfillSuumo(day, [revised]), 1)
  assert.equal(store.backfillSuumo(day, [revised]), 0)
  const second = '2025-01-02'
  store.capture({ ...scope, day: second }, [
    {
      ...revised,
      history: [{ date: second, yen: 120000 }],
      ageYears: 9,
      ageAsOf: second,
      walk: 7,
      station: '大崎',
    },
  ])
  const l = store.get(original.id!)
  assert.deepEqual([l.ageYears, l.ageAsOf, l.built, l.station, l.walk], [9, second, null, '目黒', 4])
  assert.equal(store.backfillSuumo(day, [revised]), 0)
  assert.deepEqual(l.history, [...original.history, { date: second, yen: 120000 }])
})

test('legacy ads gain all verified routes and newer daily transport supersedes older archives', (t) => {
  const { store } = fixture(t)
  const [{ routes: _, ...original }] = rent().rows
  const id = original.id!
  store.capture(scope, [original])
  const archived = {
    ...original,
    routes: [
      { station: '大崎', line: '山手線', walk: 6 },
      { station: '五反田', line: '都営浅草線', walk: 12 },
    ],
  }
  assert.equal(store.backfillSuumo(day, [{ ...archived, address: '別の住所' }]), 0)
  assert.equal(store.backfillSuumo(day, [archived]), 1)
  assert.equal(store.backfillSuumo(day, [archived]), 0)
  assert.deepEqual(store.list(id, true)[0].routes, archived.routes)
  const sameDay = {
    ...original,
    routes: [
      { station: '大崎', line: '山手線', walk: 4 },
      { station: '品川', line: '山手線', walk: 15 },
    ],
  }
  assert.equal(store.backfillSuumo(day, [sameDay, archived]), 1)
  assert.deepEqual(store.get(id).routes, [sameDay.routes[0], archived.routes[1], sameDay.routes[1]])
  assert.equal(store.get(id).walk, 4)
  assert.equal(store.backfillSuumo(day, [archived, sameDay]), 0)
  const later = '2025-01-03'
  const routes = [{ station: '五反田', line: 'JR山手線', walk: 9 }]
  const history = [{ date: later, yen: 120000 }]
  store.capture({ ...scope, day: later }, [{ ...original, routes, history }])
  assert.equal(store.backfillSuumo(day, [archived]), 0)
  const l = store.get(id)
  assert.deepEqual([l.station, l.walk, l.routes], ['五反田', 9, routes])
  assert.deepEqual(l.history, [...original.history, ...history])
})
