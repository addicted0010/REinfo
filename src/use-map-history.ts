import { useEffect, useMemo, useState } from 'react'
import { recordedDays, snapshot, type Histories } from './map-history'
import { matchesProperty, type PropertyFilters } from './property-filters'
import type { Listing } from './types'
import { api, now } from './utils'

async function readHistory() {
  try {
    return await api<Histories>('map-history')
  } catch (error) {
    // A running pre-upgrade Node server may already be serving the new dist/.
    if (!(error instanceof Error) || error.message !== 'not_found') throw error
    const rows = await api<Listing[]>('listings')
    return Object.fromEntries(rows.map((l) => [l.id, l.history]))
  }
}

export function useMapHistory(
  active: boolean,
  records: Listing[],
  matches: Listing[],
  filters: PropertyFilters,
  allMatches: Listing[],
) {
  const [data, setData] = useState<Histories>()
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  const [requested, setDay] = useState('')
  useEffect(() => {
    setData(undefined)
    setError(false)
    if (!active) return
    let stale = false
    readHistory().then(
      (history) => {
        if (!stale) setData(history)
      },
      () => {
        if (!stale) setError(true)
      },
    )
    return () => {
      stale = true
    }
  }, [active, records, attempt])

  const today = now()
  const days = useMemo(
    () => (active && data ? recordedDays(allMatches, data, today) : []),
    [active, data, allMatches, today],
  )
  const day = requested || days.at(-1) || ''
  const { rows, hidden } = useMemo(() => {
    if (!active || !data || !day) return { rows: [], hidden: 0 }
    // The age filter must use the displayed month, even for a home that is older today.
    const onDay = (pool: Listing[]) =>
      snapshot(filters.maxAge ? pool.filter((l) => matchesProperty(l, filters, day)) : pool, data, day)
    const rows = onDay(matches)
    // Count distinct homes, not ads. One home can have precise and approximate offers.
    const hidden = matches === allMatches ? 0 : onDay(allMatches).length - rows.length
    return { rows, hidden }
  }, [active, data, day, matches, allMatches, filters])
  return {
    days,
    day,
    setDay,
    rows,
    hidden,
    data,
    error,
    retry: () => retry((n) => n + 1),
  }
}
export type MapHistory = ReturnType<typeof useMapHistory>
