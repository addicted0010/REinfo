import {
  emptyFilters,
  layoutChoices,
  layoutKey,
  matchesProperty,
  type PropertyFilters,
} from './property-filters.ts'

type Project = { type: 'house' | 'condo'; areaText: string; layout: string; access: string }
type Band = [number, number]

const compact = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')
const range = /[~〜～–—-]/

// The house feed combines the advertised building area and the land area.
// Ignore notes such as "うち１階車庫13.88m2" without subtracting from the quoted total.
export function projectAreas({ type, areaText }: Pick<Project, 'type' | 'areaText'>): Band[] {
  let raw = compact(areaText)
  if (type === 'house' && raw.includes('建物')) raw = raw.slice(raw.indexOf('建物') + 2)
  const primary = raw
    .replace(/^(?:専有)?面積:?|^:/, '')
    .replace(/\([^)]*\)/g, '')
    .split(/土地|敷地|うち|車庫|駐車|ガレージ|バルコニー|専用庭|トランクルーム|[/、]/)[0]
    .replace(/(?<=\d),(?=\d{3}(?:\.|m2))/g, '')
  const bands: Band[] = []
  // A list joined by ・ has discrete values, unlike a ～ range.
  for (const segment of primary.split(/[・,]/)) {
    if (!/m2/i.test(segment)) continue
    const parts = segment.split(range)
    if (parts.length > 2 || !parts.every((v) => /^約?\d+(?:\.\d+)?(?:m2)?$/i.test(v))) continue
    const [low, high = low] = parts.map((v) => parseFloat(v.replace(/^約/, '')))
    if (low > 0 && high >= low) bands.push([low, high])
  }
  return bands
}

export function projectLayouts(layout: string) {
  const keys = new Set<string>()
  if (!layoutKey(layout)) return keys
  for (const label of compact(layout)
    .replace(/・角部屋/g, '')
    .split(/[・、,/]/)) {
    const ends = label.split(range).map(layoutKey).filter(Boolean)
    for (const key of ends) keys.add(key)
    if (ends.length !== 2 || ends.includes('other')) continue
    const [start, end] = ends.map((k) => layoutChoices.indexOf(k))
    const family = (key: string) => key.replace(/^\d+/, '').replace(/\+$/, '')
    // 1LDK～4LDK includes 2LDK and 3LDK, but never implies 2K or 3DK.
    for (const key of layoutChoices.slice(start + 1, end)) {
      if (family(ends[0]) !== family(ends[1]) || family(key) === family(ends[0])) keys.add(key)
    }
  }
  return keys
}

// Condos use "line/station 徒歩N分", while houses use "line「station」徒歩N分".
// Preserve each station's own time, and never count a walk from a bus stop.
function projectAccess(access: string) {
  const routes: { station: string; walk: number; line: string }[] = []
  let walk: number | null = null
  const segments = access.normalize('NFKC').split(/(?:[\n、,;|・]|(?<=分)[\s/]+)(?!\s*(?:徒歩|歩|停歩|「))/)
  for (const segment of segments) {
    const raw = compact(segment)
    if (/バス|停歩|停留所|乗車|自転車|車で|bus/i.test(raw)) continue
    const time = /^(.*?)(?:徒歩|歩)約?(\d+)(?:[~〜–-]\d+)?分/.exec(raw)
    if (!time || +time[2] > 1440) continue
    const minutes = +time[2]
    if (walk == null || minutes < walk) walk = minutes
    const at =
      /^(.*?)「([^「」]+)」$/.exec(time[1]) ??
      /^(.*?)\/([^/]+)$/.exec(time[1]) ??
      /^(.*?線)?([^/「」]+駅)$/.exec(time[1])
    if (at) {
      const station = at[2].replace(/駅$/, '')
      if (station) routes.push({ station, walk: minutes, line: at[1] || '' })
    }
  }
  return { routes, walk }
}

export const projectWalk = (access: string) => projectAccess(access).walk
export const projectRoutes = (access: string) => projectAccess(access).routes

export function matchesProject(p: Project, filters: PropertyFilters): boolean {
  const { minArea, maxArea, maxWalk, layouts, stations } = filters
  if (minArea || maxArea) {
    const low = minArea ? Number(minArea) : 0
    const high = maxArea ? Number(maxArea) : Infinity
    if (low > high || !projectAreas(p).some(([start, end]) => start <= high && end >= low)) return false
  }
  if (layouts.length) {
    const possible = projectLayouts(p.layout)
    if (!layouts.some((key) => possible.has(key))) return false
  }
  return (
    (!maxWalk && !stations.length) ||
    matchesProperty(projectAccess(p.access), { ...emptyFilters, maxWalk, stations })
  )
}
