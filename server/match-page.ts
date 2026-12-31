import type { DatabaseSync } from 'node:sqlite'
import { activeFilterCount, parsePropertyFilters, type PropertyFilters } from '../src/property-filters.ts'
import { ApiError } from './model.ts'

type State = 'pending' | 'confirmed' | 'excluded'
type Row = {
  a: string
  b: string
  state: State
  automatic: number
  reasons: string
  at: string
  day: string | null
}
type Candidate = Row & { eligible: number; visible: number; watched: number }
type Group = { members: string[]; links: ReturnType<typeof link>[] }
const joins = ' JOIN listings x ON p.a=x.id JOIN listings y ON p.b=y.id'
const fields = 'p.a,p.b,p.state,p.automatic,p.reasons,p.at,e.day'
const evidence = ' LEFT JOIN match_evidence e ON p.a=e.a AND p.b=e.b'
const same = "json_extract(x.details,'$.source')=json_extract(y.details,'$.source')"
const suumo = "json_extract(x.details,'$.source')='SUUMO' AND json_extract(y.details,'$.source')='SUUMO'"
const pendingOrder = `max(x.watch,y.watch) DESC, CASE WHEN ${suumo} THEN 0 WHEN ${same} THEN 1 ELSE 2 END,
  json_array_length(p.reasons) DESC,p.at DESC,p.a,p.b`

function link(r: Row) {
  return {
    a: r.a,
    b: r.b,
    reasons: JSON.parse(r.reasons) as string[],
    ...(r.day ? { evidenceDay: r.day } : {}),
  }
}

// Mark visibility before folding, but always test the full component. A filter
// must never hide an ambiguous neighbour or reduce a decision to a partial group.
function candidates(db: DatabaseSync, where = '1', binds: string[] = [], building?: string) {
  return db
    .prepare(
      `SELECT ${fields}, (${where}) visible, max(x.watch,y.watch) watched,
        (json_extract(x.details,'$.kind')=json_extract(y.details,'$.kind')
         AND NOT EXISTS (SELECT 1 FROM unit_index u WHERE u.unit_id=ux.unit_id AND u.id<>p.a)
         AND NOT EXISTS (SELECT 1 FROM unit_index u WHERE u.unit_id=uy.unit_id AND u.id<>p.b)) eligible
       FROM match_pairs p${joins}${evidence}
       JOIN unit_index ux ON ux.id=p.a JOIN unit_index uy ON uy.id=p.b
       WHERE p.state='pending' AND ${suumo}${building == null ? '' : ' AND p.building=?'}
       ORDER BY ${pendingOrder}`,
    )
    .all(...binds, ...(building == null ? [] : [building])) as unknown as Candidate[]
}

function completeGroups(rows: Candidate[]) {
  const graph = new Map<string, Candidate[]>()
  for (const row of rows) {
    for (const id of [row.a, row.b]) {
      if (!graph.has(id)) graph.set(id, [])
      graph.get(id)!.push(row)
    }
  }
  const groups: Group[] = []
  for (const start of graph.keys()) {
    const ids = new Set([start])
    const edges = new Set<Candidate>()
    for (const id of ids) {
      for (const edge of graph.get(id)!) {
        ids.add(edge.a)
        ids.add(edge.b)
        edges.add(edge)
      }
      graph.delete(id)
    }
    // The pair primary key and a<b constraint make this a complete-graph test.
    if (ids.size < 3 || edges.size !== (ids.size * (ids.size - 1)) / 2) continue
    if (Array.from(edges).some((e) => !e.eligible)) continue
    const links = Array.from(edges, link)
    if (links.some((l) => l.reasons.includes('manualReview'))) continue
    groups.push({ members: [...ids].sort(), links })
  }
  return groups
}

export function suumoGroups(db: DatabaseSync, building?: string) {
  return completeGroups(candidates(db, '1', [], building))
}

type ReviewGroup = { ids: string[]; links: Group['links'] }

