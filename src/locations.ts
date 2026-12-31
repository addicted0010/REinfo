import geo from '../data/geo.json' with { type: 'json' }
import addressData from '../data/reviewedAddresses.json' with { type: 'json' }
import wings from '../data/reviewedWings.json' with { type: 'json' }
import places from '../data/placeReferences.json' with { type: 'json' }
import { buildingName } from './building-name.ts'
import { wardAddress } from './wardGeo.ts'
import type { Listing } from './types.ts'
import type { Text } from './i18n.ts'

type Coordinates = { lat: number; lng: number }
type PropertyPin = Coordinates & {
  provider: 'OSM' | 'Overture' | 'PLATEAU' | 'TOWERS.SELECT' | 'portfolio' | 'property'
  source: string
  number: string
  id: string
  floors?: number
  year?: number
  // Only the reviewed combinations may use a pin when listings disagree.
  // Empty numbers and nulls mean the field was missing, never a wildcard.
  matches?: { number: string; floors: number | null; year: number | null }[]
  // Confirmed discrepancies are specific to one property and one listing value.
  review?: {
    source: string
    listedFloors?: number
    listedYear?: number
    addressRadiusM?: number
    streetRadiusM?: number
    nearbyRadiusM?: number
    sameBuildingWays?: number[]
  }
}
type Vicinity = {
  kind: 'sources' | 'candidate' | 'poi' | 'osm' | 'estimate' | 'alias'
  number: string
  source: string
  addressSource?: string
  lat?: number
  lng?: number
  floors?: number
  year?: number
}
export type Point = Coordinates & {
  precision: 'building' | 'address' | 'street' | 'nearby' | 'block' | 'manual'
  source: string
  markerSource?: string
  reference?: string
  addressSource?: string
  inferred?: boolean
  addressOnly?: boolean
  via?: 'registry' | 'review' | 'listing' | 'operator' | 'tower' | 'model' | 'facility' | 'property' | 'pin' | Vicinity['kind']
  modelId?: string
  pinId?: string
  provider?: PropertyPin['provider']
}
export type Locate = (l: Listing) => Point | undefined
// Integer microdegrees. OSM ways have numeric IDs, multipolygons use relation/<id>.
type Building = [id: number | string, lat: number, lng: number, names: string[], number?: string]
type ReviewedAddress = {
  district: string
  names: string[]
  number: string
  source: string
  floors?: number
  builtYear?: number
  way?: Building[0]
  outline?: {
    center: number[]
    tags: Record<string, string | null>
    model?: string
    node?: number
  }
  model?: string
  addressOnly?: boolean
  parcel?: string
  parcelSource?: string
  alternate?: { number: string; source: string }
  userPin?: Coordinates & { source: string }
  map?: string
  lat?: number
  lng?: number
}
// Large JSON arrays can exceed TypeScript's inference limit.
export const reviewedAddresses: readonly ReviewedAddress[] = addressData
export type References = {
  buildings: Record<string, Building[]>
  streets: Record<string, Record<string, [number, number]>>
  registry?: Record<string, Record<string, [number: string, count: number]>>
  towers?: Record<string, Record<string, [lat: number, lng: number]>>
  vicinity?: Record<string, Vicinity>
  pins?: Record<string, PropertyPin | PropertyPin[]>
  models?: Record<string, Record<string, [id: string, lat: number, lng: number]>>
}
type Address = NonNullable<ReturnType<typeof wardAddress>>
const known = new Map(Object.entries(geo).map(([name, p]) => [buildingName(name), p]))
const knownOutlines = new Map(
  Object.values(geo).filter((p) => p.precision === 'building').map((p) => [p.source, p]),
)
const nearby = new Map(places.map((r) => [r.district + '/' + buildingName(r.name), r]))
const reviewed = new Map(
  reviewedAddresses.flatMap((row) => row.names.map((s) => [row.district + '/' + buildingName(s), row] as const)),
)
const osm = (id: Building[0]) =>
  'https://www.openstreetmap.org/' + (typeof id === 'number' ? 'way/' + id : id)
