import { load } from '../src/html.ts'
import type { Details } from './model.ts'
import { validImage, type ImageSource } from './suumo.ts'
import { roomNumber } from './room-number.ts'

const compact = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\s\u200b]/g, '')
    .toUpperCase()

function mismatch(): never {
  throw Error('SUUMO rental detail does not match listing')
}

function unique<T>(values: (T | null)[]): T | null {
  const known = new Set(values.filter((value): value is T => value != null))
  if (known.size > 1) mismatch()
  return known.values().next().value ?? null
}

function level(value: string) {
  const m = /^(地下|B)?([1-9]\d{0,2})階$/.exec(value)
  if (!m || Number(m[2]) > (m[1] ? 100 : 300)) return null
  return m[1] ? -Number(m[2]) : Number(m[2])
}

function facing(value: string) {
  const dir = compact(value)
    .replace(/向き?$/, '')
    .replace(/^([東西])([南北])$/, '$2$1')
  return /^(?:[東西南北]|[南北][東西])$/.test(dir) ? dir : null
}

// List and agency titles can spell the same wing differently. Keep the
// wing mandatory on both sides, and never translate a direction globally.
function buildingTitle(value: string) {
  return compact(value)
    .replace(/・/g, '')
    .replace(/^白金ザスカイ(?:WEST棟?|西棟)/, '白金ザスカイ西棟')
    .replace(/^白金ザスカイ(?:EAST棟?|東棟)/, '白金ザスカイ東棟')
}

function area(value: string) {
  const n = Number(/^(\d+(?:\.\d+)?)M2$/.exec(value)?.[1])
  return n >= 0.01 && n <= 1000000 ? n : null
}

const rooms = [
  /^(?:居室・リビング|リビング|居室|LDK)$/,
  /^キッチン$/,
  /^(?:バス・シャワールーム|浴室)$/,
  /^(?:その他部屋・スペース|洋室|和室|寝室)$/,
  /^(?:洗面設備|洗面所|独立洗面台)$/,
  /^トイレ$/,
  /^玄関$/,
  /^収納$/,
  /^(?:バルコニー|テラス|眺望)$/,
]

// A grouped JNC page may now show another agency's offer. Only its own
// SUUMO物件コード identifies the full-size images in the primary gallery.
function gallery($: ReturnType<typeof load>, code: string | null): ImageSource[] {
  if (!code || !/^\d+$/.test(code) || $('#js-view_gallery-list').length !== 1) return []
  const prefix =
    'https://img01.suumo.com/front/gazo/fr/bukken/' + code.slice(-3) + '/' + code + '/' + code + '_'
  const seen = new Set<string>()
  const categories = new Set<number>()
  const ranked: { rank: number; image: ImageSource }[] = []
  for (const img of $('#js-view_gallery-list img.property_view_object-img[alt]').toArray()) {
    const url = $(img).attr('data-src') || $(img).attr('src') || ''
    if (seen.has(url) || !url.startsWith(prefix) || !validImage(url)) continue
    const suffix = url.slice(prefix.length)
    const caption = $(img).attr('alt')!.normalize('NFKC').trim()
    const label = caption.split(/\s/)[0]
    // 「その他部屋・スペース」 is a room category, not a disclaimer.
    if (
      /(?:別|他)(?:の)?(?:部屋|号室|住戸)|同タイプ|同仕様|モデルルーム|イメージ/.test(
        caption.slice(label.length),
      )
    )
      continue
    const plan = suffix === 'co.jpg' && /^(?:間取り図|間取図|間取り)$/.test(label)
    const facade = suffix === 'go.jpg' && /^(?:建物外観|外観)$/.test(label)
    const category = rooms.findIndex((re) => re.test(label))
    if (!plan && !facade && (category < 0 || !/^(?:r|\d+)o\.jpg$/.test(suffix))) continue
    const rank = plan
      ? -1
      : facade
        ? 2 * rooms.length
        : category + (categories.has(category) ? rooms.length : 0)
    ranked.push({ rank, image: { kind: plan ? 'plan' : 'photo', url } })
    categories.add(category)
    seen.add(url)
  }
  return ranked.sort((a, b) => a.rank - b.rank).map((row) => row.image)
}

