import { buildingName } from '../src/building-name.ts'
import type { References } from '../src/locations.ts'
import { mapSearch } from '../src/map-search.ts'
import { wardAddress } from '../src/wardGeo.ts'
import type { BrowserResult } from './map-browser.ts'
import type { Group } from './map-catalog.ts'
import { candidateName, confirmPlace, parsePlaceURL, queriesFor, type GooglePlace, type MapTarget } from './map-confirm.ts'
import type { MapWrite } from './map-store.ts'

export type Search = (query: string) => Promise<BrowserResult>
type Stop = Extract<BrowserResult, { reason: string }>
type Candidate = { title: string; url: string; address?: string; category?: string }
type Evidence = { queries: string[]; candidates: Candidate[] }
type Review = Evidence & { status: 'review'; reason: string }
type Match = Evidence & {
  status: 'confirmed'
  reason: string
  place: GooglePlace
  writes: MapWrite[]
}

export function targetFor(group: Group, refs: References): MapTarget {
  const { name, district } = group.search
  const names = new Set(group.names.keys())
  const numbers = new Set<string>()
  const years: number[] = []
  const conflicts = new Set<string>()
  for (const row of group.rows) {
    const address = wardAddress(row.address, row.building)
    if (address?.district !== district || row.reviewedPoint || row.lat != null || row.lng != null)
      conflicts.add('挂牌已有人工核对记录或地址发生变化')
    if (address?.number) numbers.add(address.number)
    if (row.built) years.push(Number(row.built.slice(0, 4)))
    else if (row.ageYears != null && row.ageAsOf) years.push(Number(row.ageAsOf.slice(0, 4)) - row.ageYears)
  }
  if (group.floors.size > 1 || Math.max(...years) - Math.min(...years) > 1)
    conflicts.add('同组挂牌的楼层数或建年冲突')
  const longest = [...numbers].sort((a, b) => b.length - a.length)[0]
  if ([...numbers].some((n) => n !== longest && !longest.startsWith(n + '-')))
    conflicts.add('同组挂牌有多个门牌，需分开审核')
  const shapes = refs.buildings[district]?.filter((r) => r[3].some((n) => buildingName(n) === buildingName(name))) ?? []
  if (shapes.length > 1) conflicts.add('同一町丁目有多栋同名建筑')
  if (shapes.length === 1) {
    for (const alias of shapes[0][3]) {
      const safe = mapSearch({ building: alias, address: district })
      if (safe) names.add(safe.name)
    }
  }
  return { name, district, names: [...names], numbers: [...numbers], ambiguous: [...conflicts].join('，') }
}

// Only send a sanitized building query or follow a Maps result link. Avoid
// copying account-specific query strings or search tracking into the audit.
function placeLink(value: string) {
  try {
    const u = new URL(value)
    if (u.origin !== 'https://www.google.com' || u.username || u.password || !u.pathname.startsWith('/maps/place/')) return ''
    return u.origin + u.pathname
  } catch { return '' }
}

export async function lookup(group: Group, target: MapTarget, search: Search): Promise<Match | Review | Stop> {
  const queries: string[] = []
  const candidates: Candidate[] = []
  const review = (reason: string): Review => ({ status: 'review', reason, queries, candidates })
  let reason = ''
  for (const query of queriesFor(target)) {
    queries.push(query)
    let result = await search(query)
    let selected: ReturnType<typeof parsePlaceURL>
    if (result.status === 'list') {
      const entries = result.entries.map(({ title, url }) => ({ title, url: placeLink(url) }))
      candidates.push(...entries.slice(0, 8))
      const matches = entries.filter((entry) => candidateName(target, entry.title))
      if (matches.length > 1) return review('搜索列表中有多个同名或同别名地点')
      if (!matches.length) {
        reason ||= '列表中没有唯一匹配的楼名'
        continue
      }
      selected = parsePlaceURL(matches[0].url)
      if (!selected) return review('列表中的同名地点缺少唯一标记')
      result = await search(matches[0].url)
      if (result.status === 'list' || result.status === 'none') return review('选定的地点未能打开独立地点页')
    }
    if (result.status === 'none') continue
    if (result.status !== 'place') return result
    const place = { ...result.place, url: placeLink(result.place.url) }
    candidates.push(place)
    if (target.ambiguous) return review(target.ambiguous)
    const verdict = confirmPlace(target, place)
    if (!verdict.ok) {
      reason = verdict.reason
      continue
    }
    const { lat, lng, number } = verdict
    if (selected && (lat !== selected.lat || lng !== selected.lng)) return review('列表和地点页的标记不一致')
    const source = 'https://www.google.com/maps/search/?api=1&query=' + lat + ',' + lng
    const writes = group.rows.map((before) => ({
      id: before.id, before, point: {
        building: before.building, address: before.address, district: target.district,
        lat, lng, source, reference: target.district + number,
      },
    }))
    return { status: 'confirmed', place, reason: verdict.method, queries, candidates, writes }
  }
  return review(target.ambiguous || reason || '未找到可确认的住宅地点')
}