const checkedWays = new Map<string, ReviewedAddress>(
  reviewedAddresses.flatMap((row) => (row.way ? [[row.district + '/' + osm(row.way), row] as const] : [])),
)
const complexes = new Map<string, typeof wings>()
for (const wing of wings) {
  const key = wing.district + '/' + buildingName(wing.name)
  const entries = complexes.get(key) ?? []
  entries.push(wing)
  complexes.set(key, entries)
  // The caption is shared by all listings on a footprint, including those
  // that already supplied the wing name.
  const id = wing.district + '/' + osm(wing.way)
  if (!checkedWays.has(id)) {
    // Named wings can advertise the height of the entire development.
    const { district, way, number, source } = wing
    checkedWays.set(id, { district, way, number, source, names: [wing.wing] })
  }
}

export function atBuilding(p?: Point) {
  return p?.precision === 'building' || p?.precision === 'manual'
}

export function locationLabel(p: Point, t: Text, shared = false) {
  if (p.via === 'listing' && p.addressOnly)
    return t('已核对楼址 · 门牌参考点', '住所確認済み · 建物位置は参考')
  if (p.via === 'listing' && p.precision === 'address')
    return t('小区位置 · 分栋待核', '敷地の位置 · 棟は未確認')
  if (p.markerSource) return t('用户确认的楼栋标记', 'ユーザー確認済みの建物位置')
  if (shared)
    return atBuilding(p)
      ? t('多个楼名共用坐标', '複数の建物名が同じ位置')
      : t('多个楼名共用近似点', '複数の建物名が同じ概算位置')
  if (p.via === 'pin') {
    const provider = p.provider === 'portfolio' ? t('业主公布', '所有者公表')
      : p.provider === 'property' ? t('楼盘资料', '物件資料') : p.provider
    return t('公寓地图点', '物件地図のピン') + (provider ? ' · ' + provider : '')
  }
  if (p.via === 'listing' && p.source.startsWith('https://www.google.com/maps/'))
    return p.reference && /-\d+$/.test(p.reference)
      ? t('Google 地图 · 已核对楼名和门牌', 'Google マップ · 建物名と住居番号を確認済み')
      : t('Google 地图 · 已核对楼名和町丁目', 'Google マップ · 建物名と町丁目を確認済み')
  if (p.via === 'listing') return t('已逐条核对楼栋', '掲載ごとに建物を確認済み')
  if (p.via === 'operator') return t('楼盘地图 · 已核对门牌', '物件案内図・住居番号照合済み')
  if (p.via === 'tower') return t('塔楼参考点 · TOWERS.SELECT', 'タワーの参考位置・TOWERS.SELECT')
  if (p.via === 'model') return t('PLATEAU 楼栋匹配 · 门牌及层数', 'PLATEAU 建物照合・住所と階数')
  if (p.via === 'property') return t('楼盘地图 · 附近参考', '物件案内図・周辺の参考位置')
  if (p.via === 'poi') return t('同址设施附近 · 推测', '同じ住所の施設周辺・推定')
  if (p.via === 'osm') return t('OSM 附近参考 · 推测', 'OSM 周辺の参考位置・推定')
  if (p.via === 'estimate') return t('PLATEAU 附近参考 · 推测', 'PLATEAU 周辺の参考位置・推定')
  if (p.via === 'alias') return t('楼名别称附近 · 推测', '別名から推定した周辺位置')
  if (p.via === 'facility')
    return p.precision === 'address'
      ? t('门牌参考点（同楼设施推测）', '住居番号の代表点（施設住所から推定）')
      : t('同楼设施附近 · 推测', '施設の所在地から推定')
  const labels = {
    manual: p.source === 'browser' ? t('本机校正', 'ブラウザーで修正') : t('手动定位', '手入力'),
    building: t('楼栋匹配', '建物名で照合'),
    address: t('门牌参考点', '住居番号の代表点'),
    nearby: t('SUUMO 房源附近', 'SUUMO 物件周辺'),
    street: t('番级近似', '街区の概算位置'),
    block: t('町丁目近似', '町丁目の概算位置'),
  }
  const label = labels[p.precision]
  if (p.via === 'sources') return label + t('（多方资料）', '（複数の資料）')
  if (p.via === 'candidate') return label + t('（楼盘资料推测）', '（物件資料から推定）')
  if (p.via === 'registry') return label + t('（法人登记推测）', '（法人の所在地から推定）')
  if (p.via === 'review') return label + t('（已核对门牌）', '（住居番号照合済み）')
  return label + (p.inferred ? t('（同楼挂牌）', '（同名建物の掲載情報）') : '')
}

