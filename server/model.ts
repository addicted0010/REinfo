export class ApiError extends Error {
  readonly status: number
  readonly field?: string
  row?: number

  constructor(status: number, code: string, field?: string) {
    super(code)
    this.status = status
    this.field = field
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'invalid_input')
  }
  return value as Record<string, unknown>
}

function text(value: unknown, field: string, max = 160): string {
  if (value == null) return ''
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new ApiError(400, 'invalid_input', field)
  }
  return value.trim()
}

function url(value: unknown, field: string) {
  const raw = text(value, field, 2048)
  if (!raw) return ''
  const parsed = URL.parse(raw)
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ApiError(400, 'invalid_url', field)
  }
  return parsed.href
}

function number(value: unknown, field: string, min: number, max: number, integer = true) {
  if (value == null) return null
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isSafeInteger(value))
  ) {
    throw new ApiError(400, 'invalid_input', field)
  }
  return value
}

const tokyo = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' })

// Keep the precision supplied by the publisher. A month is not its first day.
function date(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^(?:1[89]|2\d)\d{2}-\d{2}(?:-\d{2})?$/.test(value)) {
    throw new ApiError(400, 'invalid_date', field)
  }
  const stamp = new Date(value.length === 7 ? value + '-01' : value)
  if (
    !Number.isFinite(stamp.getTime()) ||
    stamp.toISOString().slice(0, value.length) !== value ||
    (field !== 'built' && value > tokyo.format(new Date()))
  ) {
    throw new ApiError(400, 'invalid_date', field)
  }
  return value
}

export type Observation = { date: string; end?: string; yen: number }
export function observation(input: unknown): Observation {
  const body = record(input)
  const start = date(body.date, 'date')
  const end = body.end == null ? undefined : date(body.end, 'end')
  if (end && (end.length !== start.length || end < start)) throw new ApiError(400, 'invalid_date', 'end')
  const yen = body.yen
  if (typeof yen !== 'number' || !Number.isSafeInteger(yen) || yen <= 0) {
    throw new ApiError(400, 'invalid_price', 'yen')
  }
  return end && end !== start ? { date: start, end, yen } : { date: start, yen }
}

export type WalkingRoute = { station: string; line: string; walk: number }
type Access = { station: string; walk: number | null; routes?: WalkingRoute[] }

// Keep the station, line and walking time together. The first route also feeds
// older clients that display only the nearest station.
export function walkingAccess(input: WalkingRoute[]): Access {
  const unique = new Map<string, WalkingRoute>()
  for (const route of input) {
    const key = route.line + '\0' + route.station
    const existing = unique.get(key)
    if (!existing || route.walk < existing.walk) {
      // Tie-break on the first occurrence of the best time, not an earlier slower walk.
      if (existing) unique.delete(key)
      unique.set(key, route)
    }
  }
  const routes = [...unique.values()].sort((a, b) => a.walk - b.walk)
  return {
    station: routes[0]?.station ?? '',
    walk: routes[0]?.walk ?? null,
    ...(routes.length && { routes }),
  }
}

function access(body: Record<string, unknown>): Access {
  const station = text(body.station, 'station')
  const walk = number(body.walk, 'walk', 0, 1440)
  if (body.routes == null) return { station, walk }
  if (!Array.isArray(body.routes) || body.routes.length > 32)
    throw new ApiError(400, 'invalid_input', 'routes')
  if (!body.routes.length) return { station, walk }
  return walkingAccess(
    body.routes.map((item) => {
      const r = record(item)
      const line = text(r.line, 'line').normalize('NFKC')
      const station = text(r.station, 'station').normalize('NFKC').replace(/駅$/, '').trim()
      const walk = number(r.walk, 'walk', 0, 1440)
      if (!station || walk == null) throw new ApiError(400, 'invalid_input', 'routes')
      return { station, line, walk }
    }),
  )
}

