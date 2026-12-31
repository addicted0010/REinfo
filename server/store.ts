import { activeSources, type CollectionSettings } from '../src/collection-settings.ts'
import { readSettings, saveSettings, settingsSchema } from './collection-settings.ts'
import type { LeaseCosts } from '../src/types.ts'
import { formatPageId } from '../src/listing-id.ts'
import { registerPlans } from './match-mirror.ts'
import { planPixels, photoPixels } from './match-media.ts'
import { storeTerms } from './match-terms.ts'
import { newBuildSchema, saveNewBuilds, newBuildList } from './new-builds.ts'
import type { NewCondo } from './new-condo.ts'
import { matchSchema, reviewMatch, syncMatches, matchPage, unitTotals } from './matching.ts'
import { collectionSchema, report, type Batch, type JobImage } from './collection-schema.ts'
import type { RequestResource, RequestResult } from './request-log.ts'
import type { Capture } from './suumo.ts'
import { rentDetail } from './rent-detail.ts'
import { rentWork, saveRent, type RentTarget } from './rent-queue.ts'
import { priorityListings } from './match-page.ts'
import {
  detailProgress,
  detailUsage,
  detailWork,
  preserveSaleReviews,
  saveDetail,
  type SaleTarget,
} from './detail-queue.ts'
import { saleDetail } from './sale-detail.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import {
  ApiError,
  imageType,
  listing,
  observation,
  walkingAccess,
  type Details,
  type MediaKind,
  type Observation,
} from './model.ts'
import { storage } from './storage.ts'

function detailsOf(row: Record<string, unknown>): Details {
  return JSON.parse(String(row.details))
}

// A tower page often lists many apartments. A URL alone must not join different homes.
function compatible(a: Details, b: Details) {
  if (a.kind !== b.kind || (a.url && b.url && a.url !== b.url)) return false
  const normalize = (v: string | number) => String(v).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  const keys = ['building', 'room', 'floor', 'area', 'layout', 'direction'] as const
  return keys.every((key) => !a[key] || !b[key] || normalize(a[key]) === normalize(b[key]))
}

// Use the portal's observed age as a pair with its date. Never derive an
// exact completion month from it or combine different stations and times.
function supplementDaily(current: Details, incoming: Details, day: string, fresh: boolean) {
  if (
    current.source !== incoming.source ||
    current.url !== incoming.url ||
    current.address !== incoming.address
  )
    return false
  let changed = false
  if (
    current.kind === 'sale' &&
    current.source === 'SUUMO' &&
    current.balconyArea == null &&
    incoming.balconyArea != null
  ) {
    current.balconyArea = incoming.balconyArea
    changed = true
  }
  if (
    incoming.source === 'SUUMO' &&
    incoming.ageYears != null &&
    incoming.ageAsOf === day &&
    (!current.ageAsOf || current.ageAsOf < day)
  ) {
    current.ageYears = incoming.ageYears
    current.ageAsOf = day
    changed = true
  }
  // One ad can appear on multiple pages with different walks. Merge verified
  // observations for the same day only. A new day starts a fresh set of routes.
  if (incoming.routes?.length) {
    const routes = fresh ? incoming.routes : [...(current.routes ?? []), ...incoming.routes]
    const next = walkingAccess(routes)
    if (JSON.stringify(next.routes) !== JSON.stringify(current.routes)) {
      Object.assign(current, next)
      changed = true
    }
  } else if (
    !current.routes?.length &&
    incoming.station &&
    incoming.walk != null &&
    (current.walk == null ||
      incoming.walk < current.walk ||
      (!current.station && incoming.walk === current.walk))
  ) {
    current.station = incoming.station
    current.walk = incoming.walk
    changed = true
  }
  return changed
}

const pageNumbers = `(SELECT json_group_array(p.number ORDER BY p.number)
  FROM page_members m JOIN property_pages p ON p.anchor=m.id
  WHERE m.unit_id=unit_index.unit_id AND m.kind=json_extract(listings.details,'$.kind')) AS page_numbers`

const readListing = `
  SELECT id, details, watch, unit_id, building, ${pageNumbers},
    (SELECT json_group_array(json_object('date',date,'end',end_date,'yen',yen) ORDER BY date)
     FROM observations WHERE listing_id = listings.id) AS history,
    (SELECT json_group_array(json_object('id',id,'kind',kind) ORDER BY rowid)
     FROM image_links WHERE listing_id = listings.id) AS images
  FROM listings LEFT JOIN unit_index USING(id)`

