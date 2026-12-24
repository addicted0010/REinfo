import type { DatabaseSync } from 'node:sqlite'
import {
  activeFilterCount,
  matchesProperty,
  parsePropertyFilters,
  type PropertyFilters,
} from '../src/property-filters.ts'
import { ApiError, record, type Details } from './model.ts'
import { profile, buildingKey, compare, conflicts, type Profile } from './match-score.ts'
import { mediaEvidence, type Gallery } from './match-media.ts'
import { classifyPair, priceReader } from './match-terms.ts'

type State = 'pending' | 'confirmed' | 'excluded'
type Decision = { a: string; b: string; state: State; reasons: string; at: string }
type Home = Gallery & { details: Details; p: Profile }
type Pair = {
  evidenceDay?: string
  a: Home
  b: Home
  state: State
  automatic: boolean
  reasons: string
  at: string
}
const key = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a)
const plain = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

// One number per detail page (the same unit and transaction type as perUnit).
// Keep its anchor when the representative changes. Merges retain both numbers,
// so old references still resolve and a later split can recover the original IDs.
const assignPages = (scope: string) => `
 INSERT INTO property_pages(anchor)
 SELECT min(m.id) FROM page_members m LEFT JOIN property_pages p ON p.anchor=m.id
 ${scope}
 GROUP BY m.unit_id,m.kind HAVING count(p.number)=0`

// Original listings, watches, observations and media never move. The unit index
// and the review queue are derived; explicit decisions survive every rebuild.
export function matchSchema(db: DatabaseSync) {
  // The same listing must satisfy every condition. Never combine one side's
  // walking time with the other side's age or area.
  db.function('matches_property_pair', { directOnly: true }, (a, b, criteria) => {
    const filters: PropertyFilters = JSON.parse(String(criteria))
    return Number(
      matchesProperty(JSON.parse(String(a)), filters) || matchesProperty(JSON.parse(String(b)), filters),
    )
  })
  db.exec(`
 CREATE TABLE IF NOT EXISTS unit_index(
 id TEXT PRIMARY KEY REFERENCES listings(id),building TEXT NOT NULL,unit_id TEXT NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS same_building ON unit_index(building);
 CREATE INDEX IF NOT EXISTS same_unit ON unit_index(unit_id);
 CREATE TABLE IF NOT EXISTS property_pages(
 number INTEGER PRIMARY KEY, anchor TEXT NOT NULL UNIQUE REFERENCES listings(id)
 ) STRICT;
 CREATE VIEW IF NOT EXISTS page_members AS
 SELECT u.id,u.unit_id,u.building,json_extract(l.details,'$.kind') kind
 FROM unit_index u JOIN listings l USING(id);
 ${assignPages('')};
 CREATE TABLE IF NOT EXISTS match_dirty(id TEXT PRIMARY KEY REFERENCES listings(id)) STRICT;
 CREATE TABLE IF NOT EXISTS match_votes(
 a TEXT REFERENCES listings(id),b TEXT REFERENCES listings(id),state TEXT NOT NULL,
 reasons TEXT NOT NULL, at TEXT NOT NULL,PRIMARY KEY(a,b),CHECK(a<b)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS match_log(
 a TEXT,b TEXT,action TEXT,previous TEXT,at TEXT
 ) STRICT;
 CREATE TABLE IF NOT EXISTS match_pairs(
 a TEXT REFERENCES listings(id),b TEXT REFERENCES listings(id),building TEXT NOT NULL,
 state TEXT NOT NULL,automatic INTEGER NOT NULL,reasons TEXT NOT NULL,at TEXT NOT NULL,search TEXT NOT NULL,
 PRIMARY KEY(a,b),CHECK(a<b)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS match_area ON match_pairs(building);
 CREATE INDEX IF NOT EXISTS match_state ON match_pairs(state,at DESC);
 CREATE TABLE IF NOT EXISTS plan_signatures(
 digest TEXT PRIMARY KEY REFERENCES image_blobs(digest) ON DELETE CASCADE,pixels BLOB
 ) STRICT;
 CREATE TABLE IF NOT EXISTS exterior_photos(
 digest TEXT PRIMARY KEY REFERENCES image_blobs(digest) ON DELETE CASCADE
 ) STRICT;
 CREATE TABLE IF NOT EXISTS photo_signatures(
 digest TEXT PRIMARY KEY REFERENCES image_blobs(digest) ON DELETE CASCADE,pixels BLOB
 ) STRICT;
 CREATE TABLE IF NOT EXISTS lease_costs(
 id TEXT,day TEXT,management INTEGER,deposit INTEGER,keyMoney INTEGER,
 PRIMARY KEY(id,day),FOREIGN KEY(id,day) REFERENCES observations(listing_id,date)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS match_evidence(
 a TEXT,b TEXT,day TEXT NOT NULL,PRIMARY KEY(a,b),
 FOREIGN KEY(a,b) REFERENCES match_pairs(a,b) ON DELETE CASCADE
 ) STRICT;
 CREATE INDEX IF NOT EXISTS image_uses ON image_links(digest);
 CREATE TRIGGER IF NOT EXISTS new_costs AFTER INSERT ON lease_costs BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(NEW.id); END;
 CREATE TRIGGER IF NOT EXISTS new_rent AFTER INSERT ON observations WHEN NEW.origin='daily' BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(NEW.listing_id); END;
 CREATE TRIGGER IF NOT EXISTS new_photo AFTER INSERT ON image_links WHEN NEW.kind='photo' BEGIN
 INSERT OR IGNORE INTO match_dirty SELECT listing_id FROM image_links WHERE digest=NEW.digest; END;
 CREATE TRIGGER IF NOT EXISTS removed_photo AFTER DELETE ON image_links WHEN OLD.kind='photo' BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(OLD.listing_id);
 INSERT OR IGNORE INTO match_dirty SELECT listing_id FROM image_links WHERE digest=OLD.digest; END;
 CREATE INDEX IF NOT EXISTS plan_list ON image_links(digest) WHERE kind='plan';
 CREATE INDEX IF NOT EXISTS daily_observations ON observations(date) WHERE origin='daily';
 CREATE TRIGGER IF NOT EXISTS new_match AFTER INSERT ON listings BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(NEW.id); END;
 CREATE TRIGGER IF NOT EXISTS changed_match AFTER UPDATE OF details ON listings BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(NEW.id); END;
 CREATE TRIGGER IF NOT EXISTS new_plan AFTER INSERT ON image_links WHEN NEW.kind='plan' BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(NEW.listing_id); END;
 CREATE TRIGGER IF NOT EXISTS removed_plan AFTER DELETE ON image_links WHEN OLD.kind='plan' BEGIN
 INSERT OR IGNORE INTO match_dirty VALUES(OLD.listing_id); END;
 INSERT OR IGNORE INTO match_dirty SELECT id FROM listings WHERE id NOT IN (SELECT id FROM unit_index);
 `)
}

