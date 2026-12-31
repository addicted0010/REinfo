import { load } from '../src/html.ts'
import type { Details } from './model.ts'
import { validImage, type ImageSource } from './suumo.ts'
import { wardPoint } from '../src/wardGeo.ts'

type Sale = Pick<
  Details,
  'source' | 'kind' | 'url' | 'building' | 'layout' | 'area' | 'address' | 'built'
> & {
  id: string
}
const compact = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\s\u200b]/g, '')
    .toUpperCase()

function unique<T>(values: T[]) {
  const known = new Set(values.filter((v) => v != null))
  if (known.size > 1) throw Error('SUUMO conflicting detail fields')
  return known.values().next().value ?? null
}

function level(value: string) {
  const m = /^(地下|B)?([1-9]\d{0,2})階$/.exec(value)
  if (!m || Number(m[2]) > (m[1] ? 100 : 300)) return null
  return m[1] ? -Number(m[2]) : Number(m[2])
}

// Both RC39階地下3階建 and 地下3階付地上39階建 refer to 39 above-ground floors.
function height(value: string) {
  const above = value.replace(/地下\d+階(?:付(?:き)?)?/g, '')
  const m = /^[^\d/]*([1-9]\d{0,2})階建て?$/.exec(above)
  return m && Number(m[1]) <= 300 ? Number(m[1]) : null
}

const photoTypes = [
  /^(?:リビング|リビング・居室|LDK|ダイニング)$/,
  /^キッチン$/,
  /^(?:リビング以外の居室|洋室|和室|居室|寝室)$/,
  /^浴室$/,
  /^(?:現地外観写真|外観|外観写真)$/,
  /^(?:バルコニー|住戸からの眺望写真|庭|テラス)$/,
  /^(?:洗面台・洗面所|洗面所|トイレ|収納|玄関|その他内観|室内)$/,
  /^(?:エントランス|ロビー|その他共用部|駐車場|駐輪場)$/,
]

function gallery($: ReturnType<typeof load>, id: string): ImageSource[] {
  const seen = new Set<string>()
  const groups = new Set<number>()
  const photos: Array<{ rank: number; image: ImageSource }> = []
  const prefix = `gazo/bukken/030/N010000/img/${id.slice(-3)}/${id}/${id}_`
  for (const img of $('img[alt]').toArray()) {
    const label = compact($(img).attr('alt')!)
    const plan = label === '間取り図' || label === '間取図'
    const priority = plan ? -1 : photoTypes.findIndex((type) => type.test(label))
    if (!plan && priority < 0) continue
    const url = $(img).attr('rel') || $(img).attr('src') || ''
    if (!validImage(url)) continue
    const params = new URL(url).searchParams
    const file = params.get('src') || ''
    if (
      params.getAll('src').length !== 1 ||
      !file.startsWith(prefix) ||
      !/^\d+\.jpg$/.test(file.slice(prefix.length)) ||
      seen.has(file)
    )
      continue
    seen.add(file)
    // With a small download budget, prefer a mix of rooms over multiple living-room shots.
    const rank = !plan && groups.has(priority) ? photoTypes.length + priority : priority
    groups.add(priority)
    photos.push({ rank, image: { kind: plan ? 'plan' : 'photo', url } })
  }
  return photos.sort((a, b) => a.rank - b.rank).map((p) => p.image)
}

