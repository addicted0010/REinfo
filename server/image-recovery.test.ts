import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import sharp from 'sharp'
import { run } from './collect.ts'
import { tokyoDay } from './fetch-public.ts'
import { Store } from './store.ts'

const host = 'img01.suumo.com'
const hour = 3_600_000

function maintenance(retryAfter?: string) {
  const headers = new Headers({ Location: '/maintenance/index.html' })
  if (retryAfter) headers.set('Retry-After', retryAfter)
  return new Response(null, { status: 302, headers })
}

function fixture(
  t: TestContext,
  reply: (attempt: number) => Response,
  start = '08:00',
  firstRobots?: Response,
) {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-recovery-'))
  const store = new Store(root, root)
  const exitCode = process.exitCode
  t.after(() => {
    process.exitCode = exitCode
    store.close()
    rmSync(root, { recursive: true })
  })
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T' + start + ':00+09:00') })
  t.mock.method(timers, 'setTimeout', async (ms: number) => t.mock.timers.tick(ms))
  t.mock.method(console, 'log', () => {})
  const requests: { url: string; at: number }[] = []
  const robots: number[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/robots.txt') {
      robots.push(Date.now())
      if (robots.length === 1 && firstRobots) return firstRobots
      return new Response('User-agent: *\nAllow: /')
    }
    requests.push({ url: url.href, at: Date.now() })
    return reply(requests.length)
  })

  // Both ward lists have finished. Leave two distinct jobs competing for one slot.
  const day = tokyoDay()
  store.saveSettings({
    ...store.settings(),
    suumoSale: false,
    suumoCondo: false,
    suumoHouse: false,
    towers: false,
    rehouse: false,
    detailLimit: 0,
    imageLimit: 1,
  })
  for (const ward of ['shinagawa', 'minato']) {
    const n = ward === 'shinagawa' ? '123' : '456'
    store.capture({ source: 'SUUMO', ward, kind: 'rent', page: 1, total: 1, day }, [
      {
        source: 'SUUMO',
        kind: 'rent',
        id: 'suumo-jnc-' + n,
        url: 'https://suumo.jp/chintai/jnc_' + n + '/',
        building: 'テスト' + n,
        address: ward === 'shinagawa' ? '東京都品川区大崎1' : '東京都港区芝2',
        station: '',
        walk: null,
        floor: 4,
        floors: 10,
        area: 35,
        layout: '1LDK',
        built: null,
        direction: null,
        history: [{ date: day, yen: 125000 }],
        images: [{ kind: 'plan', url: 'https://' + host + '/front/gazo/fr/bukken/123/456/' + n + '_co.jpg' }],
      },
    ])
  }
  return { store, requests, robots, day, collect: () => run(root, root) }
}

test('image recovery respects a longer Retry-After, then fills only the remaining daily quota', async (t) => {
  const jpeg = await sharp({ create: { width: 90, height: 60, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer()
  const { store, requests, collect, day } = fixture(t, (attempt) =>
    attempt === 1 ? maintenance('5400') : new Response(new Uint8Array(jpeg)),
  )
  await collect()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].url, requests[0].url)
  assert.ok(requests[1].at - requests[0].at >= 1.5 * hour)
  const { media, errors, pauses } = store.status()
  assert.deepEqual([media.daily.attempted, media.daily.saved, media.daily.failed], [1, 1, 0])
  assert.equal(store.imageWork(day, 10).length, 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(pauses, [])
})

test('maintenance waits one then two hours and stops even if the worker restarts that day', async (t) => {
  const { store, requests, collect, day } = fixture(t, () => maintenance())
  await collect()
  assert.equal(requests.length, 3)
  assert.ok(requests[1].at - requests[0].at >= hour)
  assert.ok(requests[2].at - requests[1].at >= 2 * hour)
  assert.equal(store.tried(day), 0)
  assert.equal(store.imageWork(day, 10).length, 2)
  assert.equal(store.running(), false)
  t.mock.timers.tick(6 * hour)
  assert.equal(tokyoDay(), day)
  await collect()
  assert.equal(requests.length, 3)
  assert.equal(store.tried(day), 0)
})

test('a maintenance pause extending into the next Tokyo day never starts another request', async (t) => {
  const { store, requests, collect, day } = fixture(t, () => maintenance(), '23:30')
  await collect()
  assert.equal(requests.length, 1)
  assert.equal(store.tried(day), 0)
  assert.equal(store.running(), false)
})

test('a restarted worker honors a persisted maintenance deadline before reading an image', async (t) => {
  const { store, collect, requests } = fixture(t, () => new Response(null, { status: 404 }))
  const deadline = Date.now() + hour
  store.pause(host, 'maintenance', deadline)
  assert.deepEqual(store.status().pauses, [{ host, reason: 'maintenance', until: deadline }])
  await collect()
  assert.deepEqual(store.status().pauses, [])
  assert.equal(requests.length, 1)
  assert.ok(requests[0].at >= deadline)
})

test('maintenance while checking robots delays the policy check and shares the image retry limit', async (t) => {
  const { store, requests, robots, collect, day } = fixture(t, () => maintenance(), '08:00', maintenance())
  await collect()
  assert.equal(robots.length, 2)
  assert.ok(robots[1] - robots[0] >= hour)
  assert.equal(requests.length, 2)
  assert.ok(requests[0].at - robots[1] >= store.settings().imageSeconds * 1000)
  assert.ok(requests[1].at - requests[0].at >= 2 * hour)
  assert.equal(store.tried(day), 0)
})

test('a Tokyo midnight crossed during host pacing does not charge either daily budget', async (t) => {
  const { store, requests, collect, day } = fixture(t, () => maintenance(), '23:59')
  t.mock.timers.tick(58_000)
  await collect()
  assert.equal(requests.length, 0)
  assert.equal(store.tried(day), 0)
  assert.equal(store.tried('2027-01-01'), 0)
})

for (const status of [403, 429, 'verification'] as const) {
  test('image recovery does not retry ' + status, async (t) => {
    const { store, requests, collect } = fixture(t, () =>
      status === 'verification'
        ? new Response(null, { status: 302, headers: { Location: '/captcha/' } })
        : new Response(null, { status }),
    )
    await collect()
    assert.equal(requests.length, 1)
    assert.equal(store.paused(host), status === 'verification' ? 'verification required' : 'HTTP ' + status)
  })
}
