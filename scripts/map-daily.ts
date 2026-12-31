// Tokyo 12:30 incremental search. Without --apply, inspect only: no browser,
// assignments, catalog writes or files. The browser is lazy even in apply mode.
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import type { References } from '../src/locations.ts'
import { batchWindow, dailyBatch, DEFAULT_DAILY_LIMIT, recordChecks, reviewKey, tokyoDay } from './map-batch.ts'
import {
  checksFile, csvCell, days, historyFile, listingRows, loadReferences, localDir,
  mapCatalog, openCatalog, save, verified,
} from './map-catalog.ts'
import { lookup, targetFor, type Search } from './map-lookup.ts'
import { candidateName, parsePlaceURL, type GooglePlace } from './map-confirm.ts'
import { openMapBrowser } from './map-browser.ts'
import { saveReviewedPoints } from './map-store.ts'
import { searchRate } from './map_search_rate.ts'

type Receipt = {
  name: string
  district: string
  ids: string[]
  reason: string
  queries: string[]
  candidates: { title: string; url: string; address?: string }[]
  place?: GooglePlace
}
type Entry = { key: string; day: string; status: 'review' | 'confirmed'; evidence: Receipt }

function history(db: DatabaseSync): Entry[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='map_search_decisions'").get()) return []
  return db.prepare('SELECT * FROM map_search_decisions ORDER BY day DESC, key').all().map((r) => ({
    key: String(r.key), day: String(r.day), status: r.status as Entry['status'], evidence: JSON.parse(String(r.evidence)),
  }))
}

function register(db: DatabaseSync, row: Entry) {
  db.exec(`CREATE TABLE IF NOT EXISTS map_search_decisions (
    key TEXT PRIMARY KEY, day TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('review','confirmed')),
    evidence TEXT NOT NULL CHECK(json_valid(evidence))
  ) STRICT`)
  db.prepare('INSERT INTO map_search_decisions(key,day,status,evidence) VALUES(?,?,?,?)')
    .run(row.key, row.day, row.status, JSON.stringify(row.evidence))
}

