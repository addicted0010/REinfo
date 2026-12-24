import { lineKey, stationKey } from './rail.ts'

type Walk = { station: string; walk: number | null; line: string }
export type TransitHome = {
  station?: string | null
  walk?: number | null
  routes?: readonly Walk[] | null
}
type Trip = { stations: readonly string[]; maxWalk: string }

// The station identifies the destination. An ad need not name every line at an interchange.
export function availableStations(homes: TransitHome[]) {
  const names = new Set<string>()
  for (const home of homes) {
    if (home.station) names.add(home.station)
    for (const r of home.routes ?? []) names.add(r.station)
  }
  return [...new Set([...names].map(stationKey).filter(Boolean))]
}

export function selectedRoute(home: TransitHome, f: Trip): Walk | undefined {
  let best: Walk | undefined
  const consider = (raw: string, walk: number | null, line: string) => {
    if (f.maxWalk && (walk == null || walk > +f.maxWalk)) return
    const station = stationKey(raw)
    if (!station || (f.stations.length && !f.stations.includes(station))) return
    if (!best || (walk != null && (best.walk == null || walk < best.walk))) best = { station, walk, line }
  }
  for (const route of home.routes ?? []) consider(route.station, route.walk, route.line)
  if (home.station) consider(home.station, home.walk ?? null, '')
  return best
}

export function stationDetails(home: TransitHome) {
  const stops = new Map<string, Walk>()
  function add(route: Walk) {
    const station = stationKey(route.station)
    if (!station) return
    const previous = stops.get(station)
    if (!previous || (route.walk != null && (previous.walk == null || route.walk < previous.walk))) {
      stops.set(station, { ...route, station, line: lineKey(route.line) })
    }
  }
  for (const route of home.routes ?? []) add(route)
  if (home.station) add({ station: home.station, walk: home.walk ?? null, line: '' })
  return [...stops.values()].sort((a, b) => (a.walk ?? Infinity) - (b.walk ?? Infinity))
}
