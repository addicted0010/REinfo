import { buildingName } from '../src/building-name.ts'
import { mapSearch } from '../src/map-search.ts'
import { wardAddress } from '../src/wardGeo.ts'
import wings from '../data/reviewedWings.json' with { type: 'json' }

export type GooglePlace = { url: string; title: string; address: string; category?: string }
export type MapTarget = {
  name: string
  district: string
  names: string[] // Trusted alternative spellings of this building, never search suggestions.
  numbers: string[] // Original references, not part of a public search.
  ambiguous?: string
}

type Decision =
  | { ok: true; lat: number; lng: number; number: string; method: string }
  | { ok: false; reason: string }

const hosts = new Set(['www.google.com', 'google.com', 'maps.google.com', 'www.google.co.jp', 'google.co.jp', 'maps.google.co.jp'])

// @ is the camera. Even a /place/ link may carry several different markers.
export function parsePlaceURL(url: string): { lat: number; lng: number; label: string } | undefined {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !hosts.has(u.hostname) || u.port || u.username || u.password) return
    const path = /^\/maps\/place\/([^/]+)\/(?:@[^/]+\/)?data=([^/]+)\/?$/.exec(u.pathname)
    if (!path) return
    const label = decodeURIComponent(path[1].replaceAll('+', ' ')).trim()
    if (!label || /[\p{Cc}\p{Cf}]/u.test(label)) return
    const data = decodeURIComponent(path[2])
    let point: { lat: number; lng: number; label: string } | undefined
    for (const pair of data.matchAll(/!3d([^!]*)!4d([^!]*)(?=!|$)/g)) {
      if (!/^-?\d+\.\d+$/.test(pair[1]) || !/^-?\d+\.\d+$/.test(pair[2])) return
      const lat = Number(pair[1])
      const lng = Number(pair[2])
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return
      if (point && (point.lat !== lat || point.lng !== lng)) return
      point = { lat, lng, label }
    }
    return point
  } catch {
    return
  }
}

const phases: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' }
// Translate complete components. Never trim geographic qualifiers, wing letters or phases.
const terms: Record<string, string> = {
  南麻布: 'minamiazabu', 西麻布: 'nishiazabu', 東麻布: 'higashiazabu', 麻布十番: 'azabujuban', 麻布: 'azabu',
  南青山: 'minamiaoyama', 北青山: 'kitaaoyama', 赤坂: 'akasaka', 表参道: 'omotesando', 港南: 'konan',
  武蔵小山: 'musashikoyama', 高輪: 'takanawa', 品川: 'shinagawa', 五反田: 'gotanda', 目黒: 'meguro',
  六本木: 'roppongi', 白金: 'shirokane', 中延: 'nakanobu', 大崎: 'osaki', 芝浦: 'shibaura', 台場: 'daiba',
  タワーズ: 'towers', タワー: 'tower', レジデンス: 'residence', シティ: 'city', ウォーク: 'walk',
  ハウス: 'house', コート: 'court', ガーデン: 'garden', ヒルズ: 'hills', パーク: 'park', パレス: 'palace',
  マンション: 'mansion', メゾン: 'maison', グランド: 'grand', スカイ: 'sky', スクエア: 'square',
  イースト: 'east', ウェスト: 'west', サウス: 'south', ノース: 'north', ザ: 'the',
  クラス: 'class', ウッド: 'wood', ヴィレッジ: 'village', エア: 'air', スタジオ: 'studio', フラット: 'flat',
  プラチナム: 'platinum', グリーン: 'green', インペリアル: 'imperial', フォーラム: 'forum',
  ブリリア: 'brillia', リビオ: 'livio', アジールコート: 'asylcourt', メインステージ: 'mainstage',
  カーサ: 'casa', ミーア: 'mia', フレッグ: 'fleg', ヴェルジュ: 'vierge', アグレイシス: 'agraces',
  リーガランド: 'legaland', オモテサンドウ: 'omotesando', ラナイ: 'lanai', グレース: 'grace',
  コトー: 'coteau', セルバ: 'selva', シーフォルム: 'syforme', クロッシア: 'crossia',
  ベレッツァ: 'bellezza', ブラウ: 'blau', ヒンメル: 'himmel', カンゼ: 'kanze',
  キーヌ: 'kiinu', ブラン: 'blanc', オアーゼ: 'oase', ブルー: 'blue', マイスタイル: 'mystyle', ウェンブリー: 'wembley',
}
const termPattern = new RegExp(Object.keys(terms).sort((a, b) => b.length - a.length).join('|'), 'g')
const text = (s: string) => s.normalize('NFKC').replace(/[−‐‑‒–—]/g, '-').trim()

