export const compact = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\s\u200b]/g, '')
    .replace(/[‐‑‒–—−]/g, '-')
    .toLowerCase()
export const unknown =
  /^(?:不明|未定|未公開|非公開|なし|未入力|未掲載|未登録|指定なし|名称未定|物件名|建物名|号室|unknown|null|n\/?a|[-?*○●×□]+)$/

// Only translate aliases for specific complexes. A block suffix is part of the name.
export function buildingName(raw: string) {
  const s = compact(raw).replace(/・/g, '')
  if (
    !s ||
    unknown.test(s) ||
    !/\p{L}/u.test(s) ||
    /駅$|駅.*(?:歩|築|階|賃貸|マンション|アパート|物件)|\d+階建|築\d+年|徒歩\d+分|物件名非公開|建物名非公開|名称未定/.test(
      s,
    ) ||
    /^(?:(?:東京都)?[^区]+区)?(?:新築|中古|分譲|賃貸|高級|売買|新着|タワー)*(?:物件|マンション|アパート|戸建て?|一戸建て?|住宅|貸家|ビル|レジデンス|タワー)$/.test(
      s,
    ) ||
    /^(?:東京都)?(?:品川区|港区)(?:[^\d]+\d+(?:丁目)?(?:の)?(?:賃貸|中古|新築)?(?:マンション|アパート|戸建て?|物件)?)?$/.test(
      s,
    )
  )
    return ''
  return s
    .replace(/^パ-クシティ大崎ザタワ-$/, 'パークシティ大崎ザタワー')
    .replace(/^大崎ウェストシティタワーズ/, '大崎ウエストシティタワーズ')
    .replace(
      /^大崎ウエストシティタワーズ(?:w|west|ウエスト|ウェスト|西)(?:棟)?$/,
      '大崎ウエストシティタワーズw棟',
    )
    .replace(/^大崎ウエストシティタワーズ(?:e|east|イースト|東)(?:棟)?$/, '大崎ウエストシティタワーズe棟')
    .replace(/^ブリリアタワーズ目黒/, 'brilliatowers目黒')
    .replace(/^brilliatower浜離宮(?:ブリリアタワー浜離宮)?$/, 'ブリリアタワー浜離宮')
    .replace(/^麻布台ヒルズレジデンス([ab])棟?$/, '麻布台ヒルズレジデンス$1棟')
    .replace(/^(パークシティ大崎|パークコート浜離宮|プライムパークス品川シーサイド)thetower$/, '$1ザタワー')
}