type Prior = { at: string; day?: string; state: string; automatic: boolean }

// Check both ends, regardless of price. A missing facing must not let one
// advertisement bridge two differently oriented units on a single floor.
function uncontested(a: Home, b: Home, homes: Home[]) {
  const sources = new Set([a.details.source, b.details.source])
  // Two ads per floor, repeated up the building, can be separate apartments
  // with the same model-room gallery. Never infer a same-portal link there.
  const otherFloors = new Set<number>()
  for (const h of homes) {
    if (h === a || h === b || h.details.kind !== a.details.kind) continue
    if (
      a.details.source === b.details.source &&
      a.details.source === h.details.source &&
      h.p.floor != null &&
      h.p.floor !== a.p.floor &&
      h.p.area === a.p.area &&
      h.p.layout === a.p.layout
    ) {
      if (otherFloors.has(h.p.floor)) return false
      otherFloors.add(h.p.floor)
    }
    if (
      h.p.floor !== a.p.floor ||
      h.p.area == null ||
      a.p.area == null ||
      Math.abs(h.p.area - a.p.area) > 0.050001
    )
      continue
    const ca = conflicts(h.p, a.p),
      cb = conflicts(h.p, b.p)
    if (ca && cb) continue
    if (ca !== cb || sources.has(h.details.source)) return false
    sources.add(h.details.source)
  }
  return true
}

