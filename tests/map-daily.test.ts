import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { runDaily } from '../scripts/map-daily.ts'
import { checksFile, days, historyFile } from '../scripts/map-catalog.ts'
import type { Search } from '../scripts/map-lookup.ts'
import { reviewKey } from '../scripts/map-batch.ts'
import type { References } from '../src/locations.ts'

const district = '品川区大崎二丁目'
const name = '架空ハイツ'
const when = '2026-12-29'
const now = () => new Date(when + 'T12:30:00+09:00')
const skip: Search = async () => assert.fail('unexpected browser call')
const key = (name: string) => reviewKey({ name, district })
const link = (title: string, lat = '35.61821') =>
  'https://www.google.com/maps/place/' + encodeURIComponent(title) + '/@35.7,139.7,15z/data=!3d' + lat + '!4d139.72721'
function found(title = name, address = '東京都品川区大崎2丁目8-4', lat?: string) {
  return { status: 'place' as const, place: { title, address, category: '集合住宅', url: link(title, lat) + '?entry=foo' } }
}

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'reinfo-map-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  db.exec('CREATE TABLE listings(id TEXT PRIMARY KEY,details TEXT); CREATE TABLE match_dirty(id TEXT PRIMARY KEY)')
  const refs: References = { buildings: {}, streets: {} }
  const add = (id: string, building = name, patch = {}) => db.prepare('INSERT INTO listings VALUES(?,?)').run(id,
    JSON.stringify({ building, address: '東京都品川区大崎2丁目8-9', source: 'SUUMO', kind: 'rent',
      floors: 5, room: '313', ...patch }))
  const get = (id: string) => JSON.parse(String(db.prepare('SELECT details FROM listings WHERE id=?').get(id)?.details))
  const file = (filename: string) => readFileSync(join(dir, filename), 'utf8')
  const run = (search: Search = skip, apply = true) =>
    runDaily({ db, refs, dir, search, apply, now, check: () => {} })
  return { dir, db, add, get, file, run, refs }
}

test('only fresh normalized keys are searched; confirmed pins survive an interruption before the JSON checkpoint', async (t) => {
  const f = setup(t)
  f.add('new-one')
  f.add('new-two', '架空 ハイツ')
  f.add('old', '過去チェック済')
  f.add('manual', '手動入力済', { lat: 35.618, lng: 139.726 })
  f.add('private', '架空マンション 313号室')
  const past = JSON.stringify({ [key('過去チェック済')]: '2026-12-28' })
  writeFileSync(join(f.dir, checksFile), past)
  assert.equal((await f.run(skip, false)).eligible, 1)
  assert.deepEqual(await days(f.dir, historyFile), {})
  const requests: string[] = []
  const r = await f.run(async (q) => { requests.push(q); return found() })
  assert.deepEqual(requests, [name])
  assert.deepEqual([r.confirmed, r.listings, r.review], [1, 2, 0])
  for (const id of ['new-one','new-two']) {
    const l = f.get(id)
    assert.equal(l.address, '東京都品川区大崎2丁目8-9')
    assert.equal(l.reviewedPoint.reference, district + '8-4')
    assert.equal(l.reviewedPoint.lat, 35.61821)
    assert.equal(l.reviewedPoint.building, l.building)
  }
  for (const id of ['old', 'manual', 'private']) assert.equal(f.get(id).reviewedPoint, undefined)
  assert.doesNotMatch(f.file('map-google-confirmed.csv'), /313|new-one|new-two|entry=foo/)
  writeFileSync(join(f.dir, checksFile), past)
  f.add('new-same-name', name)
  assert.equal((await f.run()).pending, 0)
  assert.equal((await days(f.dir, checksFile))[key(name)], when)
  assert.equal(f.get('new-same-name').reviewedPoint, undefined)
})

