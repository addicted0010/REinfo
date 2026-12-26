import { conflicts } from './match-score.ts'
import type { HomeInfo, Snapshot } from './match-terms.ts'

// Independent same-site evidence is evaluated before portals can share a unit.
// Keep unknown floors out of inferred groups, even with a matching price.
export function floorPeers<T extends HomeInfo>(homes: T[]) {
  const buckets = new Map<string, T[]>()
  const result = new Map<string, Set<string>>()
  for (const h of homes) {
    const { floor, area, layout } = h.p
    if (floor == null || area == null || !layout) continue
    const balcony = h.details.source === 'SUUMO' && h.details.kind === 'sale' ? h.details.balconyArea : null
    const name = JSON.stringify([h.details.source, h.details.kind, floor, area, layout, balcony])
    if (!buckets.has(name)) buckets.set(name, [])
    buckets.get(name)!.push(h)
  }
  for (const group of buckets.values()) {
    if (group.length < 2 || group.some((a, i) => group.slice(i + 1).some((b) => inconsistent(a, b)))) continue
    const ids = new Set(group.map((h) => h.id))
    for (const h of group) result.set(h.id, ids)
  }
  return result
}

export function inconsistent(a: HomeInfo, b: HomeInfo) {
  if (conflicts(a.p, b.p)) return true
  const x = a.details,
    y = b.details
  return (
    x.source === 'SUUMO' &&
    y.source === 'SUUMO' &&
    x.kind === 'sale' &&
    y.kind === 'sale' &&
    x.balconyArea != null &&
    y.balconyArea != null &&
    Math.abs(x.balconyArea - y.balconyArea) > 0.050001
  )
}

// This signature only opens a comparison. Room/floor evidence remains necessary
// for automatic decisions because identical units can stack vertically.
export function saleSignature(a: HomeInfo, b: HomeInfo) {
  return (
    a.details.kind === 'sale' &&
    b.details.kind === 'sale' &&
    a.details.source === 'SUUMO' &&
    b.details.source === 'SUUMO' &&
    !!(a.p.ward && b.p.ward && a.p.town && b.p.town && a.p.numbers.length && b.p.numbers.length) &&
    a.p.area != null &&
    a.p.area === b.p.area &&
    !!a.p.layout &&
    a.p.layout === b.p.layout &&
    a.details.balconyArea != null &&
    a.details.balconyArea === b.details.balconyArea &&
    !!a.details.built &&
    a.details.built === b.details.built
  )
}

// A second day counts only if all four published amounts are observed,
// positive and unchanged on both ads. Missing fees cannot support a merge.
export function repeatedLease(today: Snapshot, previous?: Snapshot) {
  if (!previous || today.rent !== previous.rent || today.rent !== previous.otherRent) return false
  return (['management', 'deposit', 'keyMoney'] as const).every(
    (k) =>
      today[k] != null &&
      today[k] > 0 &&
      today[k] === today[`${k}B`] &&
      today[k] === previous[k] &&
      today[k] === previous[`${k}B`],
  )
}

export function siteEvidence(
  a: HomeInfo,
  b: HomeInfo,
  reasons: string[],
  unique: boolean,
  sale: boolean,
  cohort: boolean,
) {
  reasons.push('sameSource')
  if (cohort) {
    const i = reasons.indexOf('unique')
    if (i !== -1) reasons.splice(i, 1)
    reasons.push('cohort')
  }
  const x = a.details,
    y = b.details
  const route = !!x.station && x.station === y.station && x.walk != null && x.walk === y.walk
  const age =
    x.ageYears != null &&
    x.ageYears === y.ageYears &&
    Math.abs(Date.parse(x.ageAsOf!) - Date.parse(y.ageAsOf!)) < 365 * 86400000
  if (route) reasons.push('sameRoute')
  if (age) reasons.push('sameAge')
  if (x.built && x.built === y.built) reasons.push('builtMonth')
  if (x.balconyArea != null && x.balconyArea === y.balconyArea) reasons.push('balcony')
  const has = (k: string) => reasons.includes(k)
  const known =
    has('floor') &&
    has('sameFootprint') &&
    has('height') &&
    has('layout') &&
    has('address') &&
    !!a.p.ward &&
    !!b.p.ward
  const clear = unique && known && !has('planConflict') && !has('feeConflict') && !has('priceConflict')
  const fees = ['management', 'deposit', 'keyMoney'].filter(has).length
  const lease =
    x.source === 'SUUMO' &&
    x.kind === 'rent' &&
    known &&
    has('rentPrice') &&
    !has('feeConflict') &&
    fees >= 2 &&
    (age || has('builtMonth') || has('direction'))
  // Never collapse cookie-cutter rentals by equal rent and dimensions alone.
  // Besides the financial match require unit-specific visual evidence.
  const rentalProof =
    lease &&
    !Number.isInteger(a.p.area) &&
    (has('specificPlan') ||
      has('photo2') ||
      (has('photo1') && route && fees === 3) ||
      (cohort && route && age && (x.ageYears ?? 0) > 1 && has('repeatLease') && has('planSupport')))
  return {
    automatic: clear && ((sale && has('direction')) || rentalProof),
    suggest: sale || (lease && unique && (route || has('direction') || fees === 3)),
  }
}
