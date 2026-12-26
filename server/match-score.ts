import type { Details } from './model.ts'
import wardGeo from '../data/wardGeo.json' with { type: 'json' }
import places from '../data/geo.json' with { type: 'json' }

const compact = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\s\u200b]/g, '')
    .replace(/[‐‑‒–—−]/g, '-')
    .toLowerCase()
const unknown =
  /^(?:不明|未定|未公開|非公開|なし|未入力|未掲載|未登録|指定なし|名称未定|物件名|建物名|号室|unknown|null|n\/?a|[-?*○●×□]+)$/

// Only translate aliases for specific complexes. A block suffix is part of the name.
function buildingName(raw: string) {
  const s = compact(raw).replace(/・/g, '')
  if (
    !s ||
    unknown.test(s) ||
    !/\p{L}/u.test(s) ||
    /駅$|駅.*(?:歩|築|階|賃貸|マンション|アパート|物件)|\d+階建|築\d+年|徒歩\d+分|物件名非公開|建物名非公開|名称未定/.test(
      s,
    ) ||
    /^(?:(?:東京都)?[^区]+区)?(?:新築|中古|分譲|賃貸|高級|売買|新着|タワー)*(?:物件|マンション|アパート|戸建て?|一戸建て?|住宅|貸家|ビル|レジデンス|タワー)$/.test(
      s,
    ) ||
    /^(?:東京都)?(?:品川区|港区)(?:[^\d]+\d+(?:丁目)?(?:の)?(?:賃貸|中古|新築)?(?:マンション|アパート|戸建て?|物件)?)?$/.test(
      s,
    )
  )
    return ''
  return s
    .replace(/^大崎ウェストシティタワーズ/, '大崎ウエストシティタワーズ')
    .replace(
      /^大崎ウエストシティタワーズ(?:w|west|ウエスト|ウェスト|西)(?:棟)?$/,
      '大崎ウエストシティタワーズw棟',
    )
    .replace(/^大崎ウエストシティタワーズ(?:e|east|イースト|東)(?:棟)?$/, '大崎ウエストシティタワーズe棟')
    .replace(/^ブリリアタワーズ目黒/, 'brilliatowers目黒')
    .replace(/^brilliatower浜離宮(?:ブリリアタワー浜離宮)?$/, 'ブリリアタワー浜離宮')
    .replace(/^麻布台ヒルズレジデンス([ab])棟?$/, '麻布台ヒルズレジデンス$1棟')
    .replace(/^(パークシティ大崎|パークコート浜離宮|プライムパークス品川シーサイド)thetower$/, '$1ザタワー')
}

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
  const numbers = (street.slice(town.length).match(/^\d+(?:-\d+){0,2}/)?.[0] ?? '')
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

function roomNumber(raw?: string) {
  const s = compact(raw ?? '')
    .replace(/^#/, '')
    .replace(/(?:号室|号)$/, '')
  // A masked suffix such as 12XX or 10X must not act like a known room number.
  return /^(?:[a-z]-?)?\d{2,5}[a-z]?$/.test(s) && /[1-9]/.test(s) && !s.includes('x')
    ? s.replace(/^([a-z])-/, '$1')
    : ''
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
    room: roomNumber(d.room),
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
// This guard also applies to pairs connected indirectly through a third ad.
export function conflicts(a: Profile, b: Profile): boolean {
  if (
    !a.building ||
    a.building !== b.building ||
    different(a.ward, b.ward) ||
    different(a.town, b.town) ||
    different(a.room, b.room) ||
    different(a.layout, b.layout) ||
    different(a.direction, b.direction)
  )
    return true
  if (a.numbers.some((n, i) => i < b.numbers.length && n !== b.numbers[i])) return true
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