// Keep a forest of confirmed links. A negative decision applies to the whole
// connected unit, so a third portal cannot silently undo a rejection.
function reconcile(
  homes: Home[],
  votes: Decision[],
  previous: Map<string, Prior>,
  read: ReturnType<typeof priceReader>,
) {
  const groups = new Map(homes.map((h) => [h.id, [h]]))
  const byId = new Map(homes.map((h) => [h.id, h]))
  const review = new Map(votes.map((v) => [key(v.a, v.b), v]))
  const visualVeto = new Set<string>()
  const output: Pair[] = []
  const pending: Pair[] = [],
    auto: Pair[] = []
  const now = new Date().toISOString()
  const compatible = (a: Home[], b: Home[], automatic: boolean) =>
    a.every((x) =>
      b.every((y) => {
        const vote = review.get(key(x.id, y.id))
        return (
          vote?.state !== 'excluded' &&
          !(automatic && (vote?.state === 'pending' || visualVeto.has(key(x.id, y.id)))) &&
          !conflicts(x.p, y.p)
        )
      }),
    )
  function join(pair: Pair) {
    const left = groups.get(pair.a.id)!,
      right = groups.get(pair.b.id)!
    if (left === right || !compatible(left, right, pair.automatic)) return false
    const group = [...left, ...right]
    for (const h of group) groups.set(h.id, group)
    output.push(pair)
    return true
  }
  // Apply decisions first so that future source data cannot override a human veto.
  for (const vote of votes) {
    const a = byId.get(vote.a),
      b = byId.get(vote.b)
    if (!a || !b) continue
    const pair: Pair = { ...vote, a, b, automatic: false }
    if (vote.state === 'excluded') output.push(pair)
    if (vote.state === 'confirmed' && !join(pair)) {
      // A newly supplied field can contradict a previous confirmation.
      pending.push({ ...pair, state: 'pending' })
    }
  }
  for (let i = 0; i < homes.length; i++)
    for (let j = i + 1; j < homes.length; j++) {
      const a = homes[i],
        b = homes[j],
        k = key(a.id, b.id)
      const vote = review.get(k)
      if (vote && vote.state !== 'pending') continue
      if (conflicts(a.p, b.p)) continue
      const media = mediaEvidence(a, b, homes)
      const { plan, photos, planConflict } = media
      if (planConflict) visualVeto.add(k)
      const score = compare(a.p, b.p, plan)
      if (!score && !vote) continue
      const prior = previous.get(k)
      const reasons = score?.reasons ?? (JSON.parse(vote!.reasons) as string[])
      const quote =
        a.details.kind === 'rent' && b.details.kind === 'rent' ? read(a.id, b.id, prior?.day) : undefined
      const strong = classifyPair(a, b, reasons, quote, uncontested(a, b, homes), photos, planConflict)
      const automatic = (score?.state === 'auto' || strong) && !vote
      if (vote?.state === 'pending' && !reasons.includes('manualReview')) reasons.push('manualReview')
      if (
        !vote &&
        !automatic &&
        (a.details.kind !== b.details.kind || (a.details.source === b.details.source && !plan))
      )
        continue
      const pair: Pair = {
        a,
        b,
        state: automatic ? 'confirmed' : 'pending',
        automatic,
        reasons: JSON.stringify(reasons),
        evidenceDay: quote?.day,
        at:
          vote?.at ??
          (prior?.automatic === automatic && prior?.state === (automatic ? 'confirmed' : 'pending')
            ? prior.at
            : now),
      }
      if (automatic) auto.push(pair)
      else pending.push(pair)
    }
  // Room-number evidence takes precedence over all inferences.
  const priority = (p: Pair) => (p.reasons.includes('"room"') ? 2 : p.reasons.includes('"photo2"') ? 1 : 0)
  for (const pair of auto.sort((p, q) => priority(q) - priority(p))) {
    if (!join(pair)) pending.push({ ...pair, automatic: false, state: 'pending' })
  }
  const units = new Map<string, string>()
  for (const group of new Set(groups.values())) {
    const representative = group.map((h) => h.id).sort()[0]
    for (const h of group) units.set(h.id, representative)
  }
  // Show one suggestion per pair of units, favouring explicit undo and the most evidence.
  const seen = new Set<string>()
  const rank = (p: Pair) => Number(review.has(key(p.a.id, p.b.id))) * 100 + JSON.parse(p.reasons).length
  for (const pair of pending.sort((p, q) => rank(q) - rank(p))) {
    const a = groups.get(pair.a.id)!,
      b = groups.get(pair.b.id)!
    const k = key(units.get(pair.a.id)!, units.get(pair.b.id)!)
    if (a === b || seen.has(k) || !compatible(a, b, false)) continue
    seen.add(k)
    output.push(pair)
  }
  return { units, output }
}

