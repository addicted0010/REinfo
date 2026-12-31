import type { DatabaseSync } from 'node:sqlite'
import { matchesProperty, type PropertyFilters } from '../src/property-filters.ts'
import {
  exactGroupDecisions,
  floorPeers,
  inconsistent,
  saleSignature,
  sameSuumoSpecs,
  siteEvidence,
} from './match-source.ts'
import { suumoGroups } from './match-page.ts'
export { matchPage } from './match-page.ts'
import { ApiError, record, type Details } from './model.ts'
import { profile, buildingKey, compare, type Profile } from './match-score.ts'
import { mirrorSchema, reflectionReader } from './match-mirror.ts'
import { mediaEvidence, specificPlan, type Gallery } from './match-media.ts'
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
  mirrorSchema(db)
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
 -- Preserve observation days for corroborating edges of a group, even
 -- though only a spanning tree is displayed as individual merge records.
 INSERT OR IGNORE INTO match_dirty SELECT id FROM listings
 WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='match_peer_days');
 CREATE TABLE IF NOT EXISTS match_peer_days(
   building TEXT, a TEXT,b TEXT,day TEXT NOT NULL,PRIMARY KEY(building,a,b)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS match_rules(name TEXT PRIMARY KEY) STRICT;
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
function uncontested(a: Home, b: Home, homes: Home[], groups: Map<string, Home[]>, peers?: Set<string>) {
  const local = a.details.source === b.details.source
  if (a.p.floor == null || b.p.floor == null) return false
  const visited = new Set<Home[]>([groups.get(a.id)!, groups.get(b.id)!])
  const sources = new Set([a.details.source, b.details.source])
  // Two ads per floor, repeated up the building, can be separate apartments
  // with the same model-room gallery. Never infer a same-portal link there.
  const otherFloors = new Set<number>()
  for (const h of homes) {
    if (h === a || h === b || h.details.kind !== a.details.kind) continue
    if (local && (h.details.source !== a.details.source || peers?.has(h.id))) continue
    if (!local && visited.has(groups.get(h.id)!)) continue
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
    const ca = inconsistent(h, a),
      cb = inconsistent(h, b)
    if (ca && cb) continue
    if (ca !== cb || sources.has(h.details.source)) return false
    sources.add(h.details.source)
    visited.add(groups.get(h.id)!)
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
  reflection: ReturnType<typeof reflectionReader>,
) {
  const groups = new Map(homes.map((h) => [h.id, [h]]))
  const byId = new Map(homes.map((h) => [h.id, h]))
  const review = new Map(votes.map((v) => [key(v.a, v.b), v]))
  const visualVeto = new Set<string>()
  const peers = floorPeers(homes)
  const localProof = new Set<string>()
  const proofs: Pair[] = []
  const output: Pair[] = []
  const pending: Pair[] = []
  const now = new Date().toISOString()
  const compatible = (a: Home[], b: Home[], automatic: boolean) =>
    a.every((x) =>
      b.every((y) => {
        const vote = review.get(key(x.id, y.id))
        return (
          vote?.state !== 'excluded' &&
          !(automatic && (vote?.state === 'pending' || visualVeto.has(key(x.id, y.id)))) &&
          (sameSuumoSpecs(x, y) || !inconsistent(x, y))
        )
      }),
    )
  function join(pair: Pair) {
    const left = groups.get(pair.a.id)!,
      right = groups.get(pair.b.id)!
    if (left === right || !compatible(left, right, pair.automatic)) return false
    // Every same-site pair needs its own proof. In particular a cross-site
    // match must not bridge two ads that failed their local comparison.
    if (
      pair.automatic &&
      left.some((x) =>
        right.some(
          (y) =>
            x.details.source === y.details.source &&
            x.details.kind === y.details.kind &&
            (pair.a.details.source !== pair.b.details.source || !localProof.has(key(x.id, y.id))),
        ),
      )
    )
      return false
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
  // Resolve local evidence first. Defer comparisons across portals until
  // duplicate ads on each portal count as one possible home.
  const cross: (() => void)[] = []
  const mirrors = new Set<string>()
  const checking = new Set<string>()
  const exactEdges: [string, string][] = []
  const localChecks: ((decisions: ReturnType<typeof exactGroupDecisions>) => void)[] = []
  const auto: Pair[] = []
  function propose(a: Home, b: Home) {
    const k = key(a.id, b.id)
    const vote = review.get(k)
    if (vote && vote.state !== 'pending') return
    const same = a.details.source === b.details.source
    const suumo = same && a.details.source === 'SUUMO' && a.details.kind === b.details.kind
    const prior = previous.get(k)
    const specs = suumo && sameSuumoSpecs(a, b)
    const price = specs ? read(a.id, b.id, prior?.day) : undefined
    const exact = price && price.rent === price.otherRent
    // Decide the four-field rule before the legacy scoring path. Layout,
    // direction, balcony size, fees and ordinary visual differences are
    // not counter-evidence, even when an explicit decision is being undone.
    if (exact || (specs && vote)) {
      const reasons = ['building', 'floor', 'area', 'sameFootprint', 'sameSource']
      if (a.p.town && b.p.town && a.p.numbers.length && b.p.numbers.length) reasons.push('address')
      if (a.p.room && b.p.room) reasons.push('room')
      if (exact) reasons.push(a.details.kind === 'rent' ? 'rentPrice' : 'salePrice')
      if (vote) reasons.push('manualReview')
      const block = reflection(a.plans, b.plans)
      if (block) {
        visualVeto.add(k)
        reasons.push(block)
        const affected = block === 'mirrorPlan' ? mirrors : checking
        affected.add(a.id)
        affected.add(b.id)
      }
      const eligible = !!exact && !vote && !block
      if (eligible) exactEdges.push([a.id, b.id])
      localChecks.push((decisions) => {
        const decision = eligible ? decisions.get(a.id) : undefined
        if (decision) reasons.push(decision)
        recordPair(decision === 'exactListing', reasons, price?.day)
      })
      return
    }

    if (inconsistent(a, b)) return
    const cohort = same && peers.get(a.id)?.has(b.id) ? peers.get(a.id) : undefined
    const { plan, photos, planConflict } = mediaEvidence(a, b, homes, cohort)
    const signature = same && saleSignature(a, b)
    const saleQuote = price ?? (signature ? read(a.id, b.id, prior?.day) : undefined)
    const sale = signature && !!saleQuote && saleQuote.rent === saleQuote.otherRent
    const score = compare(a.p, b.p, plan, sale)
    if (!score && !vote) return
    const block = suumo && score?.state === 'auto' ? reflection(a.plans, b.plans) : undefined
    if (block || (!suumo && planConflict)) visualVeto.add(k)
    const evaluate = () => {
      const reasons = score?.reasons ?? (JSON.parse(vote!.reasons) as string[])
      const quote =
        saleQuote ??
        (a.details.kind === 'rent' && b.details.kind === 'rent' ? read(a.id, b.id, prior?.day) : undefined)
      const unique = uncontested(a, b, homes, groups, cohort)
      const strong = classifyPair(a, b, reasons, quote, unique, photos, !suumo && planConflict)
      if (plan && cohort && specificPlan(a, b, homes, cohort)) reasons.push('specificPlan')
      const suggest = same && siteEvidence(a, b, reasons, unique, sale, (cohort?.size ?? 0) > 2)
      if (block) reasons.push(block)
      // A verified matching room number remains independent evidence.
      // SUUMO photos and similar plans can only suggest a manual review.
      const proof = score?.state === 'auto' || (!suumo && strong)
      if (vote?.state === 'pending' && !reasons.includes('manualReview')) reasons.push('manualReview')
      if (!vote && !proof && (a.details.kind !== b.details.kind || (same && !plan && !suggest))) return
      recordPair(proof && !vote && !visualVeto.has(k), reasons, quote?.day)
    }
    if (same) evaluate()
    else cross.push(evaluate)

    function recordPair(automatic: boolean, reasons: string[], evidenceDay?: string) {
      const pair: Pair = {
        a,
        b,
        state: automatic ? 'confirmed' : 'pending',
        automatic,
        reasons: JSON.stringify([...new Set(reasons)]),
        evidenceDay,
        at:
          vote?.at ??
          (prior?.automatic === automatic && prior.state === (automatic ? 'confirmed' : 'pending')
            ? prior.at
            : now),
      }
      if (automatic) {
        if (same) {
          localProof.add(k)
          if (evidenceDay) proofs.push(pair)
        }
        auto.push(pair)
      } else pending.push(pair)
    }
  }
  for (let i = 0; i < homes.length; i++)
    for (let j = i + 1; j < homes.length; j++) propose(homes[i], homes[j])
  const decisions = exactGroupDecisions(exactEdges, mirrors, checking)
  for (const finish of localChecks) finish(decisions)
  const priority = (p: Pair) => (p.reasons.includes('"room"') ? 2 : p.reasons.includes('"photo2"') ? 1 : 0)
  function apply() {
    for (const pair of auto.sort((p, q) => priority(q) - priority(p))) {
      if (groups.get(pair.a.id) === groups.get(pair.b.id)) continue
      if (!join(pair)) pending.push({ ...pair, automatic: false, state: 'pending' })
    }
    auto.length = 0
  }
  apply()
  for (const evaluate of cross) evaluate()
  apply()
  const units = new Map<string, string>()
  for (const group of new Set(groups.values())) {
    const representative = group.map((h) => h.id).sort()[0]
    for (const h of group) units.set(h.id, representative)
  }
  // Show one suggestion per pair of units, favouring explicit undo and the most evidence.
  const seen = new Set<string>()
  const rank = (p: Pair) =>
    Number(review.has(key(p.a.id, p.b.id))) * 1000 +
    Number(p.reasons.includes('"mirrorPlan"')) * 500 +
    (p.a.details.source === p.b.details.source ? (p.a.details.source === 'SUUMO' ? 200 : 100) : 0) +
    JSON.parse(p.reasons).length
  for (const pair of pending.sort((p, q) => rank(q) - rank(p))) {
    const a = groups.get(pair.a.id)!,
      b = groups.get(pair.b.id)!
    const k = key(units.get(pair.a.id)!, units.get(pair.b.id)!)
    if (a === b || seen.has(k) || !compatible(a, b, false)) continue
    seen.add(k)
    output.push(pair)
  }
  return {
    units,
    output,
    extra: proofs.filter((p) => groups.get(p.a.id) === groups.get(p.b.id) && !output.includes(p)),
  }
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
      OR EXISTS(SELECT 1 FROM image_links x JOIN unit_index v ON x.listing_id=v.id
                WHERE x.digest=i.digest AND v.building<>u.building)
      OR (i.rowid=(SELECT min(rowid) FROM image_links z WHERE z.listing_id=i.listing_id AND z.kind='photo')
          AND EXISTS(SELECT 1 FROM image_jobs j WHERE j.listing_id=i.listing_id AND j.slot=1 AND j.url LIKE '%_go.jpg' AND j.state='saved')
          AND NOT EXISTS(SELECT 1 FROM image_links q JOIN exterior_photos USING(digest) WHERE q.listing_id=i.listing_id))
    ) shared FROM unit_index u JOIN image_links i ON i.listing_id=u.id
    JOIN photo_signatures s USING(digest) WHERE i.kind='photo' AND u.building=? AND s.pixels IS NOT NULL`)
  const read = priceReader(db)
  const reflection = reflectionReader(db)
  const decisions = db.prepare(
    'SELECT v.* FROM unit_index u JOIN match_votes v ON v.a=u.id WHERE u.building=? ORDER BY v.at',
  )
  const old = db.prepare(
    `SELECT a,b,at,day,automatic,state,
      (instr(reasons,'"mirrorPlan"') OR instr(reasons,'"mirrorPeer"') OR instr(reasons,'"checkingMirror"')) held
      FROM match_pairs LEFT JOIN match_evidence USING(a,b) WHERE building=?`,
  )
  const remove = db.prepare('DELETE FROM match_pairs WHERE building=?')
  const save = db.prepare('INSERT INTO match_pairs VALUES(?,?,?,?,?,?,?,?)')
  const setUnit = db.prepare('UPDATE unit_index SET unit_id=? WHERE id=? AND unit_id<>?')
  const proof = db.prepare('INSERT INTO match_evidence VALUES(?,?,?)')
  const peers = db.prepare('SELECT a,b,day FROM match_peer_days WHERE building=?')
  const clearPeers = db.prepare('DELETE FROM match_peer_days WHERE building=?')
  const savePeer = db.prepare('INSERT INTO match_peer_days VALUES(?,?,?,?)')
  const previous = new Map<string, Prior>()
  for (const bucket of buckets) {
    for (const r of old.all(bucket))
      previous.set(key(String(r.a), String(r.b)), {
        at: String(r.at),
        day: (r.automatic || r.held) && r.day ? String(r.day) : undefined,
        state: String(r.state),
        automatic: !!r.automatic,
      })
    for (const r of peers.all(bucket))
      previous.set(key(String(r.a), String(r.b)), {
        at: new Date().toISOString(),
        day: String(r.day),
        automatic: true,
        state: 'confirmed',
      })
    clearPeers.run(bucket)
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
    const { units, output, extra } = reconcile(
      homes,
      decisions.all(bucket) as unknown as Decision[],
      previous,
      read,
      reflection,
    )
    for (const p of extra) savePeer.run(bucket, p.a.id, p.b.id, p.evidenceDay!)
    for (const [id, unit] of units) setUnit.run(unit, id, unit)
    for (const r of output) {
      const search = plain(
        [r.a, r.b]
          .map((h) => [h.details.building, h.details.address, h.details.source, h.details.room].join(' '))
          .join(' '),
      )
      save.run(r.a.id, r.b.id, bucket, r.state, +r.automatic, r.reasons, r.at, search)
      if (r.evidenceDay) proof.run(r.a.id, r.b.id, r.evidenceDay)
    }
  }
  const assign = db.prepare(assignPages('WHERE m.building=?'))
  for (const bucket of buckets) assign.run(bucket)
  db.exec('DELETE FROM match_dirty')
}

export function reviewMatch(db: DatabaseSync, input: unknown) {
  const { a, b, action, state, members } = record(input)
  if (members !== undefined) {
    if (
      action !== 'confirm' ||
      state !== 'pending' ||
      a !== undefined ||
      b !== undefined ||
      !Array.isArray(members) ||
      members.length < 3 ||
      members.some((id) => typeof id !== 'string') ||
      new Set(members).size !== members.length
    )
      throw new ApiError(400, 'invalid_input')
    const ids = [...members].sort()
    const building = db.prepare('SELECT building FROM unit_index WHERE id=?').get(ids[0])?.building
    if (!building) throw new ApiError(409, 'stale_match')
    const group = suumoGroups(db, String(building)).find(
      (g) => g.members.length === ids.length && g.members.every((id, i) => id === ids[i]),
    )
    if (!group) throw new ApiError(409, 'stale_match')
    // Record a spanning tree in this write transaction. Every edge can be
    // undone through the normal review page, without rewriting any listing.
    const now = new Date().toISOString()
    const vote = db.prepare("INSERT OR REPLACE INTO match_votes VALUES(?,?,'confirmed',?,?)")
    const log = db.prepare("INSERT INTO match_log VALUES(?,?,'confirm','pending',?)")
    for (const link of group.links)
      if (link.a === ids[0]) {
        vote.run(link.a, link.b, JSON.stringify(link.reasons), now)
        log.run(link.a, link.b, now)
      }
    db.prepare('INSERT OR IGNORE INTO match_dirty VALUES(?)').run(ids[0])
    syncMatches(db)
    const unit = db.prepare('SELECT unit_id FROM unit_index WHERE id=?')
    if (new Set(ids.map((id) => unit.get(id)?.unit_id)).size !== 1) throw new ApiError(409, 'match_conflict')
    return { ok: true }
  }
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