function compatible(a: string, b: string) {
  return !a || !b || a === b || a.startsWith(b + '-') || b.startsWith(a + '-')
}

function metres(a: Coordinates, b: Coordinates) {
  return Math.hypot((a.lat - b.lat) * 111000, (a.lng - b.lng) * 90500)
}

function listingYear(l: Listing) {
  if (l.built) return Number(l.built.slice(0, 4))
  return l.ageAsOf && l.ageYears != null ? Number(l.ageAsOf.slice(0, 4)) - l.ageYears : null
}

function reviewedListing(pin: PropertyPin, l: Listing, number: string, year: number | null) {
  // Keep the reviewed combination intact. Missing fields are not wildcards.
  return Array.isArray(pin.matches) && pin.matches.some((m) =>
    m && m.number === number && m.floors === (l.floors ?? null) && m.year === year)
}

function propertyReview(pin: PropertyPin) {
  const review = pin.review
  if (!review || (pin.provider !== 'property' && pin.provider !== 'OSM') || !pin.number.includes('-')) return
  try {
    const source = new URL(review.source)
    const host = (url: URL) => url.hostname.replace(/^www\./, '')
    const marker = new URL(pin.source)
    if ([marker, source].some((url) => url.protocol !== 'https:' || url.username || url.password)) return
    if (host(source) === host(marker)) return
    return review
  } catch {
    return
  }
}

function reviewedRadius(value: number | undefined, fallback: number, cap: number) {
  return typeof value === 'number' && value > fallback && value <= cap ? value : fallback
}

// A single building can be split across named ways. A new way, a different
// address or a distant marker invalidates that review.
function reviewedParts(pin: PropertyPin, ids: number[] | undefined, rows: Building[], name: string) {
  if (!Array.isArray(ids) || ids.length < 2 || !ids.every(Number.isSafeInteger)) return false
  const parts = rows.filter(([, , , names]) => names.some((s) => buildingName(s) === name))
  return parts.length === ids.length && new Set(ids).size === ids.length &&
    new Set(parts.map(([id]) => id)).size === ids.length &&
    parts.every(([id, , , , number]) => typeof id === 'number' && ids.includes(id) && number === pin.number) &&
    parts.some(([, y, x]) => metres(pin, { lat: y / 1e6, lng: x / 1e6 }) <= 3)
}

function streetPoint(streets: References['streets'], address: Address, number: string): Point | undefined {
  const lookup = streets[address.district]
  if (!number || !lookup) return
  const block = number.split('-')[0]
  const key = lookup[number] ? number : block
  const pair = lookup[key]
  if (!pair) return
  const full = key !== block
  return {
    lat: pair[0] / 1e6,
    lng: pair[1] / 1e6,
    precision: full ? 'address' : 'street',
    source: full ? 'https://dataset.address-br.digital.go.jp/' : 'https://nlftp.mlit.go.jp/isj/',
    reference: address.district + key,
    inferred: !address.number || (full && address.number !== key),
  }
}

// Keep the outline's identity for 3D and price grouping. A user-supplied
// pin belongs only to the reviewed outline, including its listing aliases.
function withUserPin(p: Point, district: string): Point {
  const row = checkedWays.get(district + '/' + p.source)
  const pin = row?.userPin
  if (!row || !pin || !(metres(p, pin) <= 100)) return p
  return {
    ...p, lat: pin.lat, lng: pin.lng, markerSource: pin.source,
    reference: district + row.number, addressSource: row.source,
  }
}