export function syncMatches(db: DatabaseSync) {
  const dirty = db
    .prepare(
      'SELECT d.id,l.details,u.building FROM match_dirty d JOIN listings l USING(id) LEFT JOIN unit_index u USING(id)',
    )
    .all()
  if (!dirty.length) return
  const upsert = db.prepare(
    'INSERT INTO unit_index VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET building=excluded.building',
  )
  const buckets = new Set<string>()
  for (const r of dirty) {
    const bucket = buildingKey(profile(JSON.parse(String(r.details)))) || '!' + r.id
    if (r.building) buckets.add(String(r.building))
    buckets.add(bucket)
    upsert.run(r.id, bucket, r.id)
  }
  const select = db.prepare(
    'SELECT id,details,unit_id FROM unit_index JOIN listings USING(id) WHERE building=? ORDER BY id',
  )
  const plans = db.prepare(
    "SELECT i.listing_id,i.digest,s.pixels FROM unit_index u JOIN image_links i ON i.listing_id=u.id LEFT JOIN plan_signatures s USING(digest) WHERE i.kind='plan' AND u.building=?",
  )
  // A shared photo can veto similar images on another floor, even though
  // it can never serve as evidence itself. Older downloads predate explicit
  // facade tagging and saved the first photo slot first.
  const photos = db.prepare(`SELECT i.listing_id,i.digest,s.pixels,(
      i.digest IN (SELECT digest FROM exterior_photos)
      OR EXISTS(SELECT 1 FROM image_links x WHERE x.digest=i.digest LIMIT 1 OFFSET 2)
      OR EXISTS(SELECT 1 FROM image_links x JOIN unit_index v ON x.listing_id=v.id
                WHERE x.digest=i.digest AND v.building<>u.building)
      OR (i.rowid=(SELECT min(rowid) FROM image_links z WHERE z.listing_id=i.listing_id AND z.kind='photo')
          AND EXISTS(SELECT 1 FROM image_jobs j WHERE j.listing_id=i.listing_id AND j.slot=1 AND j.url LIKE '%_go.jpg' AND j.state='saved')
          AND NOT EXISTS(SELECT 1 FROM image_links q JOIN exterior_photos USING(digest) WHERE q.listing_id=i.listing_id))
    ) shared FROM unit_index u JOIN image_links i ON i.listing_id=u.id
    JOIN photo_signatures s USING(digest) WHERE i.kind='photo' AND u.building=? AND s.pixels IS NOT NULL`)
  const read = priceReader(db)
  const decisions = db.prepare(
    'SELECT v.* FROM unit_index u JOIN match_votes v ON v.a=u.id WHERE u.building=? ORDER BY v.at',
  )
  const old = db.prepare(
    'SELECT a,b,at,day,automatic,state FROM match_pairs LEFT JOIN match_evidence USING(a,b) WHERE building=?',
  )
  const remove = db.prepare('DELETE FROM match_pairs WHERE building=?')
  const save = db.prepare('INSERT INTO match_pairs VALUES(?,?,?,?,?,?,?,?)')
  const setUnit = db.prepare('UPDATE unit_index SET unit_id=? WHERE id=? AND unit_id<>?')
  const proof = db.prepare('INSERT INTO match_evidence VALUES(?,?,?)')
  const previous = new Map<string, Prior>()
  for (const bucket of buckets) {
    for (const r of old.all(bucket))
      previous.set(key(String(r.a), String(r.b)), {
        at: String(r.at),
        day: r.day ? String(r.day) : undefined,
        state: String(r.state),
        automatic: !!r.automatic,
      })
    remove.run(bucket)
  }
  for (const bucket of buckets) {
    const rows = select.all(bucket)
    if (rows.length <= 1) {
      if (rows[0]) setUnit.run(rows[0].id, rows[0].id, rows[0].id)
      continue
    }
    const homes: Home[] = rows.map((r) => {
      const details: Details = JSON.parse(String(r.details))
      return { id: String(r.id), details, p: profile(details), plans: [], photos: [] }
    })
    const lookup = new Map(homes.map((h) => [h.id, h]))
    for (const r of plans.all(bucket))
      lookup
        .get(String(r.listing_id))!
        .plans.push({ digest: String(r.digest), pixels: r.pixels as Uint8Array | null })
    for (const r of photos.all(bucket))
      lookup
        .get(String(r.listing_id))!
        .photos.push({ digest: String(r.digest), pixels: r.pixels as Uint8Array, shared: !!r.shared })
    const { units, output } = reconcile(homes, decisions.all(bucket) as unknown as Decision[], previous, read)
    for (const [id, unit] of units) setUnit.run(unit, id, unit)
    for (const r of output) {
      const search = plain(
        [r.a, r.b]
          .map((h) => [h.details.building, h.details.address, h.details.source, h.details.room].join(' '))
          .join(' '),
      )
      save.run(r.a.id, r.b.id, bucket, r.state, +r.automatic, r.reasons, r.at, search)
      if (r.automatic && r.evidenceDay) proof.run(r.a.id, r.b.id, r.evidenceDay)
    }
  }
  const assign = db.prepare(assignPages('WHERE m.building=?'))
  for (const bucket of buckets) assign.run(bucket)
  db.exec('DELETE FROM match_dirty')
}

