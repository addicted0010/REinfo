import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultDataDir } from '../server/storage.ts'

const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', timeStyle: 'medium' })
const totals = () => ({ attempts: 0, firstAttempts: 0, http2xx: 0, usable: 0, pending: 0 })

export function suumoReport(db: DatabaseSync, from: string, through: string) {
  for (const day of [from, through]) {
    if (
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw Error('Expected YYYY-MM-DD')
  }
  if (from > through) throw Error('Start date must precede or equal the end date')

  // Tokyo calendar days are assigned at dispatch. Include failed attempts and
  // retries in sequence numbers, even when collection restarts during the day.
  const requests = db.prepare(`
    SELECT started_ms,resource,attempt,status,elapsed_ms,bytes,retry_after_ms,outcome,code,parse_issue
    FROM suumo_requests WHERE day=? ORDER BY id`)
  function summarize(day: string) {
    const html = totals(),
      list = totals(),
      detail = totals(),
      robots = totals()
    const image = totals(),
      imageRobots = totals(),
      after1000 = totals()
    const groups = new Map(Object.entries({ list, detail, robots, image, 'image-robots': imageRobots }))
    type Sample = {
      time: string
      htmlNo?: number
      siteNo?: number
      attempt: number
      elapsedMs: number | null
      bytes?: number
      retryAfterMs?: number
    }
    const around1000 = []
    const issues = new Map<string, { count: number; first: Sample; last: Sample }>()
    for (const row of requests.iterate(day)) {
      const resource = String(row.resource)
      const group = groups.get(resource)
      if (!group) throw Error('Unknown SUUMO request resource')
      const page = group === list || group === detail
      const attempt = Number(row.attempt)
      const status = Number(row.status)
      const usable = row.outcome === 'ok' && !row.parse_issue
      function record(target: ReturnType<typeof totals>) {
        target.attempts++
        if (attempt === 1) target.firstAttempts++
        if (status >= 200 && status < 300) target.http2xx++
        if (usable) target.usable++
        if (row.outcome === 'pending') target.pending++
      }
      record(group)
      if (page) {
        record(html)
        if (html.attempts > 1000) record(after1000)
      }
      const siteNo = html.attempts + robots.attempts
      const near =
        (page && html.attempts >= 999 && html.attempts <= 1001) ||
        ((page || group === robots) && siteNo === 1000)
      if (!near && usable) continue
      const sample = {
        time: clock.format(Number(row.started_ms)),
        attempt,
        elapsedMs: row.elapsed_ms == null ? null : Number(row.elapsed_ms),
        bytes: row.bytes == null ? undefined : Number(row.bytes),
        retryAfterMs: row.retry_after_ms == null ? undefined : Number(row.retry_after_ms),
        htmlNo: page ? html.attempts : undefined,
        siteNo: page || group === robots ? siteNo : undefined,
      }
      const result = [
        resource,
        row.status,
        row.parse_issue ? 'parse' : row.outcome,
        row.code,
        row.parse_issue,
      ]
        .filter(Boolean)
        .join(' ')
      if (near) around1000.push({ ...sample, result })
      if (!usable) {
        const issue = issues.get(result)
        if (issue) {
          issue.count++
          issue.last = sample
        } else issues.set(result, { count: 1, first: sample, last: sample })
      }
    }
    const siteAttempts = html.attempts + robots.attempts
    return {
      day,
      hasLog: siteAttempts + image.attempts + imageRobots.attempts > 0,
      siteAttempts,
      html,
      list,
      detail,
      robots,
      image,
      imageRobots,
      around1000,
      after1000,
      issues: Object.fromEntries(issues),
    }
  }
  const days = []
  for (let time = Date.parse(from); time <= Date.parse(through); time += 86400000)
    days.push(summarize(new Date(time).toISOString().slice(0, 10)))
  return { timeZone: 'Asia/Tokyo', days }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 2) throw Error('Usage: node scripts/suumo-report.ts YYYY-MM-DD YYYY-MM-DD')
  const file = join(process.env.REINFO_DATA_DIR || defaultDataDir, 'db', 'reinfo.sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    console.log(JSON.stringify(suumoReport(db, args[0], args[1]), null, 2))
  } finally {
    db.close()
  }
}