function fallback(l: Listing, area: Address | undefined, name: string): Point | undefined {
  if (l.lat != null && l.lng != null) return { lat: l.lat, lng: l.lng, precision: 'manual', source: '' }
  const review = l.reviewedPoint
  if (review && review.building === l.building && review.address === l.address) {
    const { district, lat, lng, source, reference, addressSource, modelId, pinId } = review
    const target = wardAddress(district, '')
    if (
      target?.district === district && Number.isFinite(lat) && Number.isFinite(lng) &&
      metres(review, target.point) <= 1500 && /^https:\/\//.test(source) &&
      (!addressSource || /^https:\/\//.test(addressSource)) &&
      (!reference || reference.startsWith(district))
    ) {
      if (review.scope === 'complex' || review.scope === 'address')
        return {
          lat, lng, precision: 'address', via: 'listing', source, reference: reference || district, addressSource,
          ...(review.scope === 'address' && { addressOnly: true }),
        }
      return withUserPin({
        lat, lng, precision: 'building', via: 'listing', source, reference: reference || district,
        ...(addressSource && { addressSource }), ...(modelId && { modelId }), ...(pinId && { pinId }),
      }, district)
    }
  }
  const p = known.get(name)
  if (p && (!l.address || area?.district === p.district)) return p as Point
  return area?.point
}

// Used for the detail-page link before the map's public data is loaded.
export const point: Locate = (l) => fallback(l, wardAddress(l.address, l.building), buildingName(l.building))

type Entry = { l: Listing; area?: Address; key: string; name: string }

function outlinePoint(shape: Building): Point {
  const source = osm(shape[0])
  // All spellings of a reviewed tower use the same point, including the
  // higher-precision coordinates on file for the original spelling.
  const pin = knownOutlines.get(source)
  return {
    lat: pin?.lat ?? shape[1] / 1e6,
    lng: pin?.lng ?? shape[2] / 1e6,
    precision: 'building',
    source,
  }
}

// Only a door on this listing or a unit above every other wing can select a
// tower. Other ads for the complex and a project's advertised height cannot.
function matchWing(
  l: Listing,
  area: Address,
  options: typeof wings,
  buildings: References['buildings'],
): Point | undefined {
  const candidates = options.filter((w) => {
    if (!compatible(w.number, area.number) || (l.floors && l.floors !== w.floors)) return false
    if (l.floor && l.floor > w.floors) return false
    return (w.byNumber && area.number === w.number) || (w.above && l.floor && l.floor > w.above)
  })
  if (candidates.length !== 1) return
  const wing = candidates[0]
  // A tower and its podium may share an OSM label. Require the reviewed
  // tower ID and its label together, even after rebuilding the index.
  const shape = buildings[area.district]?.find((b) => b[0] === wing.way)
  if (!shape || !shape[3].some((n) => buildingName(n) === buildingName(wing.wing))) return
  if (!compatible(wing.number, shape[4] ?? '')) return
  return {
    ...outlinePoint(shape),
    reference: area.district + wing.number,
    addressSource: wing.source,
    via: 'review',
  }
}

// Only explicit, consistent addresses or a documented review can identify a
// model. An inferred registry address, POI or town centre is never an anchor.
function matchModels(entries: Entry[], numbers: Map<string, string | null>, models: References['models']) {
  const candidates = new Map<string, Point>()
  if (!models) return candidates
  const owners = new Map<string, string>()
  const rejected = new Set<string>()
  for (const { key, area, l } of entries) {
    if (!key || !area || complexes.has(key)) continue
    const review = reviewed.get(key)
    const supplied = numbers.get(key)
    const number = review?.number ?? supplied
    if (!number?.includes('-') || supplied === null || !compatible(number, supplied ?? '')) continue
    if (review?.way || review?.map || review?.addressOnly) continue
    const floors = review?.floors ?? l.floors
    // Avoid attaching a new building to a previous structure on its parcel.
    const year = listingYear(l)
    if (!review?.model && Math.max(review?.builtYear ?? 0, year || 0) > 2021) rejected.add(key)
    if (!floors) continue
    const row = models[area.district]?.[number + '/' + floors]
    if (!row || (review?.model && review.model !== row[0]) || (l.floors && l.floors !== floors)) {
      rejected.add(key)
      continue
    }
    const [modelId, y, x] = row
    if (!review?.model && !modelId.startsWith('13109-bldg-')) continue
    const existing = owners.get(modelId)
    if (existing && existing !== key) {
      rejected.add(existing)
      rejected.add(key)
    }
    owners.set(modelId, key)
    if (candidates.get(key) && candidates.get(key)?.modelId !== modelId) rejected.add(key)
    const city = modelId.startsWith('13109-') ? '13109-shinagawa-ku' : '13103-minato-ku'
    candidates.set(key, {
      lat: y / 1e6,
      lng: x / 1e6,
      reference: area.district + number,
      precision: 'building',
      via: 'model',
      modelId,
      source: 'https://www.geospatial.jp/ckan/dataset/plateau-' + city + '-2025',
      addressSource: review?.source,
    })
  }
  for (const key of rejected) candidates.delete(key)
  return candidates
}

export function createLocator(
  records: Listing[],
  { buildings, streets, towers, registry, models, vicinity, pins }: References,
): Locate {
  const ways = new Map<string, Building | null>()
  for (const [district, rows] of Object.entries(buildings)) {
    for (const way of rows) {
      for (const alias of way[3]) {
        const name = buildingName(alias)
        if (!name) continue
        const key = district + '/' + name
        const prev = ways.get(key)
        ways.set(key, prev === undefined || prev?.[0] === way[0] ? way : null)
      }
    }
  }

  // Use the complete catalog before filtering by source, price kind or day.
  // A missing suffix can only be completed when all explicit numbers agree.
  const numbers = new Map<string, string | null>()
  const entries = records.map((l) => {
    const area = wardAddress(l.address, l.building)
    const name = buildingName(l.building)
    const key = area && name ? area.district + '/' + name : ''
    if (key && area?.number) {
      const prev = numbers.get(key)
      if (prev === undefined || (prev && area.number.startsWith(prev + '-'))) numbers.set(key, area.number)
      else if (prev && !compatible(prev, area.number)) numbers.set(key, null)
    }
    return { l, area, key, name }
  })
  const matches = matchModels(entries, numbers, models)
  function resolve({ l, area, key, name }: Entry): Point | undefined {
    const base = fallback(l, area, name)
    if (!area || base?.precision === 'manual' || base?.via === 'listing') return base
    const options = complexes.get(key)
    if (options) {
      const wing = matchWing(l, area, options, buildings)
      if (wing) return wing
    }
    const way = options ? undefined : ways.get(key)
    const curated = base?.precision === 'building'
    const shared = way === null && !curated ? null : numbers.get(key)
    const number = shared ?? area.number
    const street = streetPoint(streets, area, number)
    // The small hand-checked OSM list disambiguates duplicate outlines (e.g. annexes).
    const building = curated ? base : way ? outlinePoint(way) : undefined
    // A spelling variant on the same unambiguous outline must pass the same door check.
    const checked = reviewed.get(key) ?? (building && checkedWays.get(area.district + '/' + building.source))
    const model = !building && shared !== null && matches.get(key)
    if (model && metres(model, area.point) <= 1000) {
      const door = checked ? streetPoint(streets, area, checked.number) : street
      if (checked?.model || (door?.precision === 'address' && metres(model, door) <= 36)) return model
    }
    if (checked) {
      // A land parcel (地番) and residential number (住居表示) can identify
      // the same building. Only allow documented pairs on this specific wing.
      const alternate = checked.alternate?.number === area.number ? checked.alternate : undefined
      if (!alternate && !compatible(checked.number, area.number) && area.number !== checked.parcel)
        return streetPoint(streets, area, area.number) ?? area.point
      const reference = area.district + (alternate?.number ?? checked.number)
      const door = streetPoint(streets, area, alternate?.number ?? checked.number)
      const floorsAgree = !checked.floors || !l.floors || checked.floors === l.floors
      const yearAgree = !checked.outline || !checked.builtYear || !l.built ||
        Math.abs(Number(l.built.slice(0, 4)) - checked.builtYear) <= 1
      if (
        checked.way && floorsAgree && yearAgree && building?.source === osm(checked.way) &&
        (!door || metres(door, building) <= 240)
      )
        return withUserPin({ ...building, reference, addressSource: alternate?.source ?? checked.source, via: 'review' }, area.district)
      // Never transfer a reviewed outline to another building after an OSM refresh.
      if (checked.way) return door ? { ...door, addressSource: alternate?.source ?? checked.source, via: 'review' } : area.point
      if (!building && shared !== null && compatible(checked.number, number) && door) {
        if (door.precision === 'address' && checked.lat && checked.lng && checked.map) {
          const pin = { lat: checked.lat, lng: checked.lng }
          if (metres(door, pin) <= 55)
            return { ...pin, precision: 'building', reference, source: checked.map, via: 'operator' }
        }
        return { ...door, addressSource: checked.source, via: 'review' }
      }
    }
    // Some surveyed buildings have a parcel number on OSM (e.g. 568),
    // distinct from the residential address. For those curated ways use
    // the independent distance check. Otherwise enforce all known numbers.
    const tag = way?.[4]?.normalize('NFKC') ?? ''
    const agrees = compatible(tag, number) || (curated && !!street && !streets[area.district]?.[tag])
    const close =
      !building || !street || metres(street, building) <= (street.precision === 'address' ? 100 : 240)
    if (building && shared !== null && agrees && close) {
      if (street) return { ...building, reference: street.reference, inferred: street.inferred }
      return building
    }
    const own = agrees && close ? street : streetPoint(streets, area, area.number)
    if (own?.precision === 'address') return own
    if (key && !building && shared !== null) {
      // The local indexes only supply references. No promotion to a building
      // from a registered business address or an uncorroborated portal pin.
      const coords = towers?.[area.district]?.[name]
      if (Array.isArray(coords)) {
        const candidate = { lat: coords[0], lng: coords[1] }
        if (
          Number.isFinite(candidate.lat) &&
          Number.isFinite(candidate.lng) &&
          metres(candidate, area.point) <= 1000 &&
          (!own || metres(candidate, own) <= 240)
        )
          return {
            ...candidate,
            precision: 'nearby',
            via: 'tower',
            source: 'https://towers.select/tokyo/landprice/',
            reference: own?.reference ?? area.district,
          }
      }
      const entry = registry?.[area.district]?.[name]
      const place = nearby.get(key)
      if (place && compatible(place.number, number) && (!entry || entry[0] === place.number)) {
        const door = streetPoint(streets, area, place.number)
        const addressSource =
          place.source ??
          'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html'
        if (door?.precision === 'address') return { ...door, addressSource, via: 'facility', inferred: true }
        if (place.lat && place.lng) {
          const pin = { lat: place.lat, lng: place.lng }
          if (metres(pin, area.point) <= 1000 && (!door || metres(pin, door) <= 180))
            return {
              ...pin,
              precision: 'nearby',
              via: place.type === 'property' ? 'property' : 'facility',
              source: addressSource,
              addressSource,
              reference: area.district + place.number,
            }
        }
      }
      if (
        Array.isArray(entry) &&
        typeof entry[0] === 'string' &&
        /^[1-9]\d*-[1-9]\d*$/.test(entry[0]) &&
        Number.isInteger(entry[1]) &&
        entry[1] >= 1 &&
        compatible(entry[0], number)
      ) {
        const inferred = streetPoint(streets, area, entry[0])
        if (inferred && (!own || inferred.precision === 'address'))
          return { ...inferred, via: 'registry', inferred: true }
      }
    }
    if (own) return own
    // A portal's vicinity pin belongs only to the listing that supplied it.
    if (l.sourcePoint && metres(l.sourcePoint, area.point) <= 1000)
      return { ...l.sourcePoint, precision: 'nearby', source: l.url }
    if (base?.precision === 'block' && base !== area.point && !number && shared !== null)
      return { ...base, precision: 'street' }
    return area.point
  }
  // Keep approximate evidence out of the building matcher. Even matching
  // addresses can refer to different wings or to a shop at the entrance.
  function refine(entry: Entry, current?: Point): Point | undefined {
    if (!current || (current.precision !== 'block' && current.precision !== 'street')) return current
    const { area, name, key, l } = entry
    const hint = vicinity?.[key]
    if (!area || !key || !hint || numbers.get(key) === null) return current
    const { number, kind, source, addressSource, lat, lng } = hint
    if (!/^https:\/\//.test(source) || (addressSource && !/^https:\/\//.test(addressSource))) return current
    if (number && !/^[1-9]\d*(?:-[1-9]\d*)?$/.test(number)) return current
    const prior = [numbers.get(key), reviewed.get(key)?.number, registry?.[area.district]?.[name]?.[0]]
    if (prior.some((n) => n && (!number || !compatible(number, n)))) return current
    if (hint.floors && l.floors && hint.floors !== l.floors) return current
    if (hint.year && l.built && Math.abs(hint.year - Number(l.built.slice(0, 4))) > 1) return current
    // Multiple outlines can corroborate a shared street block, but cannot
    // disambiguate a door or a pin. Check every outline in the current index.
    const ambiguous = ways.get(key) === null
    if (ambiguous && kind !== 'sources' && kind !== 'candidate') return current
    const door = streetPoint(streets, area, ambiguous ? number.split('-')[0] : number)
    if (kind === 'candidate' || kind === 'sources') {
      if (!door || (current.precision === 'street' && door.precision !== 'address')) return current
      if (ambiguous) {
        const shapes = buildings[area.district].filter((row) => row[3].some((s) => buildingName(s) === name))
        if (shapes.some((row) => metres(outlinePoint(row), door) > 100 || !compatible(number, row[4] ?? '')))
          return current
      }
      if (metres(door, area.point) > 1000 || (current.precision === 'street' && metres(door, current) > 180))
        return current
      return { ...door, via: kind, addressSource: source, inferred: true }
    }
    if (!['poi', 'osm', 'estimate', 'alias'].includes(kind)) return current
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return current
    const pin = { lat, lng }
    if (metres(pin, area.point) > 1000 || (current.precision === 'street' && metres(pin, current) > 120))
      return current
    if (door && metres(pin, door) > (door.precision === 'address' ? 35 : 120)) return current
    return {
      ...pin, source, addressSource, reference: area.district + number,
      via: kind, inferred: true, precision: 'nearby',
    }
  }
  // Independently reviewed, named property markers. A shared street or
  // facility, a camera centre, and an ad's vicinity pin never enter this index.
  function propertyPoint({ area, key, name, l }: Entry, prior?: Point): Point | undefined {
    const entry = pins?.[key]
    if (!entry || !key || !area || prior?.via === 'listing' || atBuilding(prior)) return prior
    const year = listingYear(l)
    // A shared name may refer to several verified wings. Never select by array order.
    let pin: PropertyPin
    if (Array.isArray(entry)) {
      const found = entry.filter((p) => p && reviewedListing(p, l, area.number, year))
      if (found.length !== 1) return prior
      pin = found[0]
    } else {
      pin = entry
      if (pin.matches !== undefined && !reviewedListing(pin, l, area.number, year)) return prior
    }
    const { lat, lng, id, source, number, provider } = pin
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !id || !/^https:\/\//.test(source)) return prior
    if (!['OSM', 'Overture', 'PLATEAU', 'TOWERS.SELECT', 'portfolio', 'property'].includes(provider)) return prior
    if (typeof number !== 'string' || (number && !/^[1-9]\d*(?:-[1-9]\d*)?$/.test(number))) return prior
    if (complexes.has(key)) return prior
    const review = propertyReview(pin)
    if (ways.get(key) === null && !reviewedParts(pin, review?.sameBuildingWays, buildings[area.district], name))
      return prior
    const checked = reviewed.get(key)
    if (checked?.way && checked.floors && l.floors && checked.floors !== l.floors) {
      if (!pin.matches || provider !== 'OSM' || source !== osm(checked.way) ||
        pin.floors !== checked.floors || review?.listedFloors !== l.floors) return prior
    }
    const shared = numbers.get(key)
    if (pin.matches !== undefined) {
      if (!number.includes('-')) return prior
      if (l.floor && pin.floors && l.floor > pin.floors) return prior
      if (shared === null && area.number !== number &&
        !(pin.floors && pin.floors === l.floors && pin.year && year && Math.abs(pin.year - year) <= 1)) return prior
    } else if (shared === null) return prior
    const knownNumber = pin.matches ? area.number : shared || checked?.number || ''
    if (!compatible(knownNumber, number) || !compatible(checked?.number ?? '', number)) return prior
    if (pin.floors && l.floors && pin.floors !== l.floors) {
      if (review?.listedFloors !== l.floors || Math.abs(pin.floors - l.floors) !== 1) return prior
    }
    if (pin.year && year !== null && (pin.matches || l.built)) {
      const gap = Math.abs(pin.year - year)
      if (gap > 1 && (gap !== 2 || review?.listedYear !== year)) return prior
    }
    const referenceNumber = knownNumber.length > number.length ? knownNumber : number
    const door = streetPoint(streets, area, referenceNumber)
    // A verified large building can extend well behind its address marker.
    const doorLimit = reviewedRadius(review?.addressRadiusM, 45, 125)
    const streetCap = pin.matches && door?.precision === 'street' ? 350 : 300
    const streetLimit = reviewedRadius(review?.streetRadiusM, 160, streetCap)
    if (metres(pin, area.point) > 1000 || (door && metres(pin, door) > (door.precision === 'address' ? doorLimit : streetLimit)))
      return prior
    if (prior && prior.precision !== 'block') {
      // A verified door can disprove an earlier vicinity estimate.
      const nearbyLimit = door?.precision === 'address' ? reviewedRadius(review?.nearbyRadiusM, 75, 200) : 75
      const limit = prior.precision === 'address' ? doorLimit : prior.precision === 'street' ? streetLimit : nearbyLimit
      if (metres(pin, prior) > limit) return prior
    }
    return {
      lat, lng, precision: 'building', via: 'pin', source, provider, pinId: provider + '/' + id,
      reference: area.district + referenceNumber,
    }
  }
  const index = new Map(entries.map((entry) => [entry.l.id, propertyPoint(entry, refine(entry, resolve(entry)))]))
  // Resolve confirmed aliases against the original catalog in one pass. A new
  // source, a moved pin or competing corrections invalidate the association.
  const corrections = new Map<string, Point | null>()
  const keyFor = (p: Coordinates & { source: string }) => p.lat + ',' + p.lng + '/' + p.source
  for (const { l } of entries) {
    const old = l.reviewedPoint?.replaces
    if (!old) continue
    const pin = index.get(l.id)
    if (pin?.via !== 'listing' || pin.precision !== 'building' || pin.markerSource || !(metres(old, pin) <= 100)) continue
    const key = keyFor(old)
    const prior = corrections.get(key)
    if (prior === undefined) corrections.set(key, pin)
    else if (prior && keyFor(prior) !== keyFor(pin)) corrections.set(key, null)
  }
  if (corrections.size) {
    for (const [id, p] of index) {
      if (p?.precision !== 'building' || p.markerSource) continue
      const pin = corrections.get(keyFor(p))
      if (pin) index.set(id, pin)
    }
  }
  return (l) => index.get(l.id)
}