export function reviewMatch(db: DatabaseSync, input: unknown) {
  const { a, b, action, state } = record(input)
  if (
    typeof a !== 'string' ||
    typeof b !== 'string' ||
    a === b ||
    !['confirm', 'exclude', 'undo'].includes(String(action)) ||
    typeof action !== 'string'
  )
    throw new ApiError(400, 'invalid_input')
  const [l, r] = [a, b].sort()
  const current = db.prepare('SELECT * FROM match_pairs WHERE a=? AND b=?').get(l, r)
  if (!current || current.state !== state) throw new ApiError(409, 'stale_match')
  if ((action === 'undo') === (state === 'pending')) throw new ApiError(409, 'match_conflict')
  const next = action === 'undo' ? 'pending' : action === 'confirm' ? 'confirmed' : 'excluded'
  const now = new Date().toISOString()
  db.prepare('INSERT OR REPLACE INTO match_votes VALUES(?,?,?,?,?)').run(l, r, next, current.reasons, now)
  db.prepare('INSERT INTO match_log VALUES(?,?,?,?,?)').run(l, r, action, String(state), now)
  db.prepare('INSERT OR IGNORE INTO match_dirty VALUES(?)').run(l)
  syncMatches(db)
  const updated = db.prepare('SELECT state FROM match_pairs WHERE a=? AND b=?').get(l, r)
  if (updated?.state !== next) throw new ApiError(409, 'match_conflict')
  return { ok: true }
}

