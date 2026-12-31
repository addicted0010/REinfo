import type { DatabaseSync } from 'node:sqlite'
import { defaultSettings } from '../src/collection-settings.ts'

// A local budget for image jobs in one Tokyo day. Shared URLs can fulfil
// several jobs on the final request. Host pacing is set separately.
export const dailyImageLimit = defaultSettings.imageLimit

export function imageBatchSize(attempted: number, limit = dailyImageLimit) {
  return Math.min(60, Math.max(0, limit - attempted))
}

export type Batch = {
  day: string
  source: string
  ward: string
  kind: string
  page: number
  total: number
  asOf?: string | null
  skipped?: number
}
export type JobImage = { listing_id: string; slot: number; url: string; kind: 'photo' | 'plan' }
export function collectionSchema(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS captures(
  day TEXT,source TEXT,ward TEXT,kind TEXT,page INTEGER,total INTEGER,asof TEXT,
  seen INTEGER,added INTEGER,changed INTEGER,ignored INTEGER,at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(day,source,ward,kind,page)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS collection_errors(
  day TEXT,source TEXT,ward TEXT,kind TEXT,message TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(day,source,ward,kind)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS sale_details(
  listing_id TEXT PRIMARY KEY REFERENCES listings(id), checked TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('read','missing','failed','archive')), evidence TEXT
 ) STRICT;
 CREATE TABLE IF NOT EXISTS sale_review_queue(
  listing_id TEXT PRIMARY KEY REFERENCES listings(id), priority INTEGER NOT NULL CHECK(priority IN (1,2))
 ) STRICT;
 CREATE TRIGGER IF NOT EXISTS sale_review_attempt AFTER INSERT ON sale_details BEGIN
 DELETE FROM sale_review_queue WHERE listing_id=NEW.listing_id; END;
 CREATE TABLE IF NOT EXISTS rent_details(
  listing_id TEXT PRIMARY KEY REFERENCES listings(id),checked TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('read','missing','failed'))
 ) STRICT;
 CREATE TABLE IF NOT EXISTS image_jobs(
  listing_id TEXT REFERENCES listings(id),slot INTEGER,kind TEXT,url TEXT,
  state TEXT DEFAULT 'pending',tries INTEGER DEFAULT 0,attempted TEXT,
  PRIMARY KEY(listing_id,slot)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS pending_images ON image_jobs(state,slot);
 CREATE INDEX IF NOT EXISTS source_images ON image_jobs(url);
 CREATE INDEX IF NOT EXISTS tried_images ON image_jobs(attempted,state) WHERE attempted IS NOT NULL;
 CREATE TABLE IF NOT EXISTS image_intake(
  day TEXT PRIMARY KEY, added INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS image_retired(
  day TEXT PRIMARY KEY, removed INTEGER NOT NULL
 ) STRICT;
 -- Old databases did not date the queue. Only reconstruct intake when a
 -- single collection day unambiguously accounts for the entire queue.
 INSERT OR IGNORE INTO image_intake(day,added)
 SELECT first_day,(SELECT count(*) FROM image_jobs) FROM (
   SELECT min(day) first_day,max(day) last_day FROM captures WHERE source='SUUMO' AND kind IN ('rent','sale')
 ) WHERE first_day=last_day AND NOT EXISTS(SELECT 1 FROM image_intake);
 CREATE TABLE IF NOT EXISTS image_blobs(
  digest TEXT PRIMARY KEY,mime TEXT NOT NULL,content BLOB NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS image_links(
  id TEXT PRIMARY KEY,listing_id TEXT NOT NULL REFERENCES listings(id),
  kind TEXT NOT NULL CHECK(kind IN ('photo','plan')),digest TEXT NOT NULL REFERENCES image_blobs(digest),
  UNIQUE(listing_id,kind,digest)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS capture_lease(name TEXT PRIMARY KEY,pid INTEGER,beat INTEGER) STRICT;
 CREATE TABLE IF NOT EXISTS capture_config(
  name TEXT PRIMARY KEY REFERENCES capture_lease(name) ON DELETE CASCADE,
  settings TEXT NOT NULL CHECK(json_valid(settings))
 ) STRICT;
 CREATE TABLE IF NOT EXISTS site_pause(host TEXT PRIMARY KEY,reason TEXT,until_ms INTEGER) STRICT;
 CREATE TABLE IF NOT EXISTS suumo_requests(
   id INTEGER PRIMARY KEY, day TEXT NOT NULL, started_ms INTEGER NOT NULL,
   resource TEXT NOT NULL CHECK(resource IN ('list','detail','robots','image','image-robots')),
   attempt INTEGER NOT NULL CHECK(attempt>0), status INTEGER, elapsed_ms INTEGER, bytes INTEGER,
   outcome TEXT NOT NULL DEFAULT 'pending', code TEXT, retry_after_ms INTEGER, parse_issue TEXT
 ) STRICT;
 CREATE INDEX IF NOT EXISTS suumo_requests_day ON suumo_requests(day);
 `)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('suumo_requests') WHERE name='rental'").get())
    db.exec('ALTER TABLE suumo_requests ADD COLUMN rental INTEGER NOT NULL DEFAULT 0')
  // Existing user uploads keep their original link IDs.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='media'").get()) {
    db.exec(`BEGIN IMMEDIATE;
 INSERT OR IGNORE INTO image_blobs SELECT digest,mime,content FROM media;
 INSERT INTO image_links SELECT id,listing_id,kind,digest FROM media;
 DROP TABLE media;
 COMMIT;`)
  }
}
export function report(db: DatabaseSync, imageLimit = dailyImageLimit) {
  const latest =
    db
      .prepare(
        `SELECT max(day) day FROM (SELECT max(day) day FROM captures UNION ALL SELECT max(day) FROM collection_errors)`,
      )
      .get()?.day ?? ''
  const groups = db
    .prepare(
      `SELECT source,ward,kind,MAX(asof) as asOf,COUNT(*) pages,MAX(total) total,SUM(seen) seen,SUM(added) added,SUM(changed) changed,SUM(ignored) ignored,MAX(at) at FROM captures WHERE day=? GROUP BY source,ward,kind ORDER BY source,ward,kind`,
    )
    .all(latest)
  const errors = db.prepare('SELECT source,ward,kind,message FROM collection_errors WHERE day=?').all(latest)
  const media = db
    .prepare(
      `SELECT count(*) links,sum(kind='plan') plans,(SELECT count(*) FROM image_blobs) uniqueImages,(SELECT count(*) FROM image_jobs WHERE state='pending') pending,(SELECT count(*) FROM image_jobs WHERE state='failed') failed FROM image_links`,
    )
    .get()
  const pauses = db
    .prepare('SELECT host,reason,until_ms FROM site_pause WHERE until_ms>?')
    .all(Date.now())
    .map(({ host, reason, until_ms }) => ({
      host,
      reason,
      ...(reason === 'maintenance' &&
        Number.isFinite(new Date(Number(until_ms)).getTime()) && { until: Number(until_ms) }),
    }))
  // A failed attempt that will be retried consumes budget but stays in the
  // queue. Completed tasks count even if several share one image file.
  // A gallery can be restored between scheduled runs. Keep the last price
  // coverage visible even if image processing has moved on to the next day.
  const mediaDay = db
    .prepare("SELECT max(?,coalesce(max(attempted),'')) day FROM image_jobs WHERE attempted IS NOT NULL")
    .get(latest)!.day
  const intake = db.prepare('SELECT added FROM image_intake WHERE day=?').get(mediaDay)
  const retired = Number(
    db.prepare('SELECT removed FROM image_retired WHERE day=?').get(mediaDay)?.removed || 0,
  )
  const outcomes = db
    .prepare(
      `SELECT count(*) attempted,count(*) FILTER (WHERE state='saved') saved,
    count(*) FILTER (WHERE state='failed') failed FROM image_jobs WHERE attempted=?`,
    )
    .get(mediaDay)!
  const added = Number(intake?.added ?? 0)
  const saved = Number(outcomes.saved)
  const failed = Number(outcomes.failed)
  const daily = {
    day: mediaDay,
    limit: imageLimit,
    attempted: Number(outcomes.attempted),
    added,
    saved,
    failed,
    ...(retired && { retired }),
    delta: added - saved - failed - retired,
    initial: mediaDay === db.prepare('SELECT min(day) day FROM image_intake WHERE added>0').get()?.day,
  }
  return { day: latest, groups, errors, media: { ...media, daily }, pauses }
}
