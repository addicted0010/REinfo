import { createHash } from 'node:crypto'
import { load } from '../src/html.ts'

const wards = { shinagawa: '品川区', minato: '港区' }
type Ward = keyof typeof wards
const origin = 'https://suumo.jp'

export type NewCondo = {
  id: string
  building: string
  address: string
  url: string
  phase: string
  priceText: string
  low: number | null
  high: number | null
  layout: string
  areaText: string
  delivery: string
  access: string
}

export function newCondoUrl(ward: Ward, page = 1): string {
  return origin + '/ms/shinchiku/tokyo/sc_' + ward + '/' + (page === 1 ? '' : '?page=' + page)
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const compact = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')

function yen(s: string) {
  const match = /^(?:(\d+)億)?(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,4}))?万)?円$/.exec(s)
  if (!match) return null
  const [, oku = '0', man = '0', fraction = ''] = match
  const value = Number(oku) * 1e8 + Number(man.replaceAll(',', '')) * 1e4 + Number(fraction.padEnd(4, '0'))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

// Do not apply a neighbouring plan's price to a phase marked 未定.
function prices(text: string) {
  const raw = compact(text)
  const unknown = { low: null, high: null }
  if (raw.includes('未定')) return unknown
  // 台 indicates a price band. Store the quoted markers, retaining the
  // full wording in priceText, including the unit of rounding and any notes.
  const parts = raw
    .replace(/(?:※.*|\/予定|\(予定\))$/, '')
    .replaceAll('円台', '円')
    .split(/[~〜・]/)
  if (parts.length > 2) return unknown
  const low = yen(parts[0])
  const high = parts.length === 2 ? yen(parts[1]) : low
  return low && high && low <= high ? { low, high } : unknown
}

export function newCondoPage(
  html: string,
  ward: Ward,
  page = 1,
): {
  rows: NewCondo[]
  skipped: number
  total: number
} {
  const $ = load(html)
  const title = compact($('title').text())
  if (!title.includes(wards[ward] + 'の新築マンション')) throw Error('SUUMO unexpected new condo page')
  const current = compact($('.sortbox_pagination--current').first().text())
  if ((page !== 1 || current) && Number(current) !== page)
    throw Error('SUUMO unexpected new condo page number')
  const base = newCondoUrl(ward)
  const links = $('.sortbox_pagination a[href]')
    .toArray()
    .map((el) => URL.parse($(el).attr('href')!, origin))
    .filter((url) => url && url.origin + url.pathname === base)
  const total = Math.max(page, ...links.map((url) => Number(url?.searchParams.get('page')) || 1))
  if (
    !Number.isSafeInteger(total) ||
    (page < total && !links.some((url) => url?.href === newCondoUrl(ward, page + 1)))
  )
    throw Error('SUUMO unexpected new condo pagination')
  const count = Number(title.match(/掲載件数:([\d,]+)/)?.[1].replaceAll(',', ''))
  const size = Number($('.sortbox_number_select option[selected]').first().attr('value'))
  if (count && size && Math.ceil(count / size) !== total) throw Error('SUUMO new condo page count mismatch')

  const rows: NewCondo[] = []
  const ids = new Set<string>()
  let skipped = 0
  for (const card of $('.cassette_list .property_unit').toArray()) {
    const ad = $(card)
    const title = ad.find('h2 a.cassette_header-title')
    const building = clean(title.text())
    const link = URL.parse(title.attr('href') || '', origin)
    const url = link ? link.origin + link.pathname : ''
    const nc = url.startsWith(base) && /^nc_(\d+)\/$/.exec(url.slice(base.length))?.[1]
    const fields = new Map(
      ad
        .find('.cassette_basic-item')
        .toArray()
        .map((el) => [
          compact($(el).find('.cassette_basic-title').text()),
          clean($(el).find('.cassette_basic-value').text()),
        ]),
    )
    const address = '東京都' + compact(fields.get('所在地') || '').replace(/^東京都/, '')
    const access = fields.get('交通') || ''
    const delivery = fields.get('引渡時期') || ''
    const offers = ad.find('.cassette_price .cassette_price-list_item')
    if (!nc || !building || !address.startsWith('東京都' + wards[ward]) || !offers.length) {
      skipped++
      continue
    }
    for (const offer of offers.toArray()) {
      const label = $(offer).find('.cassette_price-value').clone()
      const priceText = clean(label.find('.cassette_price-accent').remove().text())
      const phase = clean(label.text())
        .replace(/^[（(](.*)[）)]$/, '$1')
        .trim()
      const spec = clean($(offer).find('.cassette_price-description').text())
      const [layout, areaText] = spec.split(/\s*[／/]\s*/)
      if (!priceText || !layout || !areaText) {
        skipped++
        continue
      }
      // A development may have several phases at one URL. Price changes and
      // changes to their order must not start a new observation history.
      const suffix = phase ? '-' + createHash('sha256').update(compact(phase)).digest('hex').slice(0, 16) : ''
      const id = 'suumo-new-' + nc + suffix
      if (ids.has(id)) throw Error('SUUMO ambiguous new condo phase')
      ids.add(id)
      rows.push({
        id,
        building,
        address,
        url,
        phase,
        priceText,
        ...prices(priceText),
        layout,
        areaText,
        delivery,
        access,
      })
    }
  }
  if (!rows.length || skipped > rows.length) throw Error('SUUMO no reliable new condo listings')
  return { rows, skipped, total }
}
