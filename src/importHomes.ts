import { load, HtmlLimitError } from './html.ts'
import type { Candidate, MediaKind, Observation } from './types.ts'

// Work only with text and attributes. Never mount saved HTML or resolve its URLs.
const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
const compact = (s: string) => clean(s).replaceAll(' ', '')
const invalid = (): never => {
  throw new Error('invalid_archive')
}
const unitUrl = /^https:\/\/www\.homes\.co\.jp\/archive\/b-\d+\/u-(\d+)\/$/
const heading = 'h1,h2,h3,h4,h5,h6'

function page(html: string) {
  if (typeof html !== 'string' || !html.trim()) invalid()
  let $
  try {
    $ = load(html)
  } catch (error) {
    if (error instanceof HtmlLimitError) return invalid()
    throw error
  }
  $('script,style,template,noscript,iframe,aside,footer,nav').remove()
  const canonical = $('link[rel~="canonical"]')
  const url = canonical.attr('href')?.trim() ?? ''
  const match = unitUrl.exec(url)
  if (canonical.length !== 1 || !match) return invalid()
  // The archive's site name may be in a separate h1 before the unit title.
  const headers = $('h1')
    .toArray()
    .map((node) => clean($(node).text()))
    .filter((s) => s && s !== '不動産アーカイブ')
  const title = clean(
    headers.find((s) => /\d+階$/.test(s)) || headers[0] || $('title').text().split('の建物情報')[0],
  ).replace(/^(?:【[^】]*】|〖[^〗]*〗|\[[^\]]*\])\s*/, '')
  if (!title) invalid()
  return { $, url, unit: match[1], title }
}

function month(year: string, value: string) {
  if (!/^(?:19|20)\d\d$/.test(year) || !(+value >= 1 && +value <= 12)) return invalid()
  return year + '-' + value.padStart(2, '0')
}

function parsePrice(text: string, kind: Candidate['kind']) {
  const value = kind === 'rent' ? text.replace(/\/月$/, '') : text
  // Support both 1億1,280万円 and 14.8万円. Parse fractional 万 directly as yen.
  if (value.split(/[億万.円]/).some((n) => n.includes(',') && !/^\d{1,3}(,\d{3})+$/.test(n))) return null
  const parts = /^(?:(\d+)億)?(?:(\d+)(?:\.(\d{1,4}))?万)?(\d*)円$/.exec(value.replaceAll(',', ''))
  if (!parts || (parts[3] && parts[4])) return null
  const [, oku = '0', man = '0', fraction = '', remainder] = parts
  const yen = Number(oku) * 1e8 + Number(man) * 1e4 + Number(fraction.padEnd(4, '0')) + Number(remainder)
  return Number.isSafeInteger(yen) && yen > 0 ? yen : null
}

function unitFields($: ReturnType<typeof load>) {
  const fields = new Map<string, string>()
  let section = 'room'
  $(heading + ',tr,dt').each((_, el) => {
    const item = $(el)
    if (item.is('h2')) {
      const name = compact(item.text())
      section = name === '部屋情報' ? 'room' : name.endsWith('建物情報') ? 'building' : ''
    }
    if (!section || !item.is('tr,dt')) return
    const cells = item.is('tr') ? item.children('th,td') : item.add(item.next('dd'))
    if (cells.length !== 2) return
    const label = compact(cells.first().text())
    if (section === 'building' && !/^(築年月|建物階数)/.test(label)) return
    const value = cells.last()
    const text = clean(value.find('li').first().text() || value.text())
    if (text && !fields.has(label)) fields.set(label, text)
  })
  return (...names: string[]) => names.map((name) => fields.get(name)).find(Boolean) ?? ''
}

function historyByKind($: ReturnType<typeof load>, building: string) {
  const groups = { sale: new Map<string, Observation>(), rent: new Map<string, Observation>() }
  let kind: Candidate['kind'] | undefined
  let otherRooms = false
  $(heading + ',table').each((_, el) => {
    const item = $(el)
    if (!item.is('table')) {
      const name = compact(item.text())
      if (item.is('h2')) otherRooms = /他の部屋|別の部屋|の部屋情報|周辺|おすすめ|類似/.test(name)
      const label = /^(?:(.+)の)?(売買|賃貸)掲載履歴$/.exec(name)
      kind =
        !otherRooms && label && (!label[1] || label[1] === compact(building))
          ? label[2] === '売買'
            ? 'sale'
            : 'rent'
          : undefined
      return
    }
    if (!kind || item.closest('a[href*="/u-"]').length) return
    const rows = item
      .find('tr')
      .toArray()
      .map((row) =>
        $(row)
          .children('th,td')
          .toArray()
          .map((cell) => compact($(cell).text())),
      )
    // Building-wide history has extra columns (floor, area, etc.). Never ingest it.
    const header = rows[0]
    if (
      header?.length !== 2 ||
      !/^(年\/月|掲載年月|掲載時期)$/.test(header[0]) ||
      header[1] !== (kind === 'sale' ? '価格' : '賃料')
    )
      return
    const entries = groups[kind]
    for (const cells of rows.slice(1)) {
      if (cells.length !== 2) continue
      const dates = /^(\d{4})年(\d{1,2})月(?:[〜~-](?:(\d{4})年)?(\d{1,2})月)?$/.exec(cells[0])
      const yen = parsePrice(cells[1], kind)
      if (!dates || !yen) continue
      const date = month(dates[1], dates[2])
      const end = dates[4] ? month(dates[3] || dates[1], dates[4]) : date
      const existing = entries.get(date)
      if (end < date || (existing && existing.yen !== yen)) invalid()
      if (!existing || (existing.end ?? date) < end)
        entries.set(date, end > date ? { date, end, yen } : { date, yen })
    }
  })
  return groups
}

