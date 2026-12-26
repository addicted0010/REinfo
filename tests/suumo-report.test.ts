import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { suumoReport } from '../scripts/suumo-report.ts'

test('Tokyo report counts actual HTML attempts through retries and separates robots, images and validation failures', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE suumo_requests(
      id INTEGER PRIMARY KEY, day TEXT DEFAULT '2026-12-31', started_ms INTEGER DEFAULT 0, resource TEXT,
      attempt INTEGER DEFAULT 1, status INTEGER DEFAULT 200, elapsed_ms INTEGER, outcome TEXT DEFAULT 'ok',
      bytes INTEGER, retry_after_ms INTEGER, code TEXT, parse_issue TEXT
    );
    INSERT INTO suumo_requests(resource) VALUES ('robots'),('image-robots'),('image');
    WITH RECURSIVE pages(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM pages WHERE i<998)
      INSERT INTO suumo_requests(resource) SELECT 'list' FROM pages;
    INSERT INTO suumo_requests(resource,status,outcome,code) VALUES('list',NULL,'network','ECONNRESET');
    INSERT INTO suumo_requests(resource) VALUES ('image'),('robots');
    INSERT INTO suumo_requests(resource,attempt) VALUES('list',2);
    INSERT INTO suumo_requests(resource,parse_issue) VALUES('detail','identity');
    INSERT INTO suumo_requests(resource) VALUES('detail');
    INSERT INTO suumo_requests(resource,status,outcome) VALUES('detail',302,'maintenance');
    INSERT INTO suumo_requests(day,resource,status,outcome) VALUES('2027-01-02','detail',NULL,'pending');
  `)
  const { days } = suumoReport(db, '2026-12-31', '2027-01-02')
  const [first, missing, last] = days
  assert.equal(days.length, 3)
  assert.equal(first.siteAttempts, 1005)
  assert.deepEqual(first.html, {
    attempts: 1003,
    firstAttempts: 1002,
    http2xx: 1001,
    usable: 1000,
    pending: 0,
  })
  assert.equal(first.image.attempts, 2)
  assert.equal(first.imageRobots.attempts, 1)
  assert.deepEqual(
    first.around1000.map((r) => [r.htmlNo, r.siteNo, r.attempt]),
    [
      [999, 1000, 1],
      [1000, 1002, 2],
      [1001, 1003, 1],
    ],
  )
  assert.equal(first.after1000.usable, 1)
  assert.equal(first.issues['list network ECONNRESET'].first.htmlNo, 999)
  assert.equal(first.issues['detail 200 parse identity'].first.htmlNo, 1001)
  assert.equal(first.issues['detail 302 maintenance'].first.htmlNo, 1003)
  assert.equal(missing.hasLog, false)
  assert.equal(missing.day, '2027-01-01')
  assert.equal(last.detail.pending, 1)
  assert.equal(last.issues['detail pending'].first.htmlNo, 1)
  assert.throws(() => suumoReport(db, '2027-02-29', '2027-03-01'))
  assert.throws(() => suumoReport(db, last.day, first.day))
})
