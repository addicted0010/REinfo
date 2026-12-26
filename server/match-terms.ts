import type { DatabaseSync } from 'node:sqlite'
import type { LeaseCosts } from '../src/types.ts'
import type { Details } from './model.ts'
import type { Profile } from './match-score.ts'

export function storeTerms(db: DatabaseSync, id: string, day: string, terms: LeaseCosts) {
  const values = [terms.managementYen, terms.depositYen, terms.keyMoneyYen]
  if (!values.some((v) => v != null)) return
  if (values.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0))) throw Error('invalid lease cost')
  db.prepare('INSERT OR IGNORE INTO lease_costs VALUES(?,?,?,?,?)').run(
    id,
    day,
    ...values.map((v) => v ?? null),
  )
}

export type HomeInfo = { id: string; details: Details; p: Profile }
export type Snapshot = {
  day: string
  rent: number
  otherRent: number
  management: number | null
  managementB: number | null
  deposit: number | null
  depositB: number | null
  keyMoney: number | null
  keyMoneyB: number | null
}
export function priceReader(db: DatabaseSync) {
  const base = `SELECT x.date AS day,x.yen rent,y.yen otherRent,
  a.management,a.deposit,a.keyMoney,b.management managementB,b.deposit depositB,b.keyMoney keyMoneyB
  FROM observations x JOIN observations y ON x.date=y.date
  LEFT JOIN lease_costs a ON a.id=x.listing_id AND a.day=x.date
  LEFT JOIN lease_costs b ON b.id=y.listing_id AND b.day=y.date
  WHERE x.listing_id=? AND y.listing_id=? AND x.origin='daily' AND y.origin='daily'`
  const latest = db.prepare(base + ' ORDER BY x.date DESC LIMIT 1')
  const dated = db.prepare(base + ' AND x.date=?')
  const yesterday = db.prepare(base + " AND x.date=date(?,'-1 day')")
  return (a: string, b: string, day?: string, previous = false) =>
    (day ? (previous ? yesterday : dated).get(a, b, day) : latest.get(a, b)) as Snapshot | undefined
}

// The same unit can later be repriced on one site. Carry the evidence day
// forward while checking structural conflicts and competing offers afresh.
export function classifyPair(
  a: HomeInfo,
  b: HomeInfo,
  reasons: string[],
  quote: Snapshot | undefined,
  unique: boolean,
  photos: number,
  planConflict: boolean,
) {
  const samePrice = quote && quote.rent === quote.otherRent
  const exact = a.p.area != null && a.p.area === b.p.area
  if (exact) reasons.push('sameFootprint')
  const sameHeight = a.p.floors != null && a.p.floors === b.p.floors
  if (sameHeight) reasons.push('height')
  if (photos) reasons.push(photos > 1 ? 'photo2' : 'photo1')
  if (planConflict) reasons.push('planConflict')
  reasons.push(unique ? 'unique' : 'ambiguous')
  let fees = 0,
    conflict = false
  if (quote) {
    reasons.push(samePrice ? (a.details.kind === 'sale' ? 'salePrice' : 'rentPrice') : 'priceConflict')
    for (const k of ['management', 'deposit', 'keyMoney'] as const) {
      const x = quote[k],
        y = quote[`${k}B`]
      if (x == null || y == null) continue
      if (x !== y) conflict = true
      else if (x > 0) {
        reasons.push(k)
        fees++
      }
    }
    if (conflict) reasons.push('feeConflict')
  }
  if (
    !unique ||
    !exact ||
    conflict ||
    planConflict ||
    a.details.kind !== b.details.kind ||
    !reasons.includes('floor') ||
    !reasons.includes('layout') ||
    !(reasons.includes('location') || (reasons.includes('address') && a.p.ward && b.p.ward))
  )
    return false
  // Do not resolve opposing directions or two advertisements with the same
  // price solely from the building's shared floor plan or a single photo.
  const plan = reasons.includes('plan') || reasons.includes('planSimilar')
  if (quote && !samePrice) return false
  if (photos >= 2 && plan) return true
  if (a.details.source === b.details.source) return false
  if (photos >= 2 && reasons.includes('direction') && samePrice) return true
  if (plan && photos >= 1 && samePrice && (fees >= 1 || reasons.includes('direction'))) return true
  if (!samePrice || !quote || a.details.kind !== 'rent') return false
  const bothFacing = reasons.includes('direction')
  const specificArea = !Number.isInteger(a.p.area)
  const hundredths =
    a.p.area != null &&
    Math.round(a.p.area * 100) % 10 !== 0 &&
    Math.abs(Math.round(a.p.area * 100) - a.p.area * 100) < 1e-6
  // Scarce media: require strong independent lease and building evidence, not
  // just an asking rent. A missing or zero charge adds no positive evidence.
  return (
    (fees >= 2 && (sameHeight || bothFacing || (fees === 3 && specificArea))) ||
    (bothFacing && specificArea && (sameHeight || fees >= 1 || hundredths))
  )
}
