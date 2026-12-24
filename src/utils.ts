import geo from '../data/geo.json'
import { wardPoint } from './wardGeo'
import type { Listing, Observation } from './types'
export type Point = {
  lat: number
  lng: number
  precision: 'building' | 'block' | 'station' | 'manual'
  source: string
}
const normalize = (v: string) => v.normalize('NFKC').replaceAll(/\s/g, '').toLowerCase()
const places = new Map(Object.entries(geo).map(([name, p]) => [normalize(name), p as Point]))
export function point(l: Listing): Point | undefined {
  if (l.lat != null && l.lng != null) return { lat: l.lat, lng: l.lng, precision: 'manual', source: '' }
  const p = places.get(normalize(l.building))
  return (!l.address || l.address.includes('品川区') ? p : undefined) ?? wardPoint(l.address, l.building)
}
export const same = (v: string, q: string) => normalize(v).includes(normalize(q))
export const now = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
export const money = (y: number) => fmt(y / 10000, 4)
export const fmt = (v: number, d = 2) => v.toLocaleString('en-US', { maximumFractionDigits: d })
export const delta = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '%'
export const last = <T>(a: T[]) => a[a.length - 1]
export const day = (o: Observation) => o.date + (o.end ? ' – ' + o.end : '')
export const change = (l: Listing) => 100 * (last(l.history).yen / l.history[0].yen - 1)
export const mainId = 'park-osaki-5'
export const images = {
  park: {
    url: '/buildings/park.jpg',
    author: 'Tamall',
    licence: '4.0',
    source: 'https://commons.wikimedia.org/wiki/File:パークシティ大崎ザ_タワー.jpg',
  },
  west: {
    url: '/buildings/west.jpg',
    author: 'Kentin',
    licence: '3.0',
    source: 'https://commons.wikimedia.org/wiki/File:Osaki_west_city_towers_2014-2.jpg',
  },
}
export function exterior(l: Listing) {
  const name = normalize(l.building)
  if (!l.address.includes('品川区')) return
  if (name === 'パークシティ大崎ザタワー') return images.park
  if (name.startsWith('大崎ウエストシティタワーズ')) return images.west
}
export async function api<T = Listing>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const file = body instanceof File
  const res = await fetch('/api/' + path, {
    method,
    headers: body ? { 'Content-Type': file ? body.type : 'application/json' } : {},
    body: file ? body : JSON.stringify(body),
  })
  const data = await res.json().catch(() => {
    throw Error('internal_error')
  })
  if (!res.ok) throw Object.assign(Error(data.error || 'internal_error'), { row: data.row })
  return data
}