const summaryListing = `
 SELECT id,details,watch,unit_id,building,${pageNumbers},'[]' images,
 (SELECT json_group_array(json_object('date',date,'end',end_date,'yen',yen) ORDER BY date)
 FROM observations WHERE rowid IN (
 (SELECT rowid FROM observations WHERE listing_id=listings.id ORDER BY date LIMIT 1),
 (SELECT rowid FROM observations WHERE listing_id=listings.id ORDER BY date DESC LIMIT 1)
 )) AS history FROM listings LEFT JOIN unit_index USING(id)`
export class Store {
  private db: DatabaseSync
  private check: () => void

  constructor(dataDir: string, catalogDir: string) {
    const guard = storage(dataDir)
    this.check = guard.check
    this.db = new DatabaseSync(guard.file)
    try {
      this.db.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 3000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS listings (
          id TEXT PRIMARY KEY,
          details TEXT NOT NULL CHECK (json_valid(details)),
          watch INTEGER NOT NULL CHECK (watch IN (0,1))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS source_url ON listings (json_extract(details,'$.url'));
        CREATE TABLE IF NOT EXISTS observations (
          listing_id TEXT NOT NULL REFERENCES listings(id),
          date TEXT NOT NULL,
          end_date TEXT,
          yen INTEGER NOT NULL CHECK (yen > 0),
          origin TEXT NOT NULL,
          recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (listing_id, date)
        ) STRICT;

      `)
      collectionSchema(this.db)
      settingsSchema(this.db)
      matchSchema(this.db)
      newBuildSchema(this.db)
      // Capture outstanding one-page checks before a new representative
      // changes the visible groups. Rebuild and mark the upgrade atomically.
      if (!this.db.prepare("SELECT 1 FROM match_rules WHERE name='suumoAddressV2'").get()) {
        this.write(() => {
          if (!this.db.prepare("INSERT OR IGNORE INTO match_rules VALUES('suumoAddressV2')").run().changes)
            return
          preserveSaleReviews(this.db)
          this.db.exec(
            "INSERT OR IGNORE INTO match_dirty SELECT id FROM listings WHERE json_extract(details,'$.source')='SUUMO'",
          )
        })
      }
      this.sync()
      for (const file of ['homes.json', 'towers.json']) {
        const path = join(catalogDir, file)
        if (existsSync(path)) this.import(JSON.parse(readFileSync(path, 'utf8')), 'catalog')
      }
    } catch (error) {
      this.close()
      throw error
    }
  }

  sync() {
    this.check()
    if (this.db.prepare('SELECT 1 FROM match_dirty LIMIT 1').get()) this.write(() => {})
  }

  // Compute tiny signatures outside the SQLite write transaction. Older
  // collector processes and pre-upgrade media are picked up by this sweep too.
  async indexPlans(limit = 16) {
    this.sync()
    const missing = this.db
      .prepare(
        `
      SELECT DISTINCT i.digest,i.kind FROM image_links i
      LEFT JOIN plan_signatures p ON i.kind='plan' AND p.digest=i.digest
      LEFT JOIN photo_signatures f ON i.kind='photo' AND f.digest=i.digest
      WHERE p.digest IS NULL AND f.digest IS NULL LIMIT ?`,
      )
      .all(limit)
    if (!missing.length) return registerPlans(this.db, limit, (save) => this.write(save))
    const results: { digest: SQLOutputValue; kind: SQLOutputValue; pixels: Buffer | null }[] = []
    for (const { digest, kind } of missing) {
      const r = this.db.prepare('SELECT content FROM image_blobs WHERE digest=?').get(digest)
      if (r)
        results.push({
          digest,
          kind,
          pixels: await (kind === 'plan' ? planPixels : photoPixels)(r.content as Uint8Array),
        })
    }
    this.write(() => {
      const savePlan = this.db.prepare(
        'INSERT OR IGNORE INTO plan_signatures SELECT digest,? FROM image_blobs WHERE digest=?',
      )
      const savePhoto = this.db.prepare(
        'INSERT OR IGNORE INTO photo_signatures SELECT digest,? FROM image_blobs WHERE digest=?',
      )
      const updated = this.db.prepare(
        'INSERT OR IGNORE INTO match_dirty SELECT listing_id FROM image_links WHERE digest=?',
      )
      for (const { digest, kind, pixels } of results)
        if ((kind === 'plan' ? savePlan : savePhoto).run(pixels, digest).changes) updated.run(digest)
    })
    return missing.length + (await registerPlans(this.db, limit, (save) => this.write(save)))
  }
  backfillSuumo(day: string, rows: Capture[]) {
    return this.write(() => {
      const existing = this.db
        .prepare(`SELECT details,o.yen FROM listings l JOIN observations o ON o.listing_id=l.id
        WHERE l.id=? AND o.date=? AND o.origin='daily'
        AND NOT EXISTS (SELECT 1 FROM observations later
                        WHERE later.listing_id=l.id AND later.origin='daily' AND later.date > o.date)`)
      const save = this.db.prepare('UPDATE listings SET details=? WHERE id=?')
      const updated = new Set<string>()
      for (const row of rows) {
        if (!row.id || row.source !== 'SUUMO' || row.history[0]?.date !== day) continue
        const stored = existing.get(row.id, day)
        if (!stored || stored.yen !== row.history[0].yen) continue
        const current = detailsOf(stored)
        if (compatible(current, row) && supplementDaily(current, row, day, false)) {
          save.run(JSON.stringify(current), row.id)
          updated.add(row.id)
        }
      }
      return updated.size
    })
  }
  backfillTerms(day: string, rows: Capture[]) {
    return this.write(() => {
      const existing = this.db.prepare(
        "SELECT details,o.yen FROM listings l JOIN observations o ON o.listing_id=l.id WHERE l.id=? AND o.date=? AND o.origin='daily'",
      )
      for (const row of rows) {
        if (!row.id || row.kind !== 'rent' || row.history[0]?.date !== day) continue
        const found = existing.get(row.id, day)
        if (!found || found.yen !== row.history[0].yen) continue
        const current = detailsOf(found)
        if (current.source !== row.source || current.url !== row.url || !compatible(current, row)) continue
        storeTerms(this.db, row.id, day, row)
      }
    })
  }
  rebuildMatches() {
    this.write(() => this.db.exec('INSERT OR IGNORE INTO match_dirty SELECT id FROM listings'))
  }
  matches(params: URLSearchParams) {
    this.sync()
    return matchPage(this.db, params, (id) => this.list(id, false, false)[0])
  }
  decide(input: unknown) {
    return this.write(() => {
      syncMatches(this.db)
      return reviewMatch(this.db, input)
    })
  }
  settings() {
    this.check()
    return readSettings(this.db)
  }
  saveSettings(input: unknown) {
    this.check()
    return saveSettings(this.db, input)
  }
  status() {
    this.check()
    const pages = Number(this.db.prepare('PRAGMA page_count').get()?.page_count)
    const pageBytes = Number(this.db.prepare('PRAGMA page_size').get()?.page_size)
    this.sync()
    const settings = this.settings()
    const running = this.running()
    const captured =
      running && this.db.prepare("SELECT settings FROM capture_config WHERE name='daily'").get()
    const runningSettings: CollectionSettings | undefined = captured
      ? JSON.parse(String(captured.settings))
      : undefined
    const active = activeSources(runningSettings ?? settings)
    const current = report(this.db, active.imageLimit)
    const day = String(current.day)
    const usage = detailUsage(this.db, day)
    const reserved =
      usage.rentTried + rentWork(this.db, day, active.detailLimit, active.rentDetailLimit).length
    const saleLimit = active.sale ? Math.max(0, active.detailLimit - reserved) : 0
    return {
      ...current,
      detailUsage: { ...usage, limit: active.detailLimit, rentLimit: active.rentDetailLimit },
      detail: detailProgress(this.db, saleLimit),
      units: unitTotals(this.db, String(current.day)),
      running,
      settings,
      runningSettings,
      dbBytes: pages * pageBytes,
    }
  }
  lastRun() {
    this.check()
    return this.db.prepare('SELECT max(day) day FROM captures').get()?.day as string | undefined
  }
  running() {
    const row = this.db.prepare("SELECT pid FROM capture_lease WHERE name='daily'").get()
    if (!row) return false
    try {
      process.kill(Number(row.pid), 0)
      return true
    } catch {
      return false
    }
  }
  interrupted() {
    return !!this.db.prepare("SELECT 1 FROM capture_lease WHERE name='daily'").get() && !this.running()
  }
  done(b: Batch) {
    return this.db
      .prepare('SELECT total FROM captures WHERE day=? AND source=? AND ward=? AND kind=? AND page=?')
      .get(b.day, b.source, b.ward, b.kind, b.page)?.total as number | undefined
  }
  noteError(b: Batch, message: string) {
    this.check()
    this.db
      .prepare('INSERT OR REPLACE INTO collection_errors(day,source,ward,kind,message) VALUES (?,?,?,?,?)')
      .run(b.day, b.source, b.ward, b.kind, message.slice(0, 190))
  }
  clearDetailNetworkError(b: Batch) {
    this.check()
    // The request ledger retains the actual failure after a later run connects.
    this.db
      .prepare(
        `DELETE FROM collection_errors WHERE day=? AND source=? AND ward=? AND kind=?
         AND message LIKE 'suumo.jp network %'`,
      )
      .run(b.day, b.source, b.ward, b.kind)
  }
  pruneRequests(day: string) {
    this.check()
    this.db.prepare("DELETE FROM suumo_requests WHERE day<date(?,'-29 days')").run(day)
  }
  startRequest(day: string, started: number, resource: RequestResource, attempt: number, rental = false) {
    this.check()
    return this.db
      .prepare('INSERT INTO suumo_requests(day,started_ms,resource,attempt,rental) VALUES(?,?,?,?,?)')
      .run(day, started, resource, attempt, +rental).lastInsertRowid
  }
  finishRequest(id: number | bigint, result: RequestResult) {
    this.check()
    this.db
      .prepare(
        `UPDATE suumo_requests SET status=?,elapsed_ms=?,bytes=?,outcome=?,code=?,
      retry_after_ms=?,parse_issue=? WHERE id=?`,
      )
      .run(
        result.status,
        result.elapsedMs,
        result.bytes,
        result.outcome,
        result.code,
        result.retryAfterMs,
        result.parseIssue,
        id,
      )
  }
  paused(host: string) {
    return this.activePause(host)?.reason
  }
  activePause(host: string) {
    const row = this.db
      .prepare('SELECT reason,until_ms FROM site_pause WHERE host=? AND until_ms>?')
      .get(host, Date.now())
    return row && { reason: String(row.reason), until: Number(row.until_ms) }
  }
  imageMaintenanceCount(day: string) {
    // Both the initial robots check and the image requests use this host.
    // Keep the daily recovery limit across collector restarts.
    return Number(
      this.db
        .prepare(
          `SELECT count(*) n FROM suumo_requests WHERE day=? AND resource IN ('image','image-robots')
        AND outcome='maintenance'`,
        )
        .get(day)!.n,
    )
  }
  pause(host: string, reason: string, until: number) {
    this.db.prepare('INSERT OR REPLACE INTO site_pause VALUES (?,?,?)').run(host, reason, until)
  }
  claim(name: string, settings?: CollectionSettings) {
    return this.write(() => {
      const old = this.db.prepare('SELECT pid FROM capture_lease WHERE name=?').get(name)
      if (old) {
        try {
          process.kill(Number(old.pid), 0)
          return false
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
      this.db.prepare('INSERT OR REPLACE INTO capture_lease VALUES(?,?,?)').run(name, process.pid, Date.now())
      if (settings)
        this.db
          .prepare('INSERT INTO capture_config(name,settings) VALUES(?,?)')
          .run(name, JSON.stringify(settings))
      return true
    })
  }
  release(name: string) {
    this.db.prepare('DELETE FROM capture_lease WHERE name=? AND pid=?').run(name, process.pid)
  }
  captureNew(b: Batch, rows: NewCondo[]) {
    return this.write(() => (this.done(b) ? undefined : saveNewBuilds(this.db, b, rows)))
  }
  projects() {
    this.check()
    return newBuildList(this.db)
  }
  rentalListsComplete(day: string) {
    this.check()
    return (
      this.db
        .prepare(
          `SELECT ward FROM captures WHERE day=? AND source='SUUMO' AND kind='rent'
     AND ward IN ('shinagawa','minato') GROUP BY ward
     HAVING min(page)=1 AND count(*)=max(page) AND max(page>=total)`,
        )
        .all(day).length === 2
    )
  }
  rentWork(day: string, settings = this.settings()) {
    this.check()
    const active = activeSources(settings)
    return rentWork(this.db, day, active.detailLimit, active.rentDetailLimit)
  }
  saveRentDetail(target: RentTarget, day: string, html: string) {
    const parsed = rentDetail(html, target)
    return this.write(() => saveRent(this.db, target, day, parsed))
  }
  missRentDetail(id: string, day: string, state: 'missing' | 'failed') {
    this.check()
    this.db
      .prepare(
        `INSERT INTO rent_details VALUES(?,?,?)
      ON CONFLICT(listing_id) DO UPDATE SET checked=excluded.checked,state=excluded.state
      WHERE rent_details.state!='read'`,
      )
      .run(id, day, state)
  }
  detailWork(day: string, limit?: number) {
    this.check()
    if (limit == null) {
      const active = activeSources(this.settings())
      limit = active.sale ? active.detailLimit : 0
    }
    return limit > 0 ? detailWork(this.db, day, limit) : []
  }
  saveSaleDetail(target: SaleTarget, day: string, html: string) {
    const parsed = saleDetail(html, target)
    return this.write(() => saveDetail(this.db, target, day, parsed))
  }
  missSaleDetail(id: string, day: string, state: 'missing' | 'failed') {
    this.check()
    this.db
      .prepare(
        `INSERT INTO sale_details(listing_id,checked,state) VALUES(?,?,?)
      ON CONFLICT(listing_id) DO UPDATE SET checked=excluded.checked,state=excluded.state
      WHERE sale_details.state IN ('missing','failed')`,
      )
      .run(id, day, state)
  }
  capture(b: Batch, rows: Capture[]) {
    return this.write(() => {
      if (this.done(b)) return
      let added = 0,
        changed = 0,
        seen = 0,
        ignored = b.skipped || 0
      const prior = this.db.prepare(
        'SELECT yen FROM observations WHERE listing_id=? AND date<? ORDER BY date DESC LIMIT 1',
      )
      const queue = this.db.prepare(
        'INSERT OR IGNORE INTO image_jobs(listing_id,slot,kind,url) VALUES(?,?,?,?)',
      )
      const detailed = this.db.prepare(
        "SELECT 1 FROM sale_details WHERE listing_id=? AND state IN ('read','archive')",
      )
      let queued = 0
      for (const row of rows) {
        if (!row.id || row.kind !== b.kind || row.history.length !== 1 || row.history[0].date !== b.day)
          throw Error('invalid capture scope')
        this.db.exec('SAVEPOINT capture_row')
        try {
          const { id, result } = this.upsert(row, 'daily')
          if (row.kind === 'rent') storeTerms(this.db, id, b.day, row)
          if (result === 'added') added++
          const last = prior.get(id, b.day)
          if (last && result === 'updated' && last.yen !== row.history[0].yen) changed++
          if (result !== 'skipped') seen++
          let slot = 1
          const images = row.kind === 'sale' && detailed.get(id) ? [] : row.images
          for (const im of images ?? []) {
            if (im.kind === 'photo' && slot > 5) continue
            queued += Number(queue.run(id, im.kind === 'plan' ? 0 : slot++, im.kind, im.url).changes)
          }
          this.db.exec('RELEASE capture_row')
        } catch (error) {
          if (!(error instanceof ApiError)) throw error
          this.db.exec('ROLLBACK TO capture_row; RELEASE capture_row')
          ignored++
        }
      }
      if (!rows.length || ignored >= rows.length + (b.skipped || 0)) throw Error('empty or invalid page')
      if (queued > 0)
        this.db
          .prepare(
            `INSERT INTO image_intake(day,added) VALUES(?,?)
          ON CONFLICT(day) DO UPDATE SET added=added+excluded.added`,
          )
          .run(b.day, queued)
      this.db
        .prepare(
          'INSERT INTO captures(day,source,ward,kind,page,total,asof,seen,added,changed,ignored) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(b.day, b.source, b.ward, b.kind, b.page, b.total, b.asOf ?? null, seen, added, changed, ignored)
      this.db
        .prepare('DELETE FROM collection_errors WHERE day=? AND source=? AND ward=? AND kind=?')
        .run(b.day, b.source, b.ward, b.kind)
      return { seen, added, changed, ignored }
    })
  }
  imageWork(day: string, limit: number, settings = this.settings()) {
    this.check()
    const { rent, sale, imageLimit } = activeSources(settings)
    if (!imageLimit || limit < 1) return []
    // Keep queued media in place while its corresponding source is disabled.
    const sourceFilter =
      rent && sale ? '' : "AND json_extract(l.details,'$.kind')=" + (rent ? "'rent'" : "'sale'")
    return this.db
      .prepare(
        `WITH priority_ids AS MATERIALIZED (
      SELECT json_extract(value,'$[0]') id, json_extract(value,'$[1]') rank FROM json_each(?)
    ), ready AS MATERIALIZED (
      SELECT p.rowid priority,p.a,p.b,
        json_extract(x.details,'$.source')=json_extract(y.details,'$.source') same_source
      FROM match_pairs p JOIN listings x ON x.id=p.a JOIN listings y ON y.id=p.b WHERE p.state='pending'
      AND EXISTS (SELECT 1 FROM image_jobs WHERE listing_id=p.a)
      AND EXISTS (SELECT 1 FROM image_jobs WHERE listing_id=p.b)
    ), focus AS (
      SELECT id,min(priority) priority,max(same_source) same_source,min(rank) rank FROM (
        SELECT a id,priority,same_source,NULL rank FROM ready UNION ALL SELECT b,priority,same_source,NULL FROM ready
        UNION ALL SELECT id,NULL,1,rank FROM priority_ids
      )
      GROUP BY id
    ), possible AS (
      SELECT u.id,u.building,json_extract(l.details,'$.floor') floor,json_extract(l.details,'$.area') area,
      json_extract(l.details,'$.kind') kind,json_extract(l.details,'$.layout') layout FROM unit_index u
      JOIN listings l USING(id) JOIN image_jobs j ON u.id=j.listing_id AND j.slot=0
      WHERE u.building NOT LIKE '!%' AND floor IS NOT NULL AND area IS NOT NULL AND layout IS NOT NULL
      AND l.id LIKE 'suumo-%'
    ), plans AS MATERIALIZED (
      SELECT id,batch FROM (
        SELECT id,min(id) OVER peers batch,count(*) OVER peers copies FROM possible
        WINDOW peers AS (PARTITION BY building,floor,area,kind,layout)
      ) WHERE copies>=2
    )
    SELECT j.listing_id,j.slot,j.url,j.kind FROM image_jobs j JOIN listings l ON l.id=j.listing_id
    LEFT JOIN sale_details d ON j.listing_id=d.listing_id
    LEFT JOIN focus f ON f.id=l.id LEFT JOIN plans s ON s.id=CASE WHEN j.slot=0 THEN l.id END
    WHERE j.state='pending' AND (j.attempted IS NULL OR j.attempted<?) ${sourceFilter}
    ORDER BY (j.listing_id GLOB 'suumo-nc-*' AND d.state IS NULL),l.watch DESC,
      CASE WHEN f.rank IS NOT NULL AND j.kind='plan' THEN 0
           WHEN f.rank IS NOT NULL AND j.url NOT LIKE '%_go.jpg' THEN 1 ELSE 2 END,
      CASE WHEN j.url NOT LIKE '%_go.jpg' THEN f.rank END,
      CASE WHEN f.rank IS NOT NULL AND j.url NOT LIKE '%_go.jpg' THEN j.slot END,
      CASE WHEN f.same_source AND j.url NOT LIKE '%_go.jpg' THEN 0
      WHEN s.id IS NOT NULL THEN 1 WHEN f.priority IS NOT NULL AND j.url NOT LIKE '%_go.jpg' THEN 2
      WHEN d.state='read' THEN 3 ELSE 4 END,
      f.priority,s.batch,CASE WHEN f.priority IS NOT NULL THEN j.slot END,
      CASE WHEN j.slot=0 THEN j.rowid WHEN j.slot=1 THEN j.rowid*4 ELSE j.rowid*16 END,j.rowid LIMIT ?`,
      )
      .all(priorityListings(this.db), day, limit) as unknown as JobImage[]
  }
  tried(day: string) {
    return Number(this.db.prepare('SELECT count(*) n FROM image_jobs WHERE attempted=?').get(day)?.n)
  }
  failImage(job: JobImage, day: string, permanent: boolean) {
    this.check()
    this.db
      .prepare(
        "UPDATE image_jobs SET attempted=?,tries=tries+1,state=CASE WHEN tries>=2 OR ? THEN 'failed' ELSE 'pending' END WHERE listing_id=? AND slot=? AND url=? AND state='pending'",
      )
      .run(day, +permanent, job.listing_id, job.slot, job.url)
  }
  saveImage(job: JobImage, day: string, bytes: Buffer) {
    const type = imageType(bytes, 'image/webp')
    const digest = createHash('sha256').update(bytes).digest('hex')
    this.write(() => {
      const targets = this.db
        .prepare("SELECT listing_id,kind FROM image_jobs WHERE url=? AND state='pending'")
        .all(job.url)
      for (const target of targets)
        this.link(String(target.listing_id), String(target.kind), type, digest, bytes)
      if (job.url.endsWith('_go.jpg'))
        this.db.prepare('INSERT OR IGNORE INTO exterior_photos VALUES(?)').run(digest)
      this.db
        .prepare("UPDATE image_jobs SET state='saved',attempted=? WHERE url=? AND state='pending'")
        .run(day, job.url)
    })
  }
  private link(id: string, kind: string, type: string, digest: string, bytes: Buffer) {
    this.db
      .prepare('INSERT OR IGNORE INTO image_blobs(digest,mime,content) VALUES(?,?,?)')
      .run(digest, type, bytes)
    this.db
      .prepare('INSERT OR IGNORE INTO image_links(id,listing_id,kind,digest) VALUES(?,?,?,?)')
      .run(randomUUID(), id, kind, digest)
  }

  close() {
    this.db.close()
  }

  private write<T>(operation: () => T) {
    this.check()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      syncMatches(this.db)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  // Build the timeline directly from observations, without materializing every
  // quote as a JS object or loading listing details and media a second time.
  mapHistoryJson() {
    this.check()
    const row = this.db
      .prepare(`
        SELECT json_group_object(listing_id, json(history)) AS entries FROM (
          SELECT listing_id, json_group_array(
            CASE WHEN end_date IS NULL THEN json_object('date',date,'yen',yen)
              ELSE json_object('date',date,'end',end_date,'yen',yen)
            END ORDER BY date
          ) AS history FROM observations GROUP BY listing_id
        )`)
      .get()
    return String(row!.entries)
  }

  list(id?: string, summary = false, includePending = true) {
    this.check()
    const query = this.db.prepare(
      (summary ? summaryListing : readListing) + (id ? ' WHERE id = ?' : ' ORDER BY listings.rowid'),
    )
    const pending = new Map<string, number>()
    if (includePending && (id || summary)) {
      const ids = id ? ' WHERE id=?' : ''
      const pairs = this.db
        .prepare(
          `SELECT unit_id, count(*) n FROM unit_index JOIN (
        SELECT a AS id FROM match_pairs WHERE state='pending' UNION ALL SELECT b AS id FROM match_pairs WHERE state='pending'
      ) USING(id) ` +
            (id ? ' WHERE unit_id=(SELECT unit_id FROM unit_index' + ids + ')' : '') +
            ' GROUP BY unit_id',
        )
        .all(...(id ? [id] : []))
      for (const pair of pairs) pending.set(String(pair.unit_id), Number(pair.n))
    }
    return query.all(...(id ? [id] : [])).map((row) => {
      const images: { id: string; kind: MediaKind }[] = JSON.parse(String(row.images))
      const history: Observation[] = JSON.parse(String(row.history))
      const [number, ...aliases]: number[] = JSON.parse(String(row.page_numbers))
      return {
        id: String(row.id),
        ...detailsOf(row),
        pageId: formatPageId(number),
        ...(aliases.length ? { pageAliases: aliases.map((n) => formatPageId(n)) } : {}),
        ...(id
          ? (this.db
              .prepare(
                'SELECT management as managementYen, deposit as depositYen, keyMoney as keyMoneyYen,day as costsDay FROM lease_costs WHERE id=? ORDER BY day DESC LIMIT 1',
              )
              .get(id) as (LeaseCosts & { costsDay: string }) | undefined)
          : undefined),
        unitId: String(row.unit_id || row.id),
        buildingId: String(row.building || row.id),
        ...(pending.has(String(row.unit_id)) ? { pending: pending.get(String(row.unit_id)) } : {}),
        watch: Boolean(row.watch),
        history: history.map(({ date, end, yen }) => (end ? { date, end, yen } : { date, yen })),
        media: images.map((image) => ({ ...image, url: '/api/listings/' + row.id + '/media/' + image.id })),
      }
    })
  }

  get(id: string) {
    const item = this.list(id)[0]
    if (!item) throw new ApiError(404, 'not_found')
    const detail =
      item.source === 'SUUMO' && item.kind === 'sale'
        ? this.db.prepare('SELECT state, checked FROM sale_details WHERE listing_id=?').get(id)
        : undefined
    return { ...item, ...(detail && { saleDetail: detail }) }
  }

  private addQuote(id: string, quote: Observation, origin: string) {
    const current = this.db
      .prepare('SELECT yen, end_date FROM observations WHERE listing_id=? AND date=?')
      .get(id, quote.date)
    if (current) {
      if (current.yen !== quote.yen) throw new ApiError(409, 'history_conflict', 'date')
      if (!quote.end || (current.end_date && String(current.end_date) >= quote.end)) return false
      this.db
        .prepare('UPDATE observations SET end_date=? WHERE listing_id=? AND date=?')
        .run(quote.end, id, quote.date)
    } else {
      this.db
        .prepare('INSERT INTO observations(listing_id,date,end_date,yen,origin) VALUES(?,?,?,?,?)')
        .run(id, quote.date, quote.end ?? null, quote.yen, origin)
    }
    return true
  }

  private upsert(input: unknown, mode: 'catalog' | 'import' | 'manual' | 'daily') {
    const { id: requested, details, history } = listing(input, mode === 'daily' ? 'catalog' : mode)
    let current = requested
      ? this.db.prepare('SELECT id,details FROM listings WHERE id=?').get(requested)
      : undefined
    if (current && !compatible(detailsOf(current), details)) throw new ApiError(409, 'listing_conflict', 'id')
    if (!current && details.url && (mode === 'import' || mode === 'manual')) {
      const candidates = this.db
        .prepare("SELECT id,details FROM listings WHERE json_extract(details,'$.url')=?")
        .all(details.url)
        .filter((row) => compatible(detailsOf(row), details))
      if (candidates.length > 1) throw new ApiError(409, 'listing_conflict', 'url')
      current = candidates[0]
    }
    const id = current ? String(current.id) : requested || randomUUID()
    let changed = false
    if (!current) {
      this.db
        .prepare('INSERT INTO listings(id,details,watch) VALUES (?,?,?)')
        .run(id, JSON.stringify(details), Number(mode === 'manual'))
    } else {
      const merged = detailsOf(current)
      const dailyAccess = mode === 'daily' && ['SUUMO', '三井のリハウス'].includes(details.source)
      if (dailyAccess) {
        const latest = this.db
          .prepare(
            "SELECT date FROM observations WHERE listing_id=? AND origin='daily' ORDER BY date DESC LIMIT 1",
          )
          .get(id)
        const day = history[0].date
        if (!latest || String(latest.date) <= day)
          changed = supplementDaily(merged, details, day, !latest || String(latest.date) < day)
      }
      // A refreshed catalog must not overwrite user edits with missing fields.
      for (const [key, value] of Object.entries(details)) {
        if (dailyAccess && ['ageYears', 'ageAsOf', 'station', 'walk', 'routes'].includes(key)) continue
        const old = merged[key as keyof Details]
        if (value == null || value === '' || (old != null && old !== '')) continue
        Object.assign(merged, { [key]: value })
        changed = true
      }
      if (changed) this.db.prepare('UPDATE listings SET details=? WHERE id=?').run(JSON.stringify(merged), id)
    }
    for (const quote of history) {
      if (this.addQuote(id, quote, mode)) changed = true
    }
    const result = !current ? 'added' : changed ? 'updated' : 'skipped'
    return { id, result } as const
  }

  import(rows: unknown, mode: 'import' | 'catalog' = 'import') {
    if (!Array.isArray(rows) || (mode === 'import' && rows.length === 0))
      throw new ApiError(400, 'invalid_input')
    return this.write(() => {
      const counts = { added: 0, updated: 0, skipped: 0 }
      rows.forEach((row, index) => {
        try {
          const { result } = this.upsert(row, mode)
          counts[result]++
        } catch (error) {
          if (error instanceof ApiError) error.row = index + 1
          throw error
        }
      })
      return counts
    })
  }

  add(input: unknown) {
    const { id } = this.write(() => this.upsert(input, 'manual'))
    return this.get(id)
  }

  watch(id: string, value: unknown) {
    if (typeof value !== 'boolean') throw new ApiError(400, 'invalid_input', 'watch')
    this.write(() => this.db.prepare('UPDATE listings SET watch=? WHERE id=?').run(Number(value), id))
    return this.get(id)
  }

  append(id: string, input: unknown) {
    this.get(id)
    this.write(() => this.addQuote(id, observation(input), 'manual'))
    return this.get(id)
  }

  upload(id: string, kind: string | null, mime: string, bytes: Buffer) {
    if (kind !== 'photo' && kind !== 'plan') throw new ApiError(400, 'invalid_input', 'kind')
    this.get(id)
    const type = imageType(bytes, mime)
    const digest = createHash('sha256').update(bytes).digest('hex')
    this.write(() => this.link(id, kind, type, digest, bytes))
    return this.get(id)
  }

  media(id: string, image: string) {
    this.check()
    const row = this.db
      .prepare(
        'SELECT mime,content FROM image_links JOIN image_blobs USING(digest) WHERE id=? AND listing_id=?',
      )
      .get(image, id)
    if (!row) throw new ApiError(404, 'not_found')
    return { mime: String(row.mime), content: row.content as Uint8Array }
  }

  removeMedia(id: string, image: string) {
    this.write(() => {
      const link = this.db
        .prepare('DELETE FROM image_links WHERE id=? AND listing_id=? RETURNING digest')
        .get(image, id)
      if (link)
        this.db
          .prepare(
            'DELETE FROM image_blobs WHERE digest=? AND NOT EXISTS(SELECT 1 FROM image_links WHERE digest=?)',
          )
          .run(link.digest, link.digest)
    })
    return this.get(id)
  }
}
