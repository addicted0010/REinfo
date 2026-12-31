import type { Listing, Observation } from './types.ts'
import { unitKey } from './units.ts'

export type Histories = Record<string, Observation[]>

const dayMs = 86_400_000

export function recordedDays(listings: Listing[], histories: Histories, today: string): string[] {
  // Many thousands of listings share each capture day. Collapse these and
  // sweep overlapping ranges once, keeping gaps between observations empty.
  const ranges = new Map<string, string>()
  for (const { id } of listings) {
    if (!Object.hasOwn(histories, id)) continue
    for (const { date, end = date } of histories[id]) {
      if ((ranges.get(date) ?? '') < end) ranges.set(date, end)
    }
  }
  const days: string[] = []
  const limit = Date.parse(today)
  let next = -Infinity
  for (const start of [...ranges.keys()].sort()) {
    if (start > today) break
    const end = ranges.get(start)!
    const stop = end.length === 7 ? Date.UTC(+end.slice(0, 4), +end.slice(5), 0) : Date.parse(end)
    next = Math.max(next, Date.parse(start))
    for (; next <= stop && next <= limit; next += dayMs) days.push(new Date(next).toISOString().slice(0, 10))
  }
  return days
}

function quoteOn(history: Observation[], day: string, month: string) {
  let match: Observation | undefined
  for (const quote of history) {
    const at = quote.date.length === 7 ? month : day
    if (quote.date > at || (quote.end ?? quote.date) < at) continue
    // Day-level observations override monthly coverage, even when the
    // day-level interval began in a previous month.
    if (
      !match ||
      quote.date.length > match.date.length ||
      (quote.date.length === match.date.length && quote.date > match.date)
    )
      match = quote
  }
  return match
}

const hasArea = (l: Listing) => l.area != null && Number.isFinite(l.area) && l.area > 0

function prefer(l: Listing, quote: Observation, other: Listing) {
  // Prefer a usable unit price, then the lowest total for this unit.
  if (hasArea(other) !== hasArea(l)) return hasArea(l)
  const price = other.history[0].yen
  return quote.yen < price || (quote.yen === price && l.id < other.id)
}

export function snapshot(listings: Listing[], histories: Histories, day: string): Listing[] {
  const month = day.slice(0, 7)
  const best = new Map<string, number>()
  const rows: (Listing | undefined)[] = []
  for (const l of listings) {
    if (!Object.hasOwn(histories, l.id)) continue
    const quote = quoteOn(histories[l.id], day, month)
    if (!quote) continue
    const k = unitKey(l) + '/' + l.kind
    const other = best.get(k)
    if (other !== undefined) {
      if (!prefer(l, quote, rows[other]!)) continue
      // Append the winner in its own position to preserve the input sort.
      rows[other] = undefined
    }
    best.set(k, rows.length)
    rows.push({ ...l, history: [quote] })
  }
  return rows.filter((row) => row !== undefined)
}
