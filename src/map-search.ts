import { buildingName, compact } from './building-name.ts'
import type { Listing } from './types.ts'
import { wardAddress } from './wardGeo.ts'

// A listing title may include a room number, asking price or sales pitch.
// Decline ambiguous titles instead of guessing where the building name ends.
function searchable(name: string) {
  const s = compact(name)
  if (s.length < 2 || s.length > 60 || !buildingName(name)) return false
  if (!/^[\p{L}\p{M}\d・.()'’&+\-]+$/u.test(s) || /\.\.|https?|www\.|\.(?:jp|com|net)$/.test(s)) return false
  if (/\d{3}|\d[.\-ーの]\d|\d{2}[a-z]?$|\(\d+\)$|\d+番(?:地|\d)|号(?!棟|館)|階|室|room\d/.test(s))
    return false
  if (/^\d+号(?:棟|館)$|\d+(?:f$|[sldkr]+\b|m2|万|億)|円/.test(s)) return false
  if (
    /^(?:東京都|品川区|港区)|丁目(?:住宅|貸?アパート|貸?マンション|\d+号棟)?$|戸建|貸家|一軒家|仮称|計画|^[一-龯]{1,4}邸$/.test(
      s,
    )
  )
    return false
  if (
    /価格|賃料|賃貸|売主|売買|仲介|販売|募集|新築|築年|入居|限定|内覧|リノベ|リフォーム|眺望|向き|徒歩|角住戸|新耐震|ペット可/.test(
      s,
    )
  )
    return false
  if (
    /内見|相談|飼育可|無料|即日|敷金|礼金|キャンペーン|オーナーチェンジ|見学|ご案内|可能です|洋風建築|借上|家具付|unfurnished|\d+br\b|-(?:sup(?:er)?)?studio$|\([^)]*$/.test(
      s,
    ) ||
    / メゾネット$/.test(name)
  )
    return false
  return !/非公開|未公開|匿名|不明|物件|建物名|マンション名|号棟未定/.test(s)
}

export function mapSearch({ address, building }: Pick<Listing, 'address' | 'building'>) {
  const name = building.normalize('NFKC').trim().replace(/ +/g, ' ')
  if (/[\p{C}]/u.test(name) || !searchable(name)) return
  // Use only a known district. Never forward the listing's address suffix.
  const district = wardAddress(address, name)?.district
  if (!district || compact(name) === district.replace(/^[^区]+区/, '')) return
  const query = name + ' 東京都' + district
  const encoded = encodeURIComponent(query)
  return {
    district,
    name,
    query,
    web: 'https://www.google.com/search?q=' + encodeURIComponent(query + ' 物件概要 所在地'),
    google: 'https://www.google.com/maps/search/?api=1&query=' + encoded,
    yahoo: 'https://map.yahoo.co.jp/search?q=' + encoded,
  }
}