function equivalent(s: string) {
  const name = text(s).toLowerCase().replace(/(?<![a-z])([ivx]{1,4})(?![a-z])/g, (m) => phases[m] ?? m)
  return buildingName(name)
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCodePoint(c.codePointAt(0)! + 96))
    .replace(/[.'’\-]/g, '').replaceAll('髙', '高').replaceAll('﨑', '崎')
    .replaceAll('ウエスト', 'ウェスト').replaceAll('ウイング', 'ウィング')
    .replaceAll('フオーラム', 'フォーラム')
    .replace(/パート(\d+)$/, '$1')
    .replace(/([^a-z])([a-h])棟$/, '$1$2')
    .replace(/(\d+)号館$/, '$1号棟')
    .replace(termPattern, (m) => terms[m])
    .replaceAll('omotesandou', 'omotesando')
}

// A former name is useful to search, but does not prove the building still exists.
const oldName = /^(.+?)\s*\(旧(?:名|称|物件名|マンション名)?[: ]*([^()]+)\)$/
function spellings(raw: string) {
  const current = text(raw).replace(oldName, '$1')
  const forms = [current]
  // A bilingual label may include both complete names, e.g. ABC Court (エービーシーコート).
  // Never drop a parenthesis that might itself specify the tower or unit.
  const pair = /^(.+?)(?:\s*\(([^()]+)\)|\s*\/\s*(.+)|\s+([ァ-ヺー・]{2,}[\p{L}ー・]*))$/u.exec(current)
  if (pair) {
    const a = pair[1]
    const b = pair[2] ?? pair[3] ?? pair[4]
    const first = equivalent(a)
    if (first && first === equivalent(b)) forms.push(a, b)
  }
  return forms
}

function safeNames(t: MapTarget) {
  const safe = (building: string) => mapSearch({ building, address: t.district })?.name
  if (wardAddress(t.district, '')?.district !== t.district || !safe(t.name)) return []
  const names = [t.name, ...t.names].filter(safe).flatMap(spellings).filter(safe)
  // Conflicting aliases must not erase the only indication of a wing.
  const wing = (s: string) =>
    text(s).toLowerCase().match(/[^a-z]([a-z])(?:棟|館)?$/)?.[1] ??
    equivalent(s).match(/(?:\d+号棟|[東西南北左右]棟|[a-z]棟|east|west|north|south|\d+)$/)?.[0]
  if (!names.length) return []
  const expected = wing(names[0])
  return [...new Set(names.filter((s) => wing(s) === expected))]
}

export function queriesFor(t: MapTarget): string[] {
  const names = safeNames(t)
  if (!names.length) return []
  const old = text(t.name).match(oldName)?.[2]
  if (old && mapSearch({ building: old, address: t.district })) names.push(old)
  const variants = [...new Set(names)].slice(0, 3)
  return [...variants, ...variants.map((name) => name + ' 東京都' + t.district)]
}

export function placeParts(label: string) {
  const s = text(label)
  const m = /^((?:〒?\d{3}-?\d{4}\s*)?(?:東京都)?(?:港区|品川区)[^\d\s]+?\d+(?:丁目(?:\d+(?:-\d+)?)?|(?:-\d+){1,2})?)\s+(.+)$/.exec(s)
  return m ? { name: m[2], addr: m[1] } : { name: s, addr: '' }
}

const business = /駐車場|駐輪場|不動産|管理会社|管理事務所|仲介|株式会社|有限会社|モデルルーム|販売センター|営業所|店舗|店$|ホテル|クリニック|薬局|病院|銀行|parking|real estate|realtor|agency|hotel|shop|store|restaurant/i
const residential = /^(?:集合住宅|マンション|アパート(?:メント)?|分譲マンション|住宅(?:団地|地)?|共同住宅|コンドミニアム|団地|apartment (?:complex|building)|condominium complex|housing complex|residential building)$/i

export function candidateName(t: MapTarget, title: string): boolean {
  const name = placeParts(title).name
  if (business.test(name)) return false
  const keys = safeNames(t).map(equivalent).filter(Boolean)
  return spellings(name).some((s) => keys.includes(equivalent(s)))
}

// Strip optional repeated building names after the number, but keep addresses
// from the URL, heading and address button independent so conflicts are visible.
function address(raw: string) {
  const cleaned = text(raw).replace(/^[\s\p{Co}]*(?:住所:|日本、?)?\s*/u, '').replace(/\s+/g, '')
  const m = /^((?:〒?\d{3}-?\d{4})?(?:東京都)?(?:品川区|港区)[^\d]+?\d+(?:丁目(?:\d+(?:(?:番地?|[-の])\d+号?|番地?)?)?|(?:-\d+){1,2}|番地?\d+号?)?)(.*)$/.exec(cleaned)
  if (m && m[2] && /^[\d\-の番号]/.test(m[2])) return
  const area = wardAddress(m?.[1] ?? cleaned, '')
  if (area) return { ...area, suffix: m?.[2] ?? '' }
}

export function confirmPlace(t: MapTarget, p: GooglePlace): Decision {
  const review = (reason: string): Decision => ({ ok: false, reason })
  if (t.ambiguous) return review(t.ambiguous)
  const pin = parsePlaceURL(p.url)
  if (!pin) return review('地点链接缺少唯一标记坐标')
  const titles = [placeParts(p.title), placeParts(pin.label)]
  if (titles.some((x) => business.test(x.name)) || (p.category && !residential.test(text(p.category))))
    return review('地点类别不是可确认的住宅')
  if (!titles.every((x) => candidateName(t, x.name))) return review('楼名、别名或分栋未能同时匹配页面和链接')
  if (wings.some((w) => w.district === t.district && equivalent(w.name) === equivalent(t.name)))
    return review('该项目有多个分栋，需单独识别')
  const addresses = [...titles.map((x) => x.addr), p.address].filter(Boolean).map(address)
  if (!addresses.length || addresses.some((a) => !a || a.district !== t.district)) return review('町丁目不符或缺少可核地址')
  if (addresses.some((a) => a?.suffix && !candidateName(t, a.suffix))) return review('地址附带其他名称、分栋或楼层')
  const numbers = addresses.map((a) => a!.number).sort((a, b) => b.length - a.length)
  const number = numbers[0]
  if (numbers.some((n) => n && n !== number && !number.startsWith(n + '-'))) return review('地点页内部的门牌不一致')
  const exact = titles.every((x) => buildingName(x.name) === buildingName(t.name))
  if (!number && !(exact && p.category && residential.test(text(p.category)))) return review('仅町丁目，缺少同名住宅依据')
  const center = addresses[0]!.point
  const metres = Math.hypot((pin.lat - center.lat) * 111000, (pin.lng - center.lng) * 90500)
  if (metres > 1500 || metres < 0.1) return review('地点过远或仅为町丁目中心')
  const changed = number.includes('-') && t.numbers.some((n) => n.includes('-')) && !t.numbers.includes(number)
  const method = (exact ? '楼名' : '名称写法或别名') + '及町丁目一致' + (changed ? '，门牌采用 Google 地点值' : '')
  return { ok: true, lat: pin.lat, lng: pin.lng, number, method }
}
