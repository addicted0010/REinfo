import type { Details } from './model.ts'
import { roomNumber } from './room-number.ts'
import wardGeo from '../data/wardGeo.json' with { type: 'json' }
import places from '../data/geo.json' with { type: 'json' }
import { buildingName, compact, unknown } from '../src/building-name.ts'

function addressParts(raw: string) {
  const text = compact(raw)
    .replace(/^〒?\d{3}-?\d{4}/, '')
    .replace(/^東京都/, '')
    .replace(
      /([一二三四五六七八九十])丁目/g,
      (_, n: string) => String('〇一二三四五六七八九十'.indexOf(n)) + '丁目',
    )
    .replace(/(\d)(?:丁目|番地?|号|の|ー)/g, '$1-')
  const ward = text.match(/^.*?[区市]/)?.[0] ?? ''
  const street = text.slice(ward.length)
  const town = street.match(/^[^\d-]+/)?.[0] ?? ''
  // Compare available address prefixes only. 5丁目 is compatible with 5-1-18, not 51丁目.
  const numbers = (street.slice(town.length).match(/^\d+(?:-\d+)*/)?.[0] ?? '')
    .split('-')
    .filter(Boolean)
    .map(Number)
  return { ward, town: unknown.test(town) ? '' : town, numbers }
}

function layoutName(raw: string) {
  const s = compact(raw)
    .replace(/・角部屋$/, '')
    .replace(/ワンルーム|1ルーム/, '1r')
    .replace(/^(\d+)(ldk|dk|k)\+1?s(?:\(納戸\))?$/, '$1s$2')
  return /^\d+(?:s?(?:ldk|dk|k)|r)(?:\+\d*s(?:\(納戸\))?)?$/.test(s) ? s : ''
}

function directionName(raw: string | null) {
  const s = compact(raw ?? '')
    .replace(/向き?$/, '')
    .replaceAll('东', '東')
    .replace(/^([東西])([南北])$/, '$2$1')
  return /^(?:[東西南北]|[南北][東西])$/.test(s) ? s : ''
}

// A map centroid can be shared by hundreds of listings. Never score it as a GPS match.
const centers = new Set([
  ...Object.values(wardGeo).flatMap((w) => Object.values(w.centers).map((p) => p.join())),
  ...Object.values(places)
    .filter((p) => p.precision === 'block')
    .map((p) => [p.lat, p.lng].join()),
])

export function profile(d: Details) {
  const { lat, lng } = d
  const precise = lat != null && lng != null && !centers.has([lat, lng].join()) && (lat !== 0 || lng !== 0)
  return {
    building: buildingName(d.building),
    ...addressParts(d.address),
    room: roomNumber(d.room) ?? '',
    floor: d.floor,
    floors: d.floors,
    year: d.built ? Number(d.built.slice(0, 4)) : null,
    area: d.area,
    layout: layoutName(d.layout),
    direction: directionName(d.direction),
    lat: precise ? lat : null,
    lng: precise ? lng : null,
  }
}
export type Profile = ReturnType<typeof profile>
export function buildingKey(p: Profile) {
  return p.building
}

function distance(a: Profile, b: Profile) {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null
  const cos = Math.cos(((a.lat + b.lat) * Math.PI) / 360)
  return 111_320 * Math.hypot(a.lat - b.lat, (a.lng - b.lng) * cos)
}

function different(a: string, b: string) {
  return Boolean(a && b && a !== b)
}

// A shorter address can support a match, but cannot overrule a known
// difference. Compare whole components, so e.g. 1 and 10 stay distinct.
export function sameBuilding(a: Profile, b: Profile) {
  return (
    !!a.building &&
    a.building === b.building &&
    !different(a.ward, b.ward) &&
    !different(a.town, b.town) &&
    a.numbers.every((n, i) => i >= b.numbers.length || n === b.numbers[i])
  )
}

// This guard also applies to pairs connected indirectly through a third ad.
export function conflicts(a: Profile, b: Profile): boolean {
  if (
    !sameBuilding(a, b) ||
    different(a.room, b.room) ||
    different(a.layout, b.layout) ||
    different(a.direction, b.direction)
  )
    return true
  if (a.floor != null && b.floor != null && a.floor !== b.floor) return true
  // Sources occasionally count one extra storey or differ over the completion year.
  if (a.floors != null && b.floors != null && Math.abs(a.floors - b.floors) > 1) return true
  if (a.year != null && b.year != null && Math.abs(a.year - b.year) > 1) return true
  if (a.area != null && b.area != null && Math.round(Math.abs(a.area - b.area) * 10000) > 500) return true
  return (distance(a, b) ?? 0) > 100
}

export function compare(
  a: Profile,
  b: Profile,
  plan?: 'plan' | 'planSimilar',
  saleCandidate = false,
): { state: 'auto' | 'pending'; reasons: string[] } | null {
  if (conflicts(a, b)) return null
  const address = !!(a.town && b.town && a.numbers.length && b.numbers.length)
  const location = (distance(a, b) ?? Infinity) <= 30
  const room = !!(a.room && b.room)
  const floor = a.floor != null && b.floor != null
  const area = a.area != null && b.area != null
  const layout = !!(a.layout && b.layout)
  const direction = !!(a.direction && b.direction)
  // Repeated floor plans and identical rooms on different floors are common.
  // A plan may compensate for a missing floor or layout, never a known difference.
  const structural = area && floor && layout
  const visual =
    area && (floor || layout) && (plan === 'plan' || (plan === 'planSimilar' && (address || location)))
  if (!room && !structural && !visual && !saleCandidate) return null
  const reasons = ['building']
  if (address) reasons.push('address')
  if (room) reasons.push('room')
  if (floor) reasons.push('floor')
  if (area) reasons.push('area')
  if (layout) reasons.push('layout')
  if (direction) reasons.push('direction')
  if (location) reasons.push('location')
  if (plan) reasons.push(plan)
  return { state: room && (address || location) ? 'auto' : 'pending', reasons }
}