export function rentDetail(html: string, target: Details & { id: string }) {
  const $ = load(html)
  const url = /^https:\/\/suumo\.jp\/chintai\/(jnc|bc)_(\d+)\/$/.exec(target.url)
  const canonical = $('link[rel="canonical"]')
  if (
    !url ||
    target.kind !== 'rent' ||
    target.source !== 'SUUMO' ||
    target.id !== 'suumo-' + url[1] + '-' + url[2] ||
    canonical.length !== 1 ||
    canonical.attr('href') !== target.url
  )
    throw Error('SUUMO unexpected rental detail URL')

  // Skip related properties, agency tables and free-form descriptions.
  const main = $('table.property_view_table')
  const overview = $('table.table_gaiyou')
  const title = $('h1.section_h1-header-title')
  if (main.length !== 1 || overview.length > 1 || title.length !== 1) mismatch()
  const fields = new Map<string, string[]>()
  for (const th of main.add(overview).find('tr > th').toArray()) {
    const name = compact($(th).text()).replace(/ヒント$/, '')
    const value = compact($(th).next('td').text())
    if (!value || /^[-―ー]+$/.test(value)) continue
    if (!fields.has(name)) fields.set(name, [])
    fields.get(name)!.push(value)
  }
  const read = (...keys: string[]) => keys.flatMap((k) => fields.get(k) ?? [])
  const name = buildingTitle(target.building)
  const heading = buildingTitle(title.text())
  let suffix = heading.slice(name.length)
  // Some offers repeat the building's reading in kana before the room.
  // Only strip a reading that contains the name's own katakana fragment.
  const reading = /^\(([ァ-ヺー]{4,})\)/.exec(suffix)
  if (reading && name.match(/[ァ-ヺー]{3,}/g)?.some((part) => reading[1].includes(part)))
    suffix = suffix.slice(reading[0].length)
  const floorTag = /^([1-9]\d{0,2})(?:F|階)(?:号室)?$/.exec(suffix)
  const address = (s: string) =>
    compact(s)
      .replace(/^東京都/, '')
      .replace(/丁目$/, '')
  if (
    !name ||
    !heading.startsWith(name) ||
    (suffix && !floorTag && !/^(?:#?(?:[A-Z]-?\d|[A-Z]?-?[\dX*○●]{2,5}[A-Z]?)号室|#\d{2,5})$/.test(suffix)) ||
    !/^(?:品川区|港区).+/.test(address(target.address)) ||
    unique(read('所在地', '住所').map(address)) !== address(target.address) ||
    !target.layout ||
    unique(read('間取り')) !== compact(target.layout) ||
    !target.area ||
    unique(read('専有面積').map(area)) !== target.area
  )
    mismatch()

  const code = unique(read('SUUMO物件コード'))
  if (url[1] === 'bc' && code && code !== url[2]) mismatch()
  const levels = read('階建', '階建て')
    .map((s) => s.split('/'))
    .filter((p) => p.length === 2)
  const floor = unique([...read('階', '所在階'), ...levels.map(([f]) => f)].map(level))
  const floors = unique(
    levels.map(([, f]) => {
      const n = Number(
        /^(?:地下\d+階?(?:付|付き)?)?(?:地上)?([1-9]\d{0,2})階(?:地下\d+階?)?建て?$/.exec(f)?.[1],
      )
      return n <= 300 ? n : null
    }),
  )
  const direction = unique(read('向き', '主要採光面').map(facing))
  const built = unique(
    read('築年月').map((v) => {
      const m = /^((?:1[89]|2\d)\d{2})年(0?[1-9]|1[0-2])月$/.exec(v)
      return m ? m[1] + '-' + m[2].padStart(2, '0') : null
    }),
  )
  const room = unique([floorTag ? '' : suffix, ...read('号室', '部屋番号', '住戸番号')].map(roomNumber))
  const balconyArea = unique(read('バルコニー面積').map(area))
  const highest = floors ?? target.floors
  const current = floor ?? target.floor
  if (
    (floorTag && Number(floorTag[1]) !== floor) ||
    (current && highest && current > highest) ||
    (floor && target.floor && floor !== target.floor) ||
    (floors && target.floors && floors !== target.floors) ||
    (direction && target.direction && direction !== facing(target.direction)) ||
    (built && target.built && built !== target.built) ||
    (room && target.room && room !== roomNumber(target.room)) ||
    (balconyArea && target.balconyArea && balconyArea !== target.balconyArea)
  )
    mismatch()
  return { floor, floors, direction, built, room, balconyArea, images: gallery($, code) }
}