// One line per group, with links back to the place page or a fresh manual search.
// Do not put private listing IDs, prices, or apartment numbers in these exports.
async function exportDecisions(dir: string, entries: Entry[], catalog: ReturnType<typeof mapCatalog>) {
  for (const status of ['review', 'confirmed'] as const) {
    const table: (string | number)[][] = [[
      '东京日期','楼名','区町丁目','挂牌数','理由','实际查询','Google 地点名','地点地址',
      '候选纬度','候选经度','Google 地点链接','按楼名复查','其他候选',
    ]]
    for (const { key, day, status: kind, evidence: e } of entries) {
      if (status !== kind) continue
      const current = catalog.groups.get(key)
      if (kind === 'review' && !current?.rows.some((l) => e.ids.includes(l.id))) continue
      const pin = e.place ?? e.candidates.at(-1)
      const coord = pin && parsePlaceURL(pin.url)
      const others = [...new Set(e.candidates.filter((c) => c.url !== pin?.url).map((c) => c.title + ' ' + c.url))]
      table.push([
        day, e.name, e.district, e.ids.length, e.reason, e.queries.join(' / '), pin?.title ?? '', pin?.address ?? '',
        coord?.lat ?? '', coord?.lng ?? '', pin?.url ?? '',
        'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(e.name), others.join(' | '),
      ])
    }
    await save(dir, 'map-google-' + status + '.csv', '\uFEFF' + table.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n')
  }
}

type Options = {
  db: DatabaseSync
  refs: References
  dir: string
  check: () => void
  search: Search
  apply: boolean
  now?: () => Date
}

export async function runDaily({ db, refs, dir, check, search, apply, now = () => new Date() }: Options) {
  check()
  const day = tokyoDay(now())
  const catalog = mapCatalog(listingRows(db), refs)
  const { groups, queue, leads, matched } = catalog
  const [prior, previousChecks] = await Promise.all([days(dir, historyFile), days(dir, checksFile)])
  const log = history(db)
  // Recover even if a run was interrupted after COMMIT but before a JSON rename.
  let checked = { ...previousChecks }
  for (const row of log) checked[row.key] = row.day
  const pending = queue.filter((item) => !checked[reviewKey(item)] && !verified.has(reviewKey(item)))
  const assigned = pending.length ? dailyBatch(pending, leads, prior, day, DEFAULT_DAILY_LIMIT, checked) : prior
  const { eligible } = batchWindow(pending, assigned, checked, day)
  const report = {
    day, pending: pending.length, eligible: eligible.length, completed: 0, confirmed: 0,
    listings: 0, review: 0, failures: 0, lastFailure: '', stopped: '', remaining: pending.length,
  }
  if (!apply) return report
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
  if (assigned !== prior) await save(dir, historyFile, json(assigned))
  const occupied = new Map([...matched].map(([xy, v]) => [xy, { district: v.district, names: [...v.names] }]))
  const resolvedKeys = new Set([...matched.values()].flatMap((g) =>
    [...g.names].map((name) => reviewKey({ name, district: g.district }))))
  let errors = 0
  for (const [i, item] of eligible.entries()) {
    if (tokyoDay(now()) !== day) { report.stopped = '已跨东京日期，剩余任务留待下次执行'; break }
    const key = reviewKey(item)
    const group = groups.get(key)!
    const target = targetFor(group, refs)
    // Existing pins prove the name is not new, but they may belong to another wing.
    const result = resolvedKeys.has(key)
      ? { status: 'review' as const, reason: '同名组已有部分挂牌绑定楼栋，需单独核对其余挂牌', queries: [], candidates: [] }
      : await lookup(group, target, search)
    if (result.status !== 'confirmed' && result.status !== 'review') {
      report.failures++
      report.lastFailure = result.reason
      if (result.status === 'error' && ++errors < 3) continue
      report.stopped = result.reason
      break
    }
    errors = 0
    const { name, district } = target
    const { reason, candidates, queries } = result
    const evidence: Receipt = { name, district, ids: group.rows.map(l => l.id), reason, queries, candidates }
    const entry: Entry = { key, day: tokyoDay(now()), status: result.status, evidence }
    if (result.status === 'confirmed') {
      const { lat, lng } = result.writes[0].point
      const xy = lat + ',' + lng
      const other = occupied.get(xy)
      evidence.place = result.place
      if (other && (other.district !== district || !other.names.some(n => candidateName(target, n)))) {
        entry.status = 'review'
        evidence.reason = '标记与另一楼名共用，需排除不同分栋'
      } else occupied.set(xy, { district, names: target.names })
    }
    const writes = result.status === 'confirmed' && entry.status === 'confirmed' ? result.writes : []
    const updated = recordChecks(assigned, checked, entry.day, [key], day)
    saveReviewedPoints(db, writes, check, () => register(db, entry))
    checked = updated
    log.unshift(entry)
    report.completed++
    report.remaining--
    report[entry.status]++
    report.listings += writes.length
    if ((i + 1) % 80 === 0) await save(dir, checksFile, json(checked))
  }
  if (report.completed || log.some((row) => previousChecks[row.key] !== row.day))
    await save(dir, checksFile, json(checked))
  await exportDecisions(dir, log, catalog)
  await save(dir, 'map-google-last.json', json(report))
  return report
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' } } })
  const apply = !!values.apply
  process.umask(0o077)
  if (apply) await mkdir(localDir, { recursive: true, mode: 0o700 })
  // This separate connection holds no lock on listings during browser searches.
  // SQLite releases the run lock automatically if the process dies.
  const lock = apply ? new DatabaseSync(join(localDir, 'map-google-run.sqlite')) : undefined
  let catalog: ReturnType<typeof openCatalog> | undefined
  let limits: DatabaseSync | undefined
  let browser: Awaited<ReturnType<typeof openMapBrowser>> | undefined
  try {
    lock?.exec('BEGIN IMMEDIATE')
    catalog = openCatalog(!apply)
    const refs = await loadReferences()
    const search: Search = async (query) => {
      if (!browser) {
        limits = new DatabaseSync(join(localDir, 'map-search-rate.sqlite'))
        browser = await openMapBrowser(searchRate(limits))
      }
      return browser.search(query)
    }
    const report = await runDaily({ ...catalog, refs, dir: localDir, search, apply })
    console.log(JSON.stringify({ ...report, apply, rate: limits && searchRate(limits).status() }))
    if (apply) execFileSync(process.execPath, [join(import.meta.dirname, 'map_search_queue.ts')], { stdio: 'inherit' })
    if (report.failures || report.stopped) process.exitCode = 1
  } finally {
    await browser?.close()
    limits?.close()
    catalog?.db.close()
    lock?.close()
  }
}

if (import.meta.main) await main()
