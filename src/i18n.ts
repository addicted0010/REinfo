import { createContext, useContext } from 'react'
import { propertyAge } from './property-filters.ts'
import type { Listing } from './types'
export const languages = {
  zh: { name: '简体中文', locale: 'zh-CN' },
  ja: { name: '日本語', locale: 'ja-JP' },
}
export type Language = keyof typeof languages
const codes = Object.keys(languages) as Language[]
export function savedLanguage(): Language {
  return codes.find((code) => code === localStorage.getItem('locale')) ?? 'zh'
}
export const Locale = createContext<Language>('zh')
export type Text = (zh: string, ja: string) => string
export function ageLabel(home: Listing, t: Text, withTitle = true, asOf?: string) {
  const age = propertyAge(home, asOf)
  if (age == null) return ''
  if (age === 0) return t('未满 1 年', withTitle ? '築1年未満' : '1年未満')
  const prefix = withTitle ? t('楼龄 ', '築') : ''
  return prefix + (home.built ? '' : t('约 ', '約')) + age + t(' 年', '年')
}
export function useI18n() {
  const lang = useContext(Locale)
  const t: Text = (zh, ja) => (({ zh, ja }) as Partial<Record<Language, string>>)[lang] ?? zh
  const nextLanguage = codes[(codes.indexOf(lang) + 1) % codes.length]
  return { lang, t, nextLanguage }
}
export function errors(err: unknown, t: Text) {
  const code = err instanceof Error ? err.message : ''
  const entries: Record<string, string> = {
    invalid_date: t(
      '日期或区间无效，不能记录未来价格。',
      '日付・期間を確認してください。未来の価格は登録できません。',
    ),
    invalid_price: t('请填写大于零的整数日元金额。', '金額を正の整数（円）で入力してください。'),
    invalid_url: t('请使用完整的网页链接。', '正しいウェブページのURLを入力してください。'),
    invalid_coordinates: t('经纬度需要配对填写。', '緯度と経度を両方入力してください。'),
    invalid_input: t(
      '请检查必填字段、面积、楼层和导入格式。',
      '必須項目、面積、階数、ファイルの形式を確認してください。',
    ),
    invalid_json: t('无法识别 JSON 文件。', 'JSON形式を確認してください。'),
    invalid_archive: t(
      '未识别到 HOME’S 房间档案或有效的挂牌历史。',
      'HOME’S の住戸ページまたは掲載履歴が見つかりません。',
    ),
    invalid_batch: t(
      '请单独选择一个 JSON，或一次选择多个 HTML。导入图片时只选一份 HTML。',
      'JSON は1ファイルのみ、HTML は複数選択できます。画像を保存する場合は HTML を1件だけ選択してください。',
    ),
    invalid_image: t(
      '图片无效，请选择 JPEG、PNG 或 WebP。',
      'JPEG・PNG・WebP の有効な画像を選択してください。',
    ),
    too_large: t('文件太大，单张照片上限 10 MB。', 'ファイルが大きすぎます。画像は1枚10MBまでです。'),
    history_conflict: t(
      '同一日期已有不同报价，原记录已保留。',
      '同じ日付に異なる金額があります。元の記録を保持しました。',
    ),
    listing_conflict: t(
      '房源与已有档案冲突，请核对来源与房间信息。',
      '登録済みの物件と一致しません。URLと住戸情報を確認してください。',
    ),
    storage_unavailable: t(
      '数据库暂不可用，请检查外接硬盘。',
      'データベースを利用できません。外付けドライブを確認してください。',
    ),
    forbidden: t(
      '请求被拒绝，请通过 RE Info 的原地址重新打开。',
      'アクセスが拒否されました。RE Info の元のアドレスで開き直してください。',
    ),
    not_found: t('未找到这条记录。', '対象が見つかりません。'),
  }
  return (
    entries[code] ||
    t(
      '操作失败，请检查 Mac mini 上的服务和数据格式。',
      '処理に失敗しました。Mac mini のサーバーとデータ形式を確認してください。',
    )
  )
}
export function direction(dir: string | null, lang: Language) {
  if (!dir) return '—'
  if (lang !== 'zh') return dir
  const compass: Record<string, string> = { 南東: '东南', 南西: '西南', 北西: '西北', 北東: '东北', 東: '东' }
  return dir.replace(/南東|南西|北西|北東|東/g, (value) => compass[value])
}