export function matchPage(db: DatabaseSync, params: URLSearchParams, get: (id: string) => unknown) {
  const state = params.get('state') ?? 'pending'
  const method = params.get('method') || 'all'
  const q = plain((params.get('q') || '').slice(0, 180))
  const offset = Number(params.get('offset') || 0)
  const limit = Number(params.get('limit') || 12)
  if (
    !['pending', 'confirmed', 'excluded'].includes(state) ||
    !['all', 'auto', 'manual'].includes(method) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit <= 0 ||
    limit > 40
  )
    throw new ApiError(400, 'invalid_input')
  let filters: PropertyFilters
  try {
    filters = parsePropertyFilters(params)
  } catch {
    throw new ApiError(400, 'invalid_input')
  }
  const filtered = activeFilterCount(filters) > 0
  const joins = ' JOIN listings x ON p.a=x.id JOIN listings y ON p.b=y.id'
  let scope = ' WHERE 1'
  const binds: string[] = []
  if (q) {
    scope += ' AND instr(p.search,?)>0'
    binds.push(q)
  }
  const listing = params.get('listing')
  if (listing) {
    const unit = 'SELECT id FROM unit_index WHERE unit_id=(SELECT unit_id FROM unit_index WHERE id=?)'
    scope += ` AND (p.a IN (${unit}) OR p.b IN (${unit}))`
    binds.push(listing, listing)
  }
  if (filtered) {
    scope += ' AND matches_property_pair(x.details,y.details,?)'
    binds.push(JSON.stringify(filters))
  }
  // Tab badges include both methods. The page total follows the selected
  // method; the overall automatic count stays global even inside one unit.
  const byMethod =
    state === 'confirmed' && method !== 'all' ? (method === 'auto' ? 'p.automatic=1' : 'p.automatic=0') : '1'
  const counts = { pending: 0, confirmed: 0, excluded: 0 }
  let total = 0
  for (const r of db
    .prepare(
      `SELECT p.state,count(*) n,count(*) FILTER (WHERE ${byMethod}) selected
              FROM match_pairs p${filtered ? joins : ''}${scope} GROUP BY p.state`,
    )
    .all(...binds)) {
    counts[r.state as State] = Number(r.n)
    if (r.state === state) total = Number(r.selected)
  }
  const automaticCount = Number(
    db.prepare("SELECT count(*) n FROM match_pairs WHERE state='confirmed' AND automatic=1").get()?.n,
  )
  // The picker spans all tabs and pages, including the side not currently in view.
  const stations = db
    .prepare(
      `
    SELECT DISTINCT coalesce(json_extract(route.value, '$.station'), json_extract(l.details, '$.station')) AS station
    FROM (SELECT a AS id FROM match_pairs UNION SELECT b FROM match_pairs) AS sides
    JOIN listings l USING(id) LEFT JOIN json_each(l.details, '$.routes') route ON true
  `,
    )
    .all()
    .flatMap((r) => (typeof r.station === 'string' && r.station ? [r.station] : []))
  // Put watched homes and cross-portal comparisons near the top. Use the
  // original order for past decisions so the latest merge is easy to undo.
  const order =
    state === 'pending'
      ? `max(x.watch,y.watch) DESC,
      (json_extract(x.details,'$.source')<>json_extract(y.details,'$.source')) DESC,
      json_array_length(p.reasons) DESC, p.at DESC,p.a,p.b`
      : 'p.at DESC,p.a,p.b'
  const rows = db
    .prepare(
      `SELECT p.* FROM match_pairs p${filtered || state === 'pending' ? joins : ''}${scope}
              AND p.state=? AND ${byMethod} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...binds, state, limit, offset)
  return {
    counts,
    stations,
    automaticCount,
    total,
    items: rows.map((r) => ({
      a: get(String(r.a)),
      b: get(String(r.b)),
      state: r.state,
      automatic: !!r.automatic,
      reasons: JSON.parse(String(r.reasons)),
      at: r.at,
      evidenceDay: db.prepare('SELECT day FROM match_evidence WHERE a=? AND b=?').get(r.a, r.b)?.day,
    })),
  }
}

// One equally weighted observation per resolved home, ward and market segment.
// The underlying portal quotes (including higher prices) are retained verbatim.
export function unitTotals(db: DatabaseSync, day: string) {
  const rows = db
    .prepare(
      `WITH quoted AS (
 SELECT CASE WHEN json_extract(l.details,'$.address') LIKE '%品川区%' THEN '品川区'
             WHEN json_extract(l.details,'$.address') LIKE '%港区%' THEN '港区' END ward,
 json_extract(l.details,'$.kind') kind,coalesce(u.unit_id,l.id) unit,o.yen
 FROM observations o JOIN listings l ON l.id=o.listing_id LEFT JOIN unit_index u ON u.id=l.id
 WHERE o.date=? AND o.origin='daily'
 ) SELECT ward,kind,unit,count(*) ads,min(yen) yen FROM quoted WHERE ward IS NOT NULL
 GROUP BY ward,kind,unit ORDER BY yen`,
    )
    .all(day)
  const groups = new Map<string, { ward: string; kind: string; ads: number; prices: number[] }>()
  for (const row of rows) {
    const ward = String(row.ward),
      kind = String(row.kind)
    const item = groups.get(ward + kind) ?? { ward, kind, ads: 0, prices: [] as number[] }
    item.ads += Number(row.ads)
    item.prices.push(Number(row.yen))
    groups.set(ward + kind, item)
  }
  return Array.from(groups.values(), ({ ward, kind, ads, prices }) => ({
    ward,
    kind,
    ads,
    units: prices.length,
    median: (prices[Math.floor(prices.length / 2)] + prices[Math.floor((prices.length - 1) / 2)]) / 2,
  })).sort((a, b) => a.ward.localeCompare(b.ward, 'ja') || a.kind.localeCompare(b.kind))
}