// A single definition of the review queue for the UI, the detail collector
// and the image downloader. Do not drop members when folding suggestions.
function* reviewRows(db: DatabaseSync, where = '1', binds: string[] = []) {
  const rows = candidates(db, where, binds)
  const groups = new Map<string, Group>()
  for (const group of completeGroups(rows)) for (const id of group.members) groups.set(id, group)
  // Within the watched and unwatched sections, surface multi-ad work first.
  rows.sort((a, b) => b.watched - a.watched || Number(groups.has(b.a)) - Number(groups.has(a.a)))
  const seen = new Set<Group>()
  for (const row of rows) {
    if (!row.visible) continue
    const group = groups.get(row.a)
    if (group && seen.has(group)) continue
    if (group) seen.add(group)
    const links = group?.links ?? [link(row)]
    const mirror = links.some((l) => l.reasons.includes('mirrorPlan'))
    const ready =
      mirror ||
      links.every(
        ({ reasons: r }) =>
          r.includes('manualReview') ||
          (r.includes('floor') &&
            !r.includes('priceConflict') &&
            !r.includes('feeConflict') &&
            (r.includes('salePrice') || r.includes('rentPrice'))),
      )
    yield { row, group, links, ready, mirror }
  }
}

// Count gaps in the same groups the reviewer sees. Treating every edge as a
// separate pair would promote a group that still needs several detail pages.
export function saleReviewGroups(db: DatabaseSync) {
  const groups: { ids: string[]; sameTerms: boolean }[] = []
  for (const { row, group, links } of reviewRows(db, "json_extract(x.details,'$.kind')='sale'")) {
    const sameTerms = links.every(
      ({ reasons }) => reasons.includes('salePrice') && reasons.includes('sameFootprint'),
    )
    groups.push({ ids: group?.members ?? [row.a, row.b], sameTerms })
  }
  return groups
}

export function priorityListings(db: DatabaseSync, purpose: 'images' | 'rent' = 'images') {
  const ids = new Map<string, number>()
  const pending: string[][] = []
  const ordinary: string[][] = []
  const filter = purpose === 'rent' ? "json_extract(x.details,'$.kind')='rent'" : '1'
  for (const { row, group, ready } of reviewRows(db, filter)) {
    const members = group?.members ?? [row.a, row.b]
    if (ready) pending.push(members)
    else if (purpose === 'rent') ordinary.push(members)
  }
  // Keep checking exact-price merges alongside pending reviews. An agency
  // may publish a room number or a mirror plan that later separates the unit.
  const merged = db
    .prepare(
      `WITH exact AS (
        SELECT a,b FROM match_pairs
        WHERE state='confirmed' AND automatic=1 AND instr(reasons,'"exactListing"')>0
      )
      SELECT json_group_array(id ORDER BY id) members
      FROM (SELECT a id FROM exact UNION SELECT b id FROM exact) JOIN unit_index USING(id)
      GROUP BY unit_id ORDER BY count(*) DESC,unit_id`,
    )
    .all()
    .map((r) => JSON.parse(String(r.members)) as string[])
  // Rental details cover all unresolved candidates before rechecking merges.
  // Images keep their separate, multi-ad-first ranking.
  const groups =
    purpose === 'rent'
      ? [...pending, ...ordinary, ...merged]
      : [...pending, ...merged].sort((a, b) => Number(b.length > 2) - Number(a.length > 2))
  groups.forEach((members, rank) => {
    for (const id of members) if (!ids.has(id)) ids.set(id, rank)
  })
  return JSON.stringify([...ids])
}

