import { load } from '../src/html.ts'
import type { Candidate } from '../src/types.ts'
import { walkingAccess, type WalkingRoute } from './model.ts'

const wards = {
  shinagawa: { code: '13109', name: '品川区' },
  minato: { code: '13103', name: '港区' },
} as const
export type RentalWard = keyof typeof wards
const origin = 'https://www.rehouse.co.jp'
const maxPages = 8
const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
const compact = (s: string) => normalize(s).replaceAll(' ', '')

export function rentalUrl(ward: RentalWard, page = 1) {
  return (
    origin + '/rent/area/prefecture/13/city/' + wards[ward].code + '/' + (page === 1 ? '' : '?page=' + page)
  )
}

function invalid(where: string): never {
  throw new Error('三井のリハウス: ' + where)
}

// Only explicit monetary amounts count. A dash, a month multiplier or
// a combined fee label cannot establish a matching amount across portals.
export function rentalFeeYen(text: string): number | null {
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,4}))?\s*(万?)円$/.exec(normalize(text))
  if (!match || (match[2] && !match[3])) return null
  const whole = Number(match[1].replaceAll(',', ''))
  const value = match[3] ? whole * 10000 + Number((match[2] || '').padEnd(4, '0')) : whole
  return Number.isSafeInteger(value) ? value : null
}

function rent(text: string) {
  const price = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,4}))?万円$/.exec(compact(text))
  if (!price) return invalid('invalid rent')
  const yen = Number(price[1].replaceAll(',', '')) * 10000 + Number((price[2] || '').padEnd(4, '0'))
  if (!Number.isSafeInteger(yen) || yen <= 0) return invalid('invalid rent')
  return yen
}

// One public page groups multiple individually priced ads under the same building.
// Read only the factual fields shown in each card. Never fetch details or media.
function parsePage(html: string, today: string, ward: RentalWard, page: number) {
  const $ = load(html)
  const name = wards[ward].name
  if (!compact($('title').text()).includes('東京都' + name + 'の賃貸物件情報')) return invalid('wrong ward')
  const range = /(\d+)[〜~](\d+)件表示\/(\d+)件中/.exec(compact($('main').text()).replaceAll(',', ''))
  if (!range) return invalid('missing result count')
  const [first, last, total] = range.slice(1).map(Number)
  const cards = $('.property-index-lease-list .property-index-lease-card')
  if (
    !cards.length ||
    first > last ||
    last > total ||
    cards.find('.property-section').length !== last - first + 1
  )
    return invalid('incomplete page')
  if (last < total) {
    const next = rentalUrl(ward, page + 1)
    if (
      page >= maxPages ||
      !$('a[href]')
        .toArray()
        .some((a) => {
          const href = $(a).attr('href')
          return href === next || href === next.slice(origin.length)
        })
    )
      return invalid('incomplete pagination')
  }
  const rows: Candidate[] = []
  for (const node of cards.toArray()) {
    const card = $(node)
    const property = compact(card.find('.description-tag').text())
    if (/店舗|事務所/.test(property)) continue
    if (!/マンション|一戸建|アパート|戸建て|テラスハウス/.test(property))
      return invalid('unexpected property type')
    const building = normalize(card.find('.property-title').text())
    const paragraphs = card.find('.description-section .content p')
    paragraphs.find('br').replaceWith('、')
    const info = paragraphs.toArray().map((el) => normalize($(el).text()))
    const location = info[0]?.replace(/^東京都/, '')
    if (!building || !location?.startsWith(name)) return invalid('unexpected building')
    const walks: WalkingRoute[] = []
    for (const text of info.slice(1)) {
      for (const route of text.split(/(?<=分)[\s、/]+/)) {
        if (/バス|停歩|停留所|乗車|自転車|bus/i.test(route)) continue
        const match = /^(?:(.+?)\s+)?(\S+)駅\s*徒歩\s*(\d+)分/.exec(route)
        if (match && +match[3] <= 1440)
          walks.push({ line: match[1] ?? '', station: match[2], walk: +match[3] })
      }
    }
    const access = walkingAccess(walks)
    const date = info.map((x) => /^(\d{4})年(\d{1,2})月/.exec(x)).find(Boolean)
    const built = date && +date[2] > 0 && +date[2] <= 12 ? date[1] + '-' + date[2].padStart(2, '0') : null
    for (const entry of card.find('.property-section').toArray()) {
      const section = $(entry)
      const href = section.find('a[data-test="detail-button"]').attr('href') || ''
      const key = /^\/rent\/bkdetail\/([a-zA-Z0-9]+)\/$/.exec(href)
      if (!key) return invalid('unexpected listing URL')
      const fields = normalize(section.find('.property-description p').text()).split(/\s*\/\s*/)
      const areaIndex = fields.findIndex((f) => /^\d+(?:\.\d+)?\s*m2$/.test(f))
      if (areaIndex < 1) return invalid('missing floor area')
      const area = Number(fields[areaIndex].replace(/\s*m2$/, ''))
      const floor = areaIndex > 1 ? /^(地下)?(\d+)階$/.exec(fields[0]) : null
      const direction = /^([東西南北]{1,3})向き$/.exec(fields[areaIndex + 1] || '')
      const management = normalize(section.find('.rent-info-wrapper .management-fee').text())
      rows.push({
        id: 'rehouse-rent-' + key[1].toLowerCase(),
        building,
        kind: 'rent',
        source: '三井のリハウス',
        url: origin + href,
        address: '東京都' + location,
        ...access,
        floor: floor ? (floor[1] ? -1 : 1) * Number(floor[2]) : null,
        floors: null,
        layout: fields[areaIndex - 1].replace(/^[-―—]$/, ''),
        area,
        direction: direction?.[1] || null,
        built,
        managementYen: rentalFeeYen(management.replace(/^管理費等?\s*:?\s*/, '')),
        history: [{ date: today, yen: rent(section.find('.rent-info-wrapper .price-text').text()) }],
      })
    }
  }
  return { first, last, total, rows }
}

export async function collectRent(
  get: (url: string) => Promise<string>,
  today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date()),
  ward?: RentalWard,
): Promise<Candidate[]> {
  const items = new Map<string, Candidate>()
  const selected: RentalWard[] = ward ? [ward] : ['shinagawa', 'minato']
  for (const target of selected) {
    let previous = 0
    let expected: number | undefined
    for (let page = 1; page <= maxPages; page++) {
      const { rows, first, last, total } = parsePage(await get(rentalUrl(target, page)), today, target, page)
      if (first !== previous + 1 || (expected !== undefined && expected !== total))
        return invalid('unstable pagination')
      for (const row of rows) {
        if (items.has(row.id!)) return invalid('duplicate rental ad')
        items.set(row.id!, row)
      }
      if (last === total) break
      expected = total
      previous = last
    }
  }
  if (!items.size) return invalid('empty rental result')
  return [...items.values()]
}
