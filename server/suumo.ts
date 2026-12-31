import { load } from '../src/html.ts'
import type { Candidate, MediaKind } from '../src/types.ts'
import type { TowerWard } from './sale-source.ts'
import { rentalFeeYen } from './rental-source.ts'
import { walkingAccess, type WalkingRoute } from './model.ts'

const wards = { minato: '港区', shinagawa: '品川区' }
const origin = 'https://suumo.jp'
type Kind = 'rent' | 'sale'
export type ImageSource = { kind: MediaKind; url: string }
export type Capture = Candidate & { images?: ImageSource[] }
export const suumoUrl = (area: TowerWard, kind: Kind, page = 1) =>
  origin +
  (kind === 'rent' ? '/chintai' : '/ms/chuko') +
  '/tokyo/sc_' +
  area +
  '/' +
  (page === 1 ? '' : '?page=' + page)
const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
const compact = (s: string) => clean(s).replaceAll(' ', '')
const areaOf = (text: string) => Number(/^(\d+(?:\.\d+)?)m2/.exec(compact(text))?.[1]) || null

function stationAccess(routes: string[]) {
  const walks: WalkingRoute[] = []
  for (const text of routes) {
    for (const route of text.normalize('NFKC').split(/(?<=分)[\s、,;]+(?=[^/「」\s]+[\/「])/)) {
      const line = compact(route)
      if (/バス|停歩|停留所|乗車|自転車|bus/i.test(line)) continue
      // A slash without 駅 can denote a bus stop (e.g. 都営 品97/墓地下).
      const match =
        /^([^/「」]*)\/([^/「」]+)駅(?:徒歩|歩)(\d+)分$/.exec(line) ||
        /^([^/「」]*)「([^「」]+?)駅?」(?:徒歩|歩)(\d+)分$/.exec(line)
      if (!match) continue
      const walk = Number(match[3])
      if (walk <= 1440) walks.push({ line: match[1], station: match[2], walk })
    }
  }
  return walkingAccess(walks)
}

function rentalAge(text: string) {
  // The same column also contains floor count. 築99年以上 is only a lower bound.
  const age = /^(新築|築(\d{1,3})年)(?:(?:地下\d+)?(?:地上)?\d+階建|平屋)?$/.exec(compact(text))
  if (!age) return null
  const years = Number(age[2] ?? 0)
  return years <= 300 ? years : null
}

function amount(s: string) {
  const parts = /^(?:(\d+)億)?(?:(\d+)(?:\.(\d{1,4}))?万)?円$/.exec(compact(s).replaceAll(',', ''))
  if (!parts) return 0
  return Number(parts[1] || 0) * 1e8 + Number(parts[2] || 0) * 1e4 + Number((parts[3] || '').padEnd(4, '0'))
}
export function validImage(raw: string) {
  try {
    const u = new URL(raw)
    if (u.origin !== 'https://img01.suumo.com' || u.username || u.password || u.hash) return false
    if (u.pathname === '/jj/resizeImage')
      return (
        /^gazo\/bukken\/[a-zA-Z\d/_-]+\.jpg$/.test(u.searchParams.get('src') || '') &&
        [...u.searchParams.keys()].every((k) => ['src', 'w', 'h'].includes(k))
      )
    return !u.search && /^\/front\/gazo\/fr\/bukken\/\d+\/\d+\/[a-zA-Z\d_-]+\.jpg$/.test(u.pathname)
  } catch {
    return false
  }
}

