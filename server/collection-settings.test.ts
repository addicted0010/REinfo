import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { defaultSettings, settingBounds } from '../src/collection-settings.ts'
import { readSettings, saveSettings, settingsSchema } from './collection-settings.ts'
import { app } from './index.ts'
import { Store } from './store.ts'

test('settings validate complete typed snapshots before replacing anything', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  settingsSchema(db)
  const reject = (value: unknown) => assert.throws(() => saveSettings(db, value), { status: 400 })
  for (const value of [null, [], 'bad', {}, { ...defaultSettings, unexpected: false }]) reject(value)
  for (const key of Object.keys(defaultSettings)) {
    const draft: Record<string, unknown> = { ...defaultSettings }
    delete draft[key]
    reject(draft)
    reject({ ...draft, [key]: '1' })
    reject({ ...draft, [key]: null })
  }
  for (const [key, [min, max]] of Object.entries(settingBounds)) {
    for (const value of [true, min - 1, min + 0.5, max + 1, Infinity, NaN])
      reject({ ...defaultSettings, [key]: value })
  }
  reject({ ...defaultSettings, suumo: 0 })
  reject({ ...defaultSettings, revision: -1 })
  assert.deepEqual(readSettings(db), defaultSettings)
  for (const edge of [0, 1]) {
    const values = Object.fromEntries(Object.entries(settingBounds).map(([key, range]) => [key, range[edge]]))
    const saved = saveSettings(db, { ...readSettings(db), ...values })
    assert.deepEqual(saved, { ...defaultSettings, ...values, revision: edge + 1 })
  }
})

test('collection settings API rejects cross-origin and stale writes, persists all-off without clearing pauses', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'reinfo-settings-'))
  const server = app({ dataDir: root, catalogDir: root, dist: root })
  t.after(async () => {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const endpoint = origin + '/api/collection/settings'
  const put = (data: unknown, from = origin) =>
    fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: from },
      body: JSON.stringify(data),
    })
  const other = new Store(root, root)
  try {
    other.pause('suumo.jp', 'HTTP 429', Date.now() + 86400000)
  } finally {
    other.close()
  }
  const first = await (await fetch(endpoint)).json()
  assert.deepEqual(first, defaultSettings)
  assert.equal((await put(first, 'https://example.net')).status, 403)
  assert.equal((await put({ ...first, detailLimit: -1 })).status, 400)
  const responses = await Promise.all([
    put({ ...first, imageLimit: 200 }),
    put({ ...first, detailLimit: 40 }),
  ])
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  assert.deepEqual(await responses.find((r) => r.status === 409)!.json(), { error: 'settings_conflict' })
  const won = await responses.find((r) => r.ok)!.json()
  assert.equal(won.revision, 1)
  assert.deepEqual(await (await fetch(endpoint)).json(), won)
  const off = { ...won, suumo: false, towers: false, rehouse: false }
  const saved = await (await put(off)).json()
  assert.deepEqual(saved, { ...off, revision: 2 })
  const report = await (await fetch(origin + '/api/collection')).json()
  assert.deepEqual(report.settings, saved)
  assert.deepEqual(report.pauses, [{ host: 'suumo.jp', reason: 'HTTP 429' }])
  await new Promise<void>((resolve) => server.close(() => resolve()))
  const reopened = new Store(root, root)
  try {
    assert.deepEqual(reopened.settings(), saved)
    assert.equal(reopened.paused('suumo.jp'), 'HTTP 429')
  } finally {
    reopened.close()
  }
})
