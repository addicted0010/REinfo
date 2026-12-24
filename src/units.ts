import type { Listing } from './types'
export function unitKey(l: Listing) {
  return l.unitId || l.id
}
export function groupUnits(rows: Listing[]) {
  const groups = new Map<string, Listing[]>()
  for (const row of rows) {
    const key = unitKey(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return groups
}
function first(a: Listing, b: Listing) {
  const x = a.history[a.history.length - 1],
    y = b.history[b.history.length - 1]
  return (y.end || y.date).localeCompare(x.end || x.date) || x.yen - y.yen || a.id.localeCompare(b.id)
}
// Filter source and watch status before folding. Never combine two sources
// into a single price curve, or compare a rental price with a sale price.
export function perUnit(rows: Listing[], selected?: string) {
  const items = new Map<string, Listing>()
  for (const listing of rows) {
    const key = unitKey(listing) + '/' + listing.kind
    const current = items.get(key)
    if (!current || listing.id === selected || (current.id !== selected && first(listing, current) < 0))
      items.set(key, listing)
  }
  return [...items.values()]
}
