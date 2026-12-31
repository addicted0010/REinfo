import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { BrowserContext, Response } from 'playwright-core'
import { searchMaps } from '../scripts/map-browser.ts'
import { searchRate } from '../scripts/map_search_rate.ts'

const name = '架空ハイツ'
const place = 'https://www.google.com/maps/place/Example/data=!3d35.6!4d139.7'
const results = 'https://www.google.com/maps/search/Example'
const panel = {
  title: name, category: '集合住宅', address: '東京都品川区大崎1丁目2-3', url: place,
  empty: false, denied: false, entries: [] as { url: string; title: string }[],
}

// No network, browser installation, project queue or live rate database.
function fixture(t: TestContext, read: () => Partial<typeof panel>, code = 200, retry?: string) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const rate = searchRate(db)
  const navigations: string[] = []
  let closed = 0
  const context = {
    async newPage() {
      let notify: (r: Response) => void
      let url = ''
      return {
        on(_type: string, send: typeof notify) { notify = send },
        async goto(dest: string) {
          navigations.push(dest)
          if (!code) throw Error('navigation failed')
          const response = {
            ok: () => code === 200, status: () => code, headers: () => ({ 'retry-after': retry }),
            request: () => ({ isNavigationRequest: () => true }),
          }
          notify(response as unknown as Response)
          return response
        },
        async evaluate() {
          const view = { ...panel, ...read() }
          url = view.url
          return view
        },
        url: () => url,
        async close() { closed++ },
      }
    },
  } as unknown as BrowserContext
  return { db, rate, navigations, search: (query = name) => searchMaps(context, rate, query), closed: () => closed }
}

test('accepts only public search terms and Google place links as navigation targets', async (t) => {
  const f = fixture(t, () => ({}))
  for (const bad of [
    '', 'javascript:alert(1)', 'https://www.google.com.evil.invalid/maps/place/example',
    'https://www.google.com@evil.invalid/maps/place/example', 'https://www.google.com/maps/place/../search/a',
    'http://www.google.com/maps/place/a', 'https://example.org/maps/place/a', results,
  ]) assert.equal((await f.search(bad)).status, 'error')
  assert.equal(f.rate.status().attempts, 0)
  assert.deepEqual(f.navigations, [])
})

test('waits for the rendered result and returns all list candidates including duplicate titles', async (t) => {
  let reads = 0
  const direct = fixture(t, () => ++reads === 1 ? { title: 'Loading', url: results } : panel)
  const slug = encodeURIComponent('〒141-0000 東京都品川区大崎１丁目２−３ ' + name)
  const prefixed = fixture(t, () => ({ url: place.replace('Example', slug), address: '', category: '' }))
  const entries = [{ title: name, url: place }, { title: name, url: place + '1' }]
  const list = fixture(t, () => ({ url: results, entries }))
  const empty = fixture(t, () => ({ url: results, empty: true }))
  const [a, b, c, d] = await Promise.all([direct.search(place), list.search(), empty.search(), prefixed.search()])
  assert.deepEqual(a, { status: 'place', place: { url: place, title: name, category: panel.category, address: panel.address } })
  assert.deepEqual(b, { status: 'list', entries })
  assert.deepEqual(c, { status: 'none' })
  assert.equal(d.status, 'place')
  assert.deepEqual(direct.navigations, [place])
  assert.ok(list.navigations[0].includes(encodeURIComponent(name)))
  assert.equal(direct.closed(), 1)
  assert.equal(direct.rate.status().ok, 1)
})

test('a title alone never counts as a place while the address is missing', async (t) => {
  let reads = 0
  const f = fixture(t, () => {
    if (++reads > 7) throw Error('panel timeout')
    return { address: '', category: '' }
  })
  assert.equal((await f.search()).status, 'error')
  assert.equal(f.rate.status().errors, 1)
})

test('429 releases the permit and propagates Retry-After to other search attempts', async (t) => {
  const f = fixture(t, () => ({}), 429, '150')
  assert.equal((await f.search()).status, 'limited')
  assert.equal((await f.search()).status, 'limited')
  assert.deepEqual(f.rate.status(), { attempts: 1, limited: 1, ok: 0, errors: 0 })
  assert.equal(f.db.prepare('SELECT resume-finished AS ms FROM requests').get()?.ms, 150000)
  assert.equal(f.navigations.length, 1)
  assert.equal(f.closed(), 2)
  const date = fixture(t, () => ({}), 429, new Date(Date.now() + 300000).toUTCString())
  assert.equal((await date.search()).status, 'limited')
  assert.ok(Number(date.db.prepare('SELECT resume-finished AS ms FROM requests').get()?.ms) > 280000)
})

test('consent, challenge, HTTP failures and broken panels never count as completed searches', async (t) => {
  const cases = [
    fixture(t, () => ({ denied: true })),
    fixture(t, () => ({ url: 'https://consent.google.com/m', empty: true })),
    fixture(t, () => ({}), 403),
    fixture(t, () => ({}), 503),
    fixture(t, () => ({}), 0),
    fixture(t, () => { throw Error('panel detached') }),
  ]
  const outcomes = await Promise.all(cases.map((f) => f.search()))
  assert.deepEqual(outcomes.map((r) => r.status), ['blocked', 'blocked', 'blocked', 'error', 'error', 'error'])
  for (const f of cases) {
    assert.equal(f.closed(), 1)
    assert.deepEqual(f.rate.status(), { attempts: 1, ok: 0, limited: 0, errors: 1 })
  }
})
