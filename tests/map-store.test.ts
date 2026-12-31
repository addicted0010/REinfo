import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { saveReviewedPoints, type MapWrite } from '../scripts/map-store.ts'
import { listing } from '../server/model.ts'

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE listings(id TEXT PRIMARY KEY, details TEXT NOT NULL CHECK(json_valid(details)), watch INTEGER) STRICT;
    CREATE TABLE match_dirty(id TEXT PRIMARY KEY REFERENCES listings(id)) STRICT;
    CREATE TRIGGER changed_match AFTER UPDATE OF details ON listings BEGIN
      INSERT OR IGNORE INTO match_dirty VALUES(NEW.id);
    END;
  `)
  const district = '品川区大崎一丁目'
  const { details, history } = listing({
    id: 'a', address: district, building: '架空ハイツ', kind: 'rent', floor: 3, floors: 7,
    history: [{ date: '2026-01-01', yen: 123000 }],
  }, 'catalog')
  const changes: MapWrite[] = ['a', 'b'].map((id) => ({
    id,
    before: { id, ...details, history, media: [], watch: true, pageId: id },
    point: {
      building: details.building, address: details.address, district, reference: district + '2-3',
      lat: 35.6191, lng: 139.7301, source: 'https://www.google.com/maps/search/?api=1&query=35.6191,139.7301',
    },
  }))
  const initial = { ...details, extra: { keep: ['original'] } }
  for (const { id } of changes)
    db.prepare('INSERT INTO listings VALUES(?,?,1)').run(id, JSON.stringify(initial))
  db.exec("INSERT INTO match_dirty VALUES('b')")
  const read = (id: string) => JSON.parse(String(db.prepare('SELECT details FROM listings WHERE id=?').get(id)?.details))
  const dirty = () => db.prepare('SELECT id FROM match_dirty ORDER BY id').all().map((row) => row.id)
  const save = (batch = changes) => saveReviewedPoints(db, batch, () => {})
  return { db, changes, initial, read, dirty, save }
}

test('daily map writes add only the reviewed point, preserve rematches and safely retry', (t) => {
  const { db, changes, initial, read, dirty, save } = fixture(t)
  changes[0].point.reference = changes[0].point.district
  save()
  for (const { id, point } of changes) assert.deepEqual(read(id), { ...initial, reviewedPoint: point })
  assert.deepEqual(dirty(), ['b'])
  assert.equal(db.prepare('SELECT sum(watch) n FROM listings').get()?.n, 2)
  const writes = () => db.prepare('SELECT total_changes() n').get()?.n
  const count = writes()
  save()
  assert.equal(writes(), count)
})

test('a stale or protected second listing rolls back the entire batch', (t) => {
  const { db, changes, initial, read, dirty, save } = fixture(t)
  for (const difference of [
    { building: '同一小区别栋' }, { address: '品川区大崎二丁目' }, { floors: 12 }, { room: '301' },
    { lat: 35.62, lng: 139.73 }, { reviewedPoint: { ...changes[1].point, scope: 'complex' } },
  ]) {
    const changed = { ...initial, ...difference }
    db.prepare("UPDATE listings SET details=? WHERE id='b'").run(JSON.stringify(changed))
    assert.throws(() => save())
    assert.deepEqual(read('a'), initial)
    assert.deepEqual(read('b'), changed)
    assert.deepEqual(dirty(), ['b'])
  }
})

test('daily writes reject unknown IDs, duplicate IDs and untrusted or non-building markers', (t) => {
  const { changes: [a, b], read, initial, save } = fixture(t)
  assert.throws(() => save([a, a]), /重复/)
  assert.throws(() => save([a, { ...b, id: 'missing' }]), /找不到/)
  assert.throws(() => save([{ ...a, before: b.before }]), /变化/)
  for (const wrong of [
    { building: '别栋' }, { address: '品川区大崎二丁目' }, { district: '港区三田一丁目' },
    { reference: '品川区大崎一丁目2-3-101' }, { lng: 139.7302 }, { lat: Number.NaN },
    { lat: 40, source: 'https://www.google.com/maps/search/?api=1&query=40,139.7301' },
    { source: 'https://other.example/maps/search/?api=1&query=35.6191,139.7301' },
    { scope: 'address' as const }, { replaces: { lat: 35.62, lng: 139.73, source: 'https://example.org/' } },
  ]) assert.throws(() => save([{ ...a, point: { ...a.point, ...wrong } }]), /无效/)
  assert.deepEqual(read('a'), initial)
})

test('storage must still be available immediately before commit', (t) => {
  const { db, changes, read, initial, dirty } = fixture(t)
  let calls = 0
  assert.throws(() => saveReviewedPoints(db, changes, () => {
    if (++calls === 1) assert.equal(db.isTransaction, false)
    else {
      assert.deepEqual(read('a').reviewedPoint, changes[0].point)
      throw Error('unmounted')
    }
  }), /unmounted/)
  assert.equal(calls, 2)
  assert.equal(db.isTransaction, false)
  assert.deepEqual(read('a'), initial)
  assert.deepEqual(dirty(), ['b'])
})

test('a review-only lookup can record its result in a checked transaction without any listing writes', (t) => {
  const { db, initial, read, dirty } = fixture(t)
  const calls: string[] = []
  saveReviewedPoints(db, [], () => calls.push('check'), () => {
    assert.equal(db.isTransaction, true)
    calls.push('review')
  })
  assert.deepEqual(calls, ['check', 'review', 'check'])
  assert.equal(db.isTransaction, false)
  assert.deepEqual(read('a'), initial)
  assert.deepEqual(dirty(), ['b'])
})