function reviewEvidence(db: DatabaseSync, groups: ReviewGroup[]) {
  const rows = db
    .prepare(
      `SELECT l.id, json_extract(l.details,'$.kind')='rent' rent,
    json_extract(l.details,'$.direction') direction, rd.state='read' reviewed,
    EXISTS(SELECT 1 FROM image_links i WHERE i.listing_id=l.id AND i.kind='plan') plan,
    EXISTS(SELECT 1 FROM image_links i WHERE i.listing_id=l.id AND i.kind='photo') photo,
    (SELECT count(*) FILTER (WHERE j.state='pending') FROM image_jobs j WHERE j.listing_id=l.id) pending
    FROM json_each(?) selected CROSS JOIN listings l ON selected.value=l.id
    LEFT JOIN rent_details rd ON rd.listing_id=l.id`,
    )
    .all(JSON.stringify([...new Set(groups.flatMap((g) => g.ids))]))
  const items = new Map(rows.map((r) => [String(r.id), r]))
  const missing = (field: string) => groups.filter((g) => g.ids.some((id) => !items.get(id)?.[field])).length
  const reason = (code: string) => groups.filter((g) => g.links.some((l) => l.reasons.includes(code))).length
  return {
    groups: groups.length,
    multi: groups.filter((g) => g.ids.length >= 3).length,
    rent: groups.filter((g) => items.get(g.ids[0])?.rent).length,
    rentalAds: rows.filter((r) => r.rent).length,
    reviewedRent: rows.filter((r) => r.reviewed).length,
    missingPlan: missing('plan'),
    missingPhoto: missing('photo'),
    missingDirection: missing('direction'),
    planConflict: reason('planConflict'),
    mirrorPlan: reason('mirrorPlan'),
    ambiguous: reason('ambiguous'),
    queued: groups.filter((g) => g.ids.some((id) => items.get(id)?.pending)).length,
    pendingImages: rows.reduce((n, r) => n + Number(r.pending), 0),
  }
}

function suumoTotals(db: DatabaseSync) {
  // Scan the small unit index first. Only load source/kind for repeated units.
  const row = db
    .prepare(
      `
    WITH repeated AS MATERIALIZED (
      SELECT unit_id FROM unit_index GROUP BY unit_id HAVING count(*)>=2
    ), grouped AS (
      SELECT u.unit_id,json_extract(l.details,'$.kind') kind,count(*) n
      FROM repeated r JOIN unit_index u USING(unit_id) JOIN listings l ON l.id=u.id
      WHERE json_extract(l.details,'$.source')='SUUMO'
      GROUP BY u.unit_id,kind HAVING count(*)>=2
    )
    SELECT count(*) units,coalesce(sum(n),0) ads,count(*) FILTER (WHERE n>=3) multi FROM grouped`,
    )
    .get()!
  return { units: Number(row.units), ads: Number(row.ads), multi: Number(row.multi) }
}

export function matchPage(db: DatabaseSync, params: URLSearchParams, get: (id: string) => unknown) {
  // One read snapshot for counts, group membership and page contents, even
  // when the collector is adding new images on a separate connection.
  if (db.isTransaction) return readPage(db, params, get)
  db.exec('BEGIN')
  try {
    return readPage(db, params, get)
  } finally {
    db.exec('ROLLBACK')
  }
}