// SUUMO labels this map as the property's vicinity, not a surveyed building
// coordinate. Never use an agent's map, a viewport alone or arbitrary script data.
function vicinity($: ReturnType<typeof load>, listing: Sale): Details['sourcePoint'] {
  const map = $('[id="googleMapCanvas"]')
  if (map.length !== 1 || !map.is('#mainContents .section_h2 div')) return
  if (compact(map.closest('.section_h2').find('h2').text()) !== '周辺環境・地図') return
  const block = wardPoint(listing.address, listing.building)
  if (!block) return
  const settings = $('script:not([src])')
    .toArray()
    .map((el) => $(el).text().trim())
    .filter((s) => /^var\s+googleMapsSettings\s*=\s*\{/.test(s))
  if (settings.length !== 1) return
  const s = settings[0]
  if (s.match(/\b(?:initIdo|initKeido|markers)\b/g)?.length !== 3) return
  const body = /^[^{};]+\{([^{};]+)\bmarkers\s*:\s*new\s+Array\s*\(\s*\{([^{};]+)\}\s*\)\s*\}\s*;?$/.exec(s)
  if (!body) return
  const center = /\binitIdo\s*:\s*'(\d+\.\d+)'\s*,\s*initKeido\s*:\s*'(\d+\.\d+)'/.exec(body[1])
  const marker =
    /^\s*lat\s*:\s*'(\d+\.\d+)'\s*,\s*lng\s*:\s*'(\d+\.\d+)'\s*,\s*icon\s*:\s*'([^']*)'\s*,\s*click\s*:\s*''\s*$/.exec(
      body[2],
    )
  if (!marker || !center || center[1] !== marker[1] || center[2] !== marker[2]) return
  if (marker[3] && marker[3] !== '/jj/jjcommon/img/map/icon_map_011.png') return
  const lat = Number(marker[1]),
    lng = Number(marker[2])
  const distance =
    111320 * Math.hypot(lat - block.lat, (lng - block.lng) * Math.cos((block.lat * Math.PI) / 180))
  if (distance <= 800) return { lat, lng }
}

export function saleDetail(html: string, listing: Sale) {
  const $ = load(html)
  const link = $('link[rel="canonical"]')
  const url = /^https:\/\/suumo\.jp\/ms\/chuko\/tokyo\/sc_(shinagawa|minato)\/nc_(\d+)\/$/.exec(listing.url)
  if (
    !url ||
    listing.source !== 'SUUMO' ||
    listing.kind !== 'sale' ||
    listing.id !== 'suumo-nc-' + url[2] ||
    link.length !== 1 ||
    link.attr('href') !== listing.url
  )
    throw Error('SUUMO unexpected sale detail URL')

  // Overview and full specifications repeat some fields. Never read marketing
  // copy or let a missing cell borrow the next row's value.
  const fields = new Map<string, string[]>()
  for (const th of $('tr > th').toArray()) {
    const key = compact($(th).text()).replace(/ヒント$/, '')
    const value = compact($(th).next('td').text())
    if (!value || /^[-―ー]+$/.test(value)) continue
    if (!fields.has(key)) fields.set(key, [])
    fields.get(key)!.push(value)
  }
  const read = (...keys: string[]) => keys.flatMap((key) => fields.get(key) ?? [])
  const ward = url[1] === 'shinagawa' ? '品川区' : '港区'
  const address = (s: string) =>
    compact(s)
      .replace(/^東京都/, '')
      .split('[')[0]
      .replace(/丁目$/, '')
  const area = unique(
    read('専有面積').map((value) => Number(/^(\d+(?:\.\d+)?)M2(?:\([^()]*\))*$/.exec(value)?.[1])),
  )
  const built = unique(
    read('完成時期(築年月)', '築年月').map((value) => {
      const m = /^(\d{4})年(\d{1,2})月/.exec(value)
      return m ? m[1] + '-' + m[2].padStart(2, '0') : null
    }),
  )
  if (
    !area ||
    area !== listing.area ||
    unique(read('物件名')) !== compact(listing.building) ||
    !listing.layout ||
    unique(read('間取り')) !== compact(listing.layout) ||
    !address(listing.address).startsWith(ward) ||
    unique(read('住所', '所在地').map(address)) !== address(listing.address) ||
    (built && listing.built && built !== listing.built) ||
    read('販売戸数').some((value) => value !== '1戸')
  )
    throw Error('SUUMO sale detail does not match listing')

  const combined = read('所在階/構造・階建', '所在階/構造・階建て')
    .map((v) => v.split('/'))
    .filter((parts) => parts.length === 2)
  const floor = unique([...read('所在階'), ...combined.map((parts) => parts[0])].map(level))
  const floors = unique(
    [...read('構造・階建て', '構造・階建'), ...combined.map((parts) => parts[1])].map(height),
  )
  if (floor && floors && floor > floors) throw Error('SUUMO inconsistent floor count')
  const direction = unique(
    read('向き').map((value) => {
      const dir = value.replace(/向き?$/, '').replace(/^([東西])([南北])$/, '$2$1')
      return /^(?:[東西南北]|[南北][東西])$/.test(dir) ? dir : null
    }),
  )
  const sourcePoint = vicinity($, listing)
  return { floor, floors, direction, images: gallery($, url[2]), ...(sourcePoint && { sourcePoint }) }
}