export function suumoPage(html: string, area: TowerWard, kind: Kind, today: string, page = 1) {
  const $ = load(html)
  if (
    !$('title').text().includes(wards[area]) ||
    !$('title')
      .text()
      .includes(kind === 'rent' ? '賃貸' : '中古マンション')
  )
    throw Error('SUUMO unexpected page')
  const current = compact($('.pagination-current').first().text())
  if ((page > 1 || current) && Number(current) !== page) throw Error('SUUMO unexpected page number')
  const links = $('.pagination-parts a[href]')
    .toArray()
    .map((a) => new URL($(a).attr('href')!, origin))
  const total = Math.max(
    page,
    ...links.map((u) =>
      u.pathname === new URL(suumoUrl(area, kind)).pathname ? Number(u.searchParams.get('page')) || 1 : 0,
    ),
  )
  const next = links.find((u) => u.href === suumoUrl(area, kind, page + 1))
  if (page < total && !next) throw Error('SUUMO pagination changed')
  const rows: Capture[] = []
  let skipped = 0
  const add = (
    input: Omit<Capture, 'history' | 'kind' | 'source' | 'walk' | 'station' | 'direction'>,
    yen: number,
    access: ReturnType<typeof stationAccess>,
  ) => {
    if (
      !input.address.startsWith('東京都' + wards[area]) ||
      !input.building ||
      !Number.isSafeInteger(yen) ||
      yen <= 0 ||
      !input.area
    ) {
      skipped++
      return
    }
    rows.push({
      ...input,
      kind,
      source: 'SUUMO',
      direction: null,
      ...access,
      history: [{ date: today, yen }],
    })
  }
  if (kind === 'rent') {
    for (const box of $('.cassetteitem').toArray()) {
      const ad = $(box)
      const address = clean(ad.find('.cassetteitem_detail-col1').text())
      const building = clean(ad.find('.cassetteitem_content-title').text())
      const access = stationAccess(
        ad
          .find('.cassetteitem_detail-text')
          .toArray()
          .map((node) => $(node).text()),
      )
      const structure = ad.find('.cassetteitem_detail-col3').text()
      const ageYears = rentalAge(structure)
      const floors = Number(/(\d+)階建/.exec(compact(structure))?.[1]) || null
      for (const node of ad.find('tr.js-cassette_link').toArray()) {
        const tr = $(node)
        // Later pages append ?bc=<advertiser> even when the same grouped jnc is
        // displayed without that query on page 1. Keep the durable grouping URL.
        const link = (tr.find('a.js-cassette_link_href').attr('href') || '').split(/[?#]/)[0]
        const id = /^\/chintai\/((?:jnc|bc)_\d+)\/$/.exec(link)?.[1]
        if (!id) {
          skipped++
          continue
        }
        const floorText = compact(tr.children('td').eq(2).text())
        const floor = Number(/^(\d+)階$/.exec(floorText)?.[1]) || null
        const gallery = tr.find('[data-imgs]')
        const plan = gallery.find('img[rel]').first().attr('rel') || ''
        const images: ImageSource[] = []
        if (validImage(plan) && plan.endsWith('_co.jpg')) images.push({ kind: 'plan', url: plan })
        const urls = new Set((gallery.attr('data-imgs') || '').split(','))
        for (const url of urls) {
          if (
            validImage(url) &&
            !url.endsWith('_co.jpg') &&
            images.filter((i) => i.kind === 'photo').length < 5
          )
            images.push({ kind: 'photo', url })
        }
        add(
          {
            id: 'suumo-' + id.replace('_', '-'),
            building,
            address,
            url: origin + link,
            floor,
            floors: floor && floors && floor > floors ? null : floors,
            layout: clean(tr.find('.cassetteitem_madori').text()),
            area: areaOf(tr.find('.cassetteitem_menseki').text()),
            managementYen: rentalFeeYen(tr.find('.cassetteitem_price--administration').text()),
            depositYen: rentalFeeYen(tr.find('.cassetteitem_price--deposit').text()),
            keyMoneyYen: rentalFeeYen(tr.find('.cassetteitem_price--gratuity').text()),
            built: null,
            ageYears,
            ageAsOf: ageYears == null ? null : today,
            images,
          },
          amount(tr.find('.cassetteitem_price--rent').text()),
          access,
        )
      }
    }
  } else {
    for (const box of $('.property_unit').toArray()) {
      const ad = $(box)
      const link = (ad.find('.property_unit-title a').attr('href') || '').split(/[?#]/)[0]
      const id = /^\/ms\/chuko\/tokyo\/sc_(?:minato|shinagawa)\/nc_(\d+)\/$/.exec(link)?.[1]
      if (!id) {
        skipped++
        continue
      }
      const fields = new Map<string, string>()
      const routes: string[] = []
      for (const el of ad.find('dl').toArray()) {
        const key = compact($(el).find('dt').text())
        const values = $(el).find('dd')
        if (key === '沿線・駅') {
          values.find('br').replaceWith('\n')
          for (const value of values.toArray()) routes.push($(value).text())
        } else if (
          key === 'バルコニー' &&
          (fields.has(key) || values.length !== 1 || values.find('br').length)
        ) {
          // Multiple values are ambiguous. Never concatenate them into a single area.
          fields.set(key, '')
        } else fields.set(key, clean(values.text()))
      }
      const get = (key: string) => fields.get(key) || ''
      const date = /^(\d{4})年(\d{1,2})月/.exec(get('築年月'))
      const built = date ? date[1] + '-' + date[2].padStart(2, '0') : null
      const balconyArea = Number(/^(\d+(?:\.\d+)?)\s*m2$/.exec(get('バルコニー'))?.[1])
      const images: ImageSource[] = ad
        .find('.property_unit-object img[rel]')
        .toArray()
        .map((el) => $(el).attr('rel')!)
        .filter(validImage)
        .slice(0, 5)
        .map((url) => ({ kind: 'photo', url }))
      add(
        {
          id: 'suumo-nc-' + id,
          building: get('物件名') || clean(ad.find('.property_unit-title a').text()),
          address: get('所在地'),
          url: origin + link,
          floor: null,
          floors: null,
          layout: get('間取り'),
          area: areaOf(get('専有面積')),
          ...(balconyArea >= 0.01 && balconyArea <= 1000000 && { balconyArea }),
          built,
          images,
        },
        amount(get('販売価格')),
        stationAccess(routes),
      )
    }
  }
  if (!rows.length || skipped > rows.length) throw Error('SUUMO no reliable listings')
  return { rows, skipped, total }
}