function readPage(db: DatabaseSync, params: URLSearchParams, get: (id: string) => unknown) {
  const state = params.get('state') ?? 'pending'
  const method = params.get('method') || 'all'
  const scope = params.get('scope') ?? 'all'
  const mirrorOnly = scope === 'suumo' && params.get('priority') === 'mirror'
  const priorityOnly = scope === 'suumo' && params.get('priority') === '1'
  const q = (params.get('q') || '').slice(0, 180).normalize('NFKC').replace(/\s/g, '').toLowerCase()
  const offset = Number(params.get('offset') || 0)
  const limit = Number(params.get('limit') || 12)
  if (
    !['pending', 'confirmed', 'excluded'].includes(state) ||
    !['all', 'auto', 'manual'].includes(method) ||
    !['suumo', 'same', 'cross', 'all'].includes(scope) ||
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
  let where = '1'
  const binds: string[] = []
  if (q) {
    where += ' AND instr(p.search,?)>0'
    binds.push(q)
  }
  const listing = params.get('listing')
  if (listing) {
    const unit = 'SELECT id FROM unit_index WHERE unit_id=(SELECT unit_id FROM unit_index WHERE id=?)'
    where += ` AND (p.a IN (${unit}) OR p.b IN (${unit}))`
    binds.push(listing, listing)
  }
  const filtered = activeFilterCount(filters) > 0
  if (filtered) {
    where += ' AND matches_property_pair(x.details,y.details,?)'
    binds.push(JSON.stringify(filters))
  }
  const counts = { pending: 0, confirmed: 0, excluded: 0 }
  const selected: { row: Row; group?: Group }[] = []
  const priority: ReviewGroup[] = []
  let priorityCount = 0
  let mirrorCount = 0
  if (scope === 'suumo') {
    for (const { row, group, ready, links, mirror } of reviewRows(db, where, binds)) {
      if (ready) priority.push({ ids: group?.members ?? [row.a, row.b], links })
      // Filter after folding. A mirror may be on a different pair from the
      // one that matched a station, listing or text filter.
      const index = mirrorOnly ? mirrorCount : priorityOnly ? priorityCount : counts.pending
      const visible = mirrorOnly ? mirror : !priorityOnly || ready
      if (state === 'pending' && visible && index >= offset && selected.length < limit)
        selected.push({ row, group })
      counts.pending++
      if (ready) priorityCount++
      if (mirror) mirrorCount++
    }
    where += ` AND ${suumo} AND p.state<>'pending'`
  } else if (scope === 'same') where += ` AND ${same}`
  else if (scope === 'cross') where += ` AND NOT (${same})`

  // Counts span both confirmation methods, while total follows the selected method.
  const byMethod =
    state === 'confirmed' && method !== 'all' ? (method === 'auto' ? 'p.automatic=1' : 'p.automatic=0') : '1'
  const from = `FROM match_pairs p${filtered || scope !== 'all' ? joins : ''}`
  let total =
    state === 'pending' ? (mirrorOnly ? mirrorCount : priorityOnly ? priorityCount : counts.pending) : 0
  for (const r of db
    .prepare(
      `SELECT p.state,count(*) n,count(*) FILTER (WHERE ${byMethod}) selected
       ${from} WHERE ${where} GROUP BY p.state`,
    )
    .all(...binds)) {
    counts[r.state as State] = Number(r.n)
    if (r.state === state) total = Number(r.selected)
  }
  if (state !== 'pending' || scope !== 'suumo') {
    const source = state === 'pending' ? 'FROM match_pairs p' + joins : from
    const order = state === 'pending' ? pendingOrder : 'p.at DESC,p.a,p.b'
    const rows = db
      .prepare(
        `SELECT ${fields} ${source}${evidence} WHERE ${where} AND p.state=? AND ${byMethod}
         ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .all(...binds, state, limit, offset) as unknown as Row[]
    for (const row of rows) selected.push({ row })
  }
  const automaticCount = Number(
    db.prepare("SELECT count(*) n FROM match_pairs WHERE state='confirmed' AND automatic=1").get()?.n,
  )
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
  const size = db.prepare(`SELECT count(*) n FROM page_members m JOIN page_members other
    ON m.unit_id=other.unit_id AND m.kind=other.kind WHERE m.id=?`)
  const offers = new Map<string, unknown>()
  const offer = (id: string) => {
    if (!offers.has(id)) offers.set(id, get(id))
    return offers.get(id)
  }
  return {
    counts,
    priorityCount,
    evidence: scope === 'suumo' && state === 'pending' ? reviewEvidence(db, priority) : undefined,
    stations,
    automaticCount,
    suumo: suumoTotals(db),
    total,
    items: selected.map(({ row, group }) => ({
      ...link(row),
      a: offer(row.a),
      b: offer(row.b),
      sizeA: Number(size.get(row.a)!.n),
      sizeB: Number(size.get(row.b)!.n),
      state: row.state,
      automatic: !!row.automatic,
      at: row.at,
      ...(group && { members: group.members.map(offer), links: group.links }),
    })),
  }
}
