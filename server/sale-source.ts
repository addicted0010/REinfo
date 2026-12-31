import { load } from '../src/html.ts'
import { existsSync, readFileSync } from 'node:fs'
import type { Candidate } from '../src/types.ts'
import { towerDetails } from '../src/wardGeo.ts'
import { rentalFeeYen } from './rental-source.ts'

const wards = { shinagawa: '品川区', minato: '港区' } as const
export type TowerWard = keyof typeof wards
type Kind = Candidate['kind']
type Get = (url: string) => Promise<string>
const origin = 'https://towers.select'
type TowerSeed = Pick<Candidate, 'id' | 'url' | 'kind'> &
  Partial<Pick<Candidate, 'building' | 'address' | 'station' | 'walk' | 'floors' | 'built'>>
const catalog = new URL('../data/towers.json', import.meta.url)
const localSeeds: TowerSeed[] = existsSync(catalog) ? JSON.parse(readFileSync(catalog, 'utf8')) : []

export function towerUrl(ward: TowerWard, kind: Kind) {
  return origin + '/tokyo/' + ward + '-ku/' + kind + '/'
}

// The publisher's data date and the day we actually observed a price may differ.
export function towerAsOf(html: string): string | null {
  const date = /情報基準日は\s*(\d{4}-\d\d-\d\d)/.exec(html)?.[1]
  if (!date || !Number.isFinite(Date.parse(date))) return null
  return new Date(date).toISOString().slice(0, 10) === date ? date : null
}

function invalid(message: string): never {
  throw new Error('TOWERS.SELECT: ' + message)
}

function price(label: string, kind: Kind) {
  // Parse directly to integer JPY. Never take the neighbouring 坪単価 or management fee.
  const quote = label.split('同じ広さの')[0]
  const raw = kind === 'rent' ? quote.match(/^(.+)\/月$/)?.[1] : quote
  if (!raw || (raw.includes(',') && !/^(?:\d+億)?\d{1,3}(?:,\d{3})+(?:\.\d+)?万円$/.test(raw)))
    return invalid('unexpected price format')
  const parts = /^(?:(\d+)億)?(?:(\d+)(?:\.(\d{1,4}))?万)?円$/.exec(raw.replaceAll(',', ''))
  if (!parts) return invalid('missing price')
  const [, oku = '0', man = '0', fraction = ''] = parts
  const yen = Number(oku) * 100_000_000 + Number(man) * 10_000 + Number(fraction.padEnd(4, '0'))
  if (!Number.isSafeInteger(yen) || yen <= 0) return invalid('invalid price')
  return yen
}

const compact = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')

function parse(html: string, today: string, ward: TowerWard, kind: Kind, seeds: TowerSeed[]): Candidate[] {
  const $ = load(html)
  const canonical = $('link[rel="canonical"]').attr('href')
  const asOf = towerAsOf(html)
  if (canonical !== towerUrl(ward, kind) || !asOf || asOf > today) return invalid('unexpected source or date')
  const title = kind === 'sale' ? '売買住戸' : '賃貸住戸'
  const heading = $('h2')
    .toArray()
    .map((h) => compact($(h).text()))
    .find((s) => s.startsWith(title))
  const count = Number(heading?.replaceAll(',', '').match(/\((\d+)件\)$/)?.[1])
  if (!count) return invalid('missing listing count')
  const priceColumn = kind === 'sale' ? '価格' : '賃料'
  const table = $('table').filter((_, el) => {
    const header = $(el)
      .find('tr')
      .first()
      .children('th')
      .toArray()
      .map((c) => compact($(c).text()))
    return (
      header[0] === '建物名' &&
      header[1] === priceColumn &&
      header.slice(3, 7).join() === '専有面積,間取り,所在階,方位'
    )
  })
  if (table.length !== 1) return invalid('unexpected listing table')
  const columns = table
    .find('tr')
    .first()
    .children('th')
    .toArray()
    .slice(1)
    .map((th) => compact($(th).text()))
  const results = new Map<string, Candidate>()
  for (const tr of table.find('tr').toArray()) {
    const cells = $(tr).children('td')
    if (!cells.length) continue
    const anchor = $(tr).children('th').find('a[href]')
    const href = anchor.attr('href') ?? ''
    const unit = /^\/tokyo\/(shinagawa|minato)-ku\/[a-z0-9-]+\/rooms\/([a-z0-9]+)\/$/.exec(href)
    const building = anchor.text().trim().replace(/\s+/g, ' ')
    if (anchor.length !== 1 || !unit || unit[1] !== ward || !building) return invalid('unexpected unit link')
    const url = origin + href
    // Match seeded histories by their exact source URL, never just by floor and area.
    const seed = seeds.find((s) => s.url === url && s.kind === kind)
    const tower = towerDetails(wards[ward], building)
    const id = seed?.id ?? 'towers-' + ward + '-' + kind + '-' + unit[2]
    if (results.has(id)) return invalid('duplicate unit')
    const cell = (i: number) => compact(cells.eq(i).text())
    const fee = (header: RegExp) => {
      const index = columns.findIndex((name) => header.test(name))
      if (index < 0 || cells.length !== columns.length) return null
      return rentalFeeYen(cells.eq(index).text())
    }
    const area = Number(cell(2).match(/^(\d+(?:\.\d+)?)m2$/)?.[1])
    const floor = Number(cell(4).match(/^(\d+)階$/)?.[1])
    if (!area || !floor) return invalid('invalid area or floor')
    const layout = cell(3)
      .replace(/・角部屋$/, '')
      .replace(/^[—－-]$/, '')
    const direction = /^[東西南北]{1,3}$/.test(cell(5)) ? cell(5) : null
    results.set(id, {
      id,
      kind,
      source: 'TOWERS.SELECT',
      url,
      building: seed?.building ?? building,
      address: seed?.address ?? tower?.address ?? '東京都' + wards[ward],
      station: seed?.station ?? '',
      walk: seed?.walk ?? null,
      floors: seed?.floors ?? (tower && tower.floors >= floor ? tower.floors : null),
      built: seed?.built ?? null,
      area,
      floor,
      layout,
      direction,
      ...(kind === 'rent' && {
        managementYen: fee(/^管理費(?:\(月額\))?$/),
        depositYen: fee(/^敷金$/),
        keyMoneyYen: fee(/^礼金$/),
      }),
      history: [{ date: today, yen: price(cell(0), kind) }],
    })
  }
  // A truncated page must not be treated as a successful scan with missing homes.
  if (results.size !== count) return invalid('listing count mismatch')
  return Array.from(results.values())
}

async function collect(
  get: Get,
  today: string,
  kind: Kind,
  ward: TowerWard | undefined,
  seeds: TowerSeed[],
): Promise<Candidate[]> {
  const rows: Candidate[] = []
  const selected: TowerWard[] = ward ? [ward] : ['shinagawa', 'minato']
  for (const area of selected) {
    rows.push(...parse(await get(towerUrl(area, kind)), today, area, kind, seeds))
  }
  return rows
}

export async function collectSale(get: Get, today: string, ward?: TowerWard, seeds = localSeeds) {
  return collect(get, today, 'sale', ward, seeds)
}

export async function collectTowerRent(get: Get, today: string, ward?: TowerWard, seeds = localSeeds) {
  return collect(get, today, 'rent', ward, seeds)
}