export function parseHomes(html: string): Candidate[] {
  const { $, url, unit, title } = page(html)
  const get = unitFields($)
  const floorText = compact(get('所在階/階数', '所在階'))
  const level = /^(地下)?(\d+)階/.exec(floorText) ?? /(地下)?(\d+)階$/.exec(title)
  const total = /^(?:地上)?(\d+)階/.exec(floorText.split('/')[1] || compact(get('建物階数', '階数')))
  const name = title.replace(/\s*(?:地下)?\d+階$/, '').trim()
  const layoutText = compact(get('間取り', '間取'))
  const layout =
    (/^(-|不明|未定|なし)$/.test(layoutText) ? '' : layoutText) ||
    name.match(/(?:^|\s)(ワンルーム|\d+[SLDKR]+)$/i)?.[1] ||
    ''
  const building = (layout && name.endsWith(layout) ? name.slice(0, -layout.length) : name).trim()
  if (!building) return invalid()

  const station = /([^\/\s「」]+?)」?駅\s*徒歩\s*(\d+)分/.exec(get('交通', '最寄駅'))
  const area = /^(\d+(?:\.\d+)?)m2/.exec(compact(get('専有面積')))
  const built = /^(\d{4})年(\d{1,2})月/.exec(compact(get('築年月(築年数)', '築年月')))
  const direction = /^([東西南北]{1,3})(?:向き)?$/.exec(compact(get('主採光', '主採光面', '方角', '向き')))
  const groups = historyByKind($, building)
  const candidates: Candidate[] = []
  for (const kind of ['sale', 'rent'] as const) {
    const history = [...groups[kind].values()].sort((a, b) => a.date.localeCompare(b.date))
    if (history.length)
      candidates.push({
        id: 'homes-' + unit + '-' + kind,
        source: 'LIFULL HOME’S',
        url,
        kind,
        building,
        address: get('所在地', '住所'),
        layout,
        station: station?.[1] ?? '',
        walk: station ? +station[2] : null,
        floor: level ? (level[1] ? -1 : 1) * Number(level[2]) : null,
        floors: total ? +total[1] : null,
        area: area ? +area[1] : null,
        direction: direction?.[1] ?? null,
        built: built ? month(built[1], built[2]) : null,
        history,
      })
  }
  return candidates.length ? candidates : invalid()
}

function attachment(src: string) {
  let path: string
  try {
    path = decodeURIComponent(src.trim().split(/[?#]/)[0]).replace(/^\.\//, '')
  } catch {
    return null
  }
  const parts = path.split('/')
  if (
    parts.length < 2 ||
    /[:\\?#\x00-\x1f]/.test(path) ||
    parts.some((part) => !part || part === '..' || part === '.')
  )
    return null
  const name = parts.at(-1)!
  return /\.(?:png|jpe?g|webp)$/i.test(name) ? { path, name } : null
}

export function findImages(html: string): { kind: MediaKind; name: string }[] {
  const { $ } = page(html)
  const files = new Map<string, { path: string; kind: MediaKind }>()
  const ambiguous = new Set<string>()
  let inRoom = false
  $(heading + ',img[src]').each((_, el) => {
    const item = $(el)
    if (!item.is('img')) {
      const label = compact(item.text())
      inRoom = item.is('h1') || label === '部屋情報' || (inRoom && label.endsWith('写真一覧'))
      return
    }
    if (!inRoom || item.closest('a[href*="/u-"],a[href*="/chintai/"],a[href*="/mansion/"]').length) return
    const file = attachment(item.attr('src')!)
    if (!file) return
    const alt = compact(item.attr('alt') ?? '')
    const slide = item.closest('figure,li')
    // Saved galleries often use a counter such as "2 / 17" instead of an alt label.
    const caption =
      (!alt || /^\d+\/\d+$/.test(alt)) && slide.length
        ? compact(slide.text())
            .replace(/^\d+\/\d+枚?/, '')
            .split('|')[0]
        : alt
    if (
      /担当|店舗|会社|スタッフ|他の|別室|サムネイル|アイコン|ロゴ|周辺|参考写真|モデルルーム|thumb|agent|logo|icon/i.test(
        caption + file.name,
      )
    )
      return
    const kind = /間取|平面図/.test(caption)
      ? 'plan'
      : /外観|内装|室内|居間|リビング|居室|ダイニング|キッチン|玄関|寝室|洋室|和室|洗面|浴室|風呂|トイレ|バルコニー|収納|エントランス|眺望/.test(
            caption,
          )
        ? 'photo'
        : undefined
    if (!kind) return
    const seen = files.get(file.name)
    if (seen && (seen.path !== file.path || seen.kind !== kind)) ambiguous.add(file.name)
    files.set(file.name, { path: file.path, kind })
  })
  return [...files].filter(([name]) => !ambiguous.has(name)).map(([name, { kind }]) => ({ kind, name }))
}
