import data from '../data/wardGeo.json' with { type: 'json' }

// RE Info, 2026-12-24. Shinagawa: mean of 国土地理院「住居表示住所」
// 13109/j13109k_20260326.csv points by town/chome. Minato: extracted from
// Geolonia Japanese Addresses (https://geolonia.github.io/japanese-addresses/,
// CC BY 4.0 https://creativecommons.org/licenses/by/4.0/), using MLIT town points.
// Tower names, town/chome and floors: TOWERS.SELECT ward directories.
// Per-ward sources are recorded in the JSON. No per-household data is bundled.
type Ward = keyof typeof data
type District = { lat: number; lng: number; precision: 'block'; source: string }
type Area = { district: string; point: District }
const districts = new Map<string, Area>()
const towers = new Map<string, { address: string; floors: number }>()
const clean = (v: string) => v.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const digits = '〇一二三四五六七八九'
const chome = (s: string) => s.replace(/[一二三四五六七八九](?=丁目)/g, (c) => String(digits.indexOf(c)))

for (const [ward, info] of Object.entries(data)) {
  for (const [town, [lat, lng]] of Object.entries(info.centers)) {
    districts.set(ward + chome(town), {
      district: ward + town,
      point: { lat, lng, precision: 'block', source: info.source },
    })
  }
  for (const [name, [town, floors]] of Object.entries(info.towers)) {
    if (typeof town === 'string' && typeof floors === 'number')
      towers.set(ward + clean(name), { address: '東京都' + ward + town, floors })
  }
}

export function towerDetails(ward: Ward, building: string) {
  return towers.get(ward + clean(building))
}

// The first number usually identifies a 丁目, not a street block. Keep the
// remaining 番 and 号 separate, including for towns without numbered 丁目.
export function wardAddress(address: string, building: string): (Area & { number: string }) | undefined {
  const parts = /^(?:〒?\d{3}-?\d{4})?(?:東京都)?(品川区|港区)(.*)$/.exec(clean(address))
  if (!parts) return
  const ward = parts[1] as Ward
  const place = chome(parts[2]).replace(/[−‐‑‒–—ー]/g, '-')
  if (!place) {
    const tower = towerDetails(ward, building)
    const area = tower && districts.get(chome(tower.address.slice('東京都'.length)))
    return area && { ...area, number: '' }
  }
  const [, town, chomeNo = '', rest] = /^([^0-9]+)(\d+)?(.*)$/.exec(place) ?? []
  if (!town) return
  const direct = districts.get(ward + town)
  if (!direct && (!chomeNo || !/^(?:$|丁目|番|-)/.test(rest))) return
  const area = direct ?? districts.get(ward + town + chomeNo + '丁目')
  if (!area) return
  const suffix = direct ? chomeNo + rest : rest.replace(/^(?:丁目|-)/, '')
  const match = /^([1-9]\d*)(?:(?:番地?|[-の])([1-9]\d*)号?|番地?)?$/.exec(suffix)
  return { ...area, number: match ? (match[2] ? match[1] + '-' + match[2] : match[1]) : '' }
}

export function wardPoint(address: string, building: string): District | undefined {
  return wardAddress(address, building)?.point
}
