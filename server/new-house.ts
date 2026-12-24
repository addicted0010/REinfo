import { load } from 'cheerio/slim'

const wards = { shinagawa: '品川区', minato: '港区' }
type Ward = keyof typeof wards
const origin = 'https://suumo.jp'

export type NewHouse = {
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

export function newHouseUrl(ward: Ward, page = 1): string {
  return origin + '/ikkodate/tokyo/sc_' + ward + '/' + (page === 1 ? '' : '?page=' + page)
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const compact = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')

function yen(raw: string) {
  const parts = /^(?:(\d+)億)?(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,4}))?万)?円$/.exec(raw)
  if (!parts) return null
  const [, oku = '0', man = '0', fraction = ''] = parts
  const value = Number(oku) * 1e8 + Number(man.replaceAll(',', '')) * 1e4 + Number(fraction.padEnd(4, '0'))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function prices(text: string) {
  // Keep 円台 and 予定 qualifiers in priceText. Numeric values are quoted markers only.
  const raw = compact(text)
    .replace(/\(予定\)$/, '')
    .replaceAll('円台', '円')
  const parts = raw.split(/[~〜・]/)
  const low = yen(parts[0])
  const high = parts.length === 1 ? low : yen(parts[1])
  if (parts.length > 2 || !low || !high || high < low) return { low: null, high: null }
  return { low, high }
}

export function newHousePage(
  html: string,
  ward: Ward,
  page = 1,
): {
  rows: NewHouse[]
  skipped: number
  total: number
} {
  const $ = load(html)
  const title = compact($('title').text())
  if (!title.includes(wards[ward] + 'の新築一戸建て')) throw Error('SUUMO unexpected new house page')
  const current = compact($('.pagination-current').first().text())
  if ((page !== 1 || current) && Number(current) !== page)
    throw Error('SUUMO unexpected new house page number')
  const base = newHouseUrl(ward)
  const pages = $('.pagination-parts a[href]')
    .toArray()
    .map((node) => URL.parse($(node).attr('href')!, origin)?.href ?? '')
    .filter((href) => href.startsWith(base + '?page='))
    .map((href) => Number(href.slice(base.length + 6)))
  const total = Math.max(page, ...pages)
  const count = compact($('.pagination_set-hit').first().text())
    .replaceAll(',', '')
    .match(/^(\d+)件/)?.[1]
  const size = Number($('select[name="pc"] option[selected]').first().attr('value'))
  if (
    !Number.isSafeInteger(total) ||
    (page < total && !pages.includes(page + 1)) ||
    (Number(count) && size && Math.ceil(Number(count) / size) !== total)
  )
    throw Error('SUUMO unexpected new house pagination')

  const cards = $('#js-bukkenList').length ? $('#js-bukkenList .property_unit') : $('.property_unit')
  const rows: NewHouse[] = []
  let skipped = 0
  let malformed = 0
  if (!cards.length || count === '0') {
    $('script, style, noscript').remove()
    const empty =
      count === '0' ||
      /新築戸建て販売情報を0件掲載|(?:該当する|条件に合う)物件[はが](?:ありません|ございません|見つかりません)/.test(
        compact($.root().text()),
      )
    if (page !== 1 || total !== 1 || Number(count) || !empty)
      throw Error('SUUMO no reliable new house listings')
    return { rows, skipped, total }
  }

  const ids = new Set<string>()
  for (const node of cards.toArray()) {
    const ad = $(node)
    const titleLink = ad.find('.property_unit-title a').first()
    const link = URL.parse(titleLink.attr('href') ?? '', origin)
    const url = link ? link.origin + link.pathname : ''
    const fields = new Map(
      ad
        .find('dl')
        .toArray()
        .map((dl) => [compact($(dl).find('dt').text()), clean($(dl).find('dd').text())] as const),
    )
    const get = (key: string) => fields.get(key) ?? ''
    const priceText = get('販売価格') || get('価格')
    const name = get('物件名')
    // The detached-house search also advertises vacant lots and conditional land.
    // Entire pages of these are possible, especially in Minato.
    if (
      link?.pathname.startsWith('/tochi/') ||
      /建築条件付き?(?:売)?土地|建物価格(?:は|を)?含(?:みません|まない)|土地のみ|売地(?!域)/.test(
        compact([name, titleLink.text(), priceText, get('物件種別')].join(' ')),
      )
    ) {
      skipped++
      continue
    }
    const nc = url.startsWith(base) ? /^nc_(\d+)\/$/.exec(url.slice(base.length))?.[1] : undefined
    const address = get('所在地')
    const house = get('建物面積')
    const land = get('土地面積')
    if (
      !nc ||
      !address.startsWith('東京都' + wards[ward]) ||
      !priceText ||
      !/\d+(?:\.\d+)?m2/i.test(compact(house))
    ) {
      skipped++
      malformed++
      continue
    }
    const id = 'suumo-house-' + nc
    if (ids.has(id)) throw Error('SUUMO duplicate new house listing')
    ids.add(id)
    // When 物件名 is absent the clickable title is often changing advertising copy.
    const phase =
      get('販売期') ||
      get('分譲期') ||
      name.match(/第[0-9０-９一二三四五六七八九十]+期(?:第[0-9０-９]+次)?/)?.[0] ||
      ''
    const building = (phase && name.endsWith(phase) ? name.slice(0, -phase.length).trim() : name) || address
    const areaText = '建物 ' + house + (land && land !== '-' ? ' / 土地 ' + land : '')
    rows.push({
      id,
      building,
      address,
      url,
      phase,
      priceText,
      ...prices(priceText),
      layout: get('間取り'),
      areaText,
      delivery: get('引渡可能時期') || get('引渡時期') || get('入居時期'),
      access: get('沿線・駅'),
    })
  }
  if (malformed > rows.length) throw Error('SUUMO no reliable new house listings')
  return { rows, skipped, total }
}