export function listing(input: unknown, mode: 'manual' | 'import' | 'catalog') {
  const body = record(input)
  const id = mode === 'manual' ? '' : text(body.id, 'id', 120)
  const link = url(body.url, 'url')
  if (
    (id && !/^[a-z0-9][a-z0-9-]*$/.test(id)) ||
    (!id && (mode === 'catalog' || (mode === 'import' && !link)))
  ) {
    throw new ApiError(400, 'invalid_input', 'id')
  }
  const building = text(body.building, 'building')
  if (!building) throw new ApiError(400, 'invalid_input', 'building')
  const kind = body.kind
  if (kind !== 'sale' && kind !== 'rent') throw new ApiError(400, 'invalid_input', 'kind')
  const floor = number(body.floor, 'floor', -100, 300)
  const floors = number(body.floors, 'floors', 1, 300)
  if (floor === 0 || (floor && floors && floor > floors)) throw new ApiError(400, 'invalid_input', 'floor')
  const built = body.built == null || body.built === '' ? null : date(body.built, 'built')
  if (built && built.length !== 7) throw new ApiError(400, 'invalid_date', 'built')
  // A portal's age in whole years belongs to a particular observation day.
  // Keep the pair distinct from an explicitly reported completion month.
  const ageYears = number(body.ageYears, 'ageYears', 0, 300)
  const ageAsOf = body.ageAsOf == null ? null : date(body.ageAsOf, 'ageAsOf')
  if (ageAsOf && ageAsOf.length !== 10) throw new ApiError(400, 'invalid_date', 'ageAsOf')
  if ((ageYears == null) !== (ageAsOf == null))
    throw new ApiError(400, 'invalid_input', ageYears == null ? 'ageYears' : 'ageAsOf')
  const { lat, lng } = body
  if (
    (lat != null || lng != null) &&
    (typeof lat !== 'number' ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      typeof lng !== 'number' ||
      !Number.isFinite(lng) ||
      Math.abs(lng) > 180)
  ) {
    throw new ApiError(400, 'invalid_coordinates', 'lat')
  }
  if (!Array.isArray(body.history) || body.history.length < 1)
    throw new ApiError(400, 'invalid_input', 'history')
  const mediaUrl = url(body.mediaUrl, 'mediaUrl')
  const room = text(body.room, 'room', 32)
  const balconyArea = number(body.balconyArea, 'balconyArea', 0.01, 1000000, false)
  return {
    id,
    details: {
      building,
      ...(room && { room }),
      address: text(body.address, 'address', 300),
      ...access(body),
      floor,
      floors,
      area: number(body.area, 'area', 0.01, 1000000, false),
      ...(balconyArea != null && { balconyArea }),
      layout: text(body.layout, 'layout', 48),
      direction: text(body.direction, 'direction', 48) || null,
      built,
      ...(body.ageYears !== undefined || body.ageAsOf !== undefined ? { ageYears, ageAsOf } : {}),
      kind: kind as 'sale' | 'rent',
      source: text(body.source, 'source') || 'Manual',
      url: link,
      ...(mediaUrl && { mediaUrl }),
      ...(lat != null && lng != null && { lat: lat as number, lng: lng as number }),
    },
    history: body.history.map(observation),
  }
}

// Only an identity-checked portal detail can supply this approximate point.
// The input allowlist in listing() intentionally excludes it.
export type Details = ReturnType<typeof listing>['details'] & {
  sourcePoint?: { lat: number; lng: number }
  // A reviewed listing can identify a particular wing even when the
  // original ad has a partial name or the wrong chome. Never import this field.
  reviewedPoint?: {
    building: string
    address: string
    district: string
    // A shared project marker does not identify the listing's wing.
    scope?: 'complex' | 'address'
    // Exact previous marker of a verified alias, never an address or a proximity match.
    replaces?: { source: string; lat: number; lng: number }
    lat: number
    lng: number
    source: string
    reference?: string
    addressSource?: string
    modelId?: string
    pinId?: string
  }
}
export type MediaKind = 'plan' | 'photo'

export function imageType(bytes: Buffer, mime: string) {
  // Only serve inert image formats. Never echo an arbitrary client-supplied MIME type.
  const png =
    bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    bytes.toString('latin1', 12, 16) === 'IHDR' &&
    bytes.toString('latin1', bytes.length - 8, bytes.length - 4) === 'IEND'
  const jpeg =
    bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) &&
    bytes.subarray(-2).equals(Buffer.from('ffd9', 'hex'))
  const webp =
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16)) &&
    bytes.readUInt32LE(4) === bytes.length - 8
  if (
    bytes.length < 20 ||
    !((png && mime === 'image/png') || (jpeg && mime === 'image/jpeg') || (webp && mime === 'image/webp'))
  )
    throw new ApiError(400, 'invalid_image')
  return mime
}