test('a new listing beside an already pinned namesake is held locally without another search', async (t) => {
  const f = setup(t)
  const reviewedPoint = { building: name, address: '東京都品川区大崎2丁目8-9', district,
    lat: 35.61821, lng: 139.72721, source: link(name) }
  f.add('pinned', name, { reviewedPoint })
  f.add('other')
  const report = await f.run()
  assert.equal(report.review, 1)
  assert.deepEqual(f.get('pinned').reviewedPoint, reviewedPoint)
  assert.equal(f.get('other').reviewedPoint, undefined)
  assert.match(f.file('map-google-review.csv'), /同名组/)
  assert.equal((await f.run()).pending, 0)
})

test('review decisions persist separately; blocked pages and failures stay eligible', async (t) => {
  const f = setup(t)
  f.add('a')
  f.add('b', name, { floors: 10 })
  f.add('c', '朝日テストコート')
  let report = await f.run(async q => q === name ? found() : { status: 'limited', reason: '429' })
  assert.deepEqual([report.review, report.completed, report.remaining, report.stopped], [1, 1, 1, '429'])
  assert.match(f.file('map-google-review.csv'), /楼层数/)
  assert.ok(!f.get('a').reviewedPoint && !f.get('b').reviewedPoint)
  for (const status of ['paused','blocked','error'] as const) {
    report = await f.run(async () => ({ status, reason: 'retry' }))
    assert.equal(report.failures, 1)
    assert.equal(report.lastFailure, 'retry')
    assert.equal((await days(f.dir, checksFile))[key('朝日テストコート')], undefined)
  }
  const retry = await f.run(async (q) => {
    assert.ok(q.startsWith('朝日テストコート'))
    return { status: 'none' }
  })
  assert.equal(retry.review, 1)
  assert.equal((await f.run()).pending, 0)
  assert.equal(f.file('map-google-review.csv').trim().split('\n').length, 3)
})

test('a vetted alias may resolve on retry; only unique result links are opened and their marker must not change', async (t) => {
  const f = setup(t)
  f.add('a', '架空ハイツ(旧名 旧コート)')
  const queries: string[] = []
  const r = await f.run(async q => {
    queries.push(q)
    if (q === name) return { status: 'none' }
    if (q === '旧コート') return { status: 'list', entries: [{ url: link(name), title: name }] }
    return found()
  })
  assert.deepEqual(queries, [name, '旧コート', link(name)])
  assert.equal(r.confirmed, 1)
  f.add('b', '架空ビラ')
  f.add('c', '架空レジデンス')
  const later = await f.run(async q => {
    if (q.startsWith('https:')) return found('架空ビラ', undefined, '35.61859')
    const entry = { title: q, url: link(q) }
    return { status: 'list', entries: q === '架空ビラ' ? [entry] : [entry, entry] }
  })
  assert.equal(later.review, 2)
  assert.match(f.file('map-google-review.csv'), /标记不一致/)
  assert.match(f.file('map-google-review.csv'), /多个同名/)
})

test('an interrupted write leaves neither partial pins nor an incorrect completion date', async (t) => {
  const f = setup(t)
  f.add('a')
  f.db.exec("CREATE TABLE map_search_decisions(key TEXT PRIMARY KEY, day TEXT, status TEXT CHECK(status='blocked'), evidence TEXT)")
  await assert.rejects(f.run(async () => found()), /CHECK constraint/)
  assert.equal(f.get('a').reviewedPoint, undefined)
  assert.deepEqual(await days(f.dir, checksFile), {})
  assert.equal((await f.run(skip, false)).pending, 1)
})

test('a different building claiming the same marker is held for review, regardless of the Google house number', async (t) => {
  const f = setup(t)
  f.add('a')
  f.add('b', '別の架空コート')
  const r = await f.run(async q => found(q))
  assert.equal(r.confirmed, 1)
  assert.equal(r.review, 1)
  assert.match(f.file('map-google-review.csv'), /另一楼名/)
})
