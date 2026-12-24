import { selectedRoute, type TransitHome } from './transit.ts'
import { stationKey } from './rail.ts'

// Shared by local lists and the paginated match API.
export type PropertyFilters = {
  minArea: string
  maxArea: string
  layouts: string[]
  stations: string[]
  maxWalk: string
  maxAge: string
}

export const emptyFilters: PropertyFilters = {
  minArea: '',
  maxArea: '',
  layouts: [],
  stations: [],
  maxWalk: '',
  maxAge: '',
}
export const layoutChoices = [
  '1R',
  '1K',
  '1DK',
  '1LDK',
  '2K',
  '2DK',
  '2LDK',
  '3K',
  '3DK',
  '3LDK',
  '4K',
  '4DK',
  '4LDK',
  '5LDK+',
  'other',
]
const known = new Set(layoutChoices)
export function layoutKey(raw: string): string {
  const normalized = raw
    .normalize('NFKC')
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/・角部屋$/, '')
    .replace(/(?:ワンルーム|1ルーム)/, '1R')
    .replace(/(?:\+\d*S(?:\(納戸\))?)+$/, '')
    .replace(/^(\d+)S(?=LDK|DK|K)/, '$1')
  if (!normalized || /^(?:未定|不明|未詳|なし|N\/A|[-―—ー]+)$/.test(normalized)) return ''
  if (/^\d+LDK$/.test(normalized) && parseInt(normalized, 10) >= 5) return '5LDK+'
  return known.has(normalized) ? normalized : 'other'
}

type Property = TransitHome & {
  area?: number | null
  layout?: string | null
  built?: string | null
  ageYears?: number | null
  ageAsOf?: string | null
}
const tokyoMonth = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
})
let cachedMonth = '',
  validUntil = 0
function currentMonth() {
  const ms = Date.now()
  if (ms >= validUntil) {
    cachedMonth = tokyoMonth.format(ms)
    validUntil = Date.UTC(+cachedMonth.slice(0, 4), +cachedMonth.slice(5, 7), 1, -9)
  }
  return cachedMonth
}
function monthIndex(s: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])(?:-\d{2})?$/.test(s)) return NaN
  return Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7))
}
// Completed years for a known month. If only an advertised age was available,
// carry it forward by full years from that observation without inventing a build date.
export function propertyAge(home: Property, asOf = currentMonth()): number | null {
  const from = home.built || home.ageAsOf
  if (!from) return null
  const base = home.built ? 0 : home.ageYears
  if (base == null || base < 0 || !Number.isInteger(base)) return null
  const months = monthIndex(asOf) - monthIndex(from)
  if (!Number.isFinite(months) || months < 0) return null
  return base + Math.floor(months / 12)
}
export function matchesProperty(home: Property, f: PropertyFilters, asOf?: string) {
  if (f.minArea && (home.area == null || !(home.area >= +f.minArea))) return false
  if (f.maxArea && (home.area == null || !(home.area <= +f.maxArea))) return false
  if (f.stations.length) {
    if (!selectedRoute(home, f)) return false
  } else if (f.maxWalk && (home.walk == null || !(home.walk <= +f.maxWalk)) && !selectedRoute(home, f))
    return false
  if (f.layouts.length && !f.layouts.includes(layoutKey(home.layout ?? ''))) return false
  if (f.maxAge) {
    const age = propertyAge(home, asOf)
    if (age == null || age > +f.maxAge) return false
  }
  return true
}
export function activeFilterCount(f: PropertyFilters) {
  return [f.minArea || f.maxArea, f.layouts.length, f.stations.length, f.maxWalk, f.maxAge].filter(Boolean)
    .length
}

export function propertyParams(f: PropertyFilters): Record<string, string> {
  return Object.fromEntries(
    Object.entries({ ...f, layouts: f.layouts.join(','), stations: f.stations.join(',') }).filter(
      ([, v]) => v !== '',
    ),
  )
}
export function parsePropertyFilters(params: URLSearchParams): PropertyFilters {
  const get = (key: string, max: number, decimal = false) => {
    const raw = (params.get(key) ?? '').normalize('NFKC').trim()
    if (!raw) return ''
    if (!(decimal ? /^(?:\d+(?:\.\d*)?|\.\d+)$/ : /^\d+$/).test(raw) || !Number.isFinite(+raw) || +raw > max)
      throw Error('invalid_input')
    return String(Number(raw))
  }
  const minArea = get('minArea', 1e6, true),
    maxArea = get('maxArea', 1e6, true)
  if (minArea && maxArea && +minArea > +maxArea) throw Error('invalid_range')
  const layouts = (params.get('layouts') || '').split(',').filter(Boolean)
  if (layouts.some((v) => !known.has(v))) throw Error('invalid_input')
  const stations = params
    .getAll('stations')
    .flatMap((s) => s.split(','))
    .filter(Boolean)
  if (stations.length > 200 || stations.some((s) => s.length > 160 || /[\u0000-\u001f]/.test(s)))
    throw Error('invalid_input')
  return {
    minArea,
    maxArea,
    layouts: [...new Set(layouts)],
    stations: [...new Set(stations.map(stationKey).filter(Boolean))],
    maxWalk: get('maxWalk', 1440),
    maxAge: get('maxAge', 300),
  }
}
