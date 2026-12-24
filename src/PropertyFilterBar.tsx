import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, RotateCcw, SlidersHorizontal, TrainFront, X } from 'lucide-react'
import StationPicker, { stationSummary } from './StationPicker'
import { useI18n, type Text } from './i18n'
import {
  activeFilterCount,
  emptyFilters,
  layoutChoices,
  parsePropertyFilters,
  propertyParams,
  type PropertyFilters,
} from './property-filters'
import './property-filters.css'

type Props = {
  value: PropertyFilters
  onChange: (next: PropertyFilters) => void
  hideAge?: boolean
  availableStations?: string[]
  note?: string
  resultCount?: (next: PropertyFilters) => number
}
function layoutName(key: string, t: Text) {
  if (key === 'other') return t('其他', 'その他')
  if (key === '5LDK+') return '5LDK+'
  return key
}
function summary(value: PropertyFilters, t: Text) {
  const { minArea, maxArea, layouts, maxWalk, maxAge } = value
  const area =
    minArea && maxArea ? minArea + '–' + maxArea : minArea ? '≥' + minArea : maxArea ? '≤' + maxArea : ''
  return [
    stationSummary(value.stations, t),
    area && area + ' ㎡',
    layouts.map((key) => layoutName(key, t)).join(' / '),
    maxWalk && t('步行≤', '徒歩≤') + maxWalk + t('分钟', '分'),
    maxAge && t('楼龄≤', '築≤') + maxAge + '年',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function PropertyFilterBar(props: Props) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const n = activeFilterCount(props.value)
  const chosen = summary(props.value, t)
  return (
    <div className={'pf-bar' + (n ? ' pf-active' : '')}>
      <button
        className="pf-open"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal size={16} />
        <strong>
          {t('筛选', '絞り込み')}
          {n ? ' (' + n + ')' : ''}
        </strong>
        <span title={chosen}>
          {chosen ||
            (props.hideAge
              ? t('车站 · 面积 · 户型 · 步行', '駅 · 面積 · 間取り · 徒歩')
              : t('车站 · 面积 · 户型 · 步行 · 楼龄', '駅 · 面積 · 間取り · 徒歩 · 築年数'))}
        </span>
        <ChevronDown size={15} />
      </button>
      {n > 0 && (
        <button
          type="button"
          className="pf-clear"
          aria-label={t('清除房源条件', '物件条件をクリア')}
          title={t('清除房源条件', '物件条件をクリア')}
          onClick={() => props.onChange(emptyFilters)}
        >
          <X size={16} />
        </button>
      )}
      {open && createPortal(<FilterEditor {...props} close={() => setOpen(false)} />, document.body)}
    </div>
  )
}

function FilterEditor({
  value,
  onChange,
  hideAge,
  note,
  close,
  resultCount,
  availableStations,
}: Props & { close: () => void }) {
  const { t } = useI18n()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, update] = useState(value)
  const [picking, pick] = useState(false)
  const stationButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (!picking) stationButton.current?.focus({ preventScroll: true })
  }, [picking])
  const set = (part: Partial<PropertyFilters>) => update((prev) => ({ ...prev, ...part }))
  const choice = (text: string, active: boolean, toggle: () => void) => (
    <button key={text} type="button" aria-pressed={active} onClick={toggle}>
      {text}
    </button>
  )
  const any = t('不限', '指定なし')
  const toggleLayout = (k: string) =>
    set({ layouts: draft.layouts.includes(k) ? draft.layouts.filter((l) => l !== k) : [...draft.layouts, k] })
  let next: PropertyFilters | undefined,
    message = ''
  try {
    next = parsePropertyFilters(new URLSearchParams(propertyParams(draft)))
  } catch (e) {
    message =
      e instanceof Error && e.message === 'invalid_range'
        ? t('最小面积不能大于最大面积。', '面積の下限は上限以下にしてください。')
        : t(
            '请检查数值。步行和楼龄请填非负整数。',
            '数値を確認してください。徒歩・築年数は0以上の整数で入力してください。',
          )
  }
  const count = !picking && next ? resultCount?.(next) : undefined
  const field = (name: 'minArea' | 'maxArea' | 'maxWalk' | 'maxAge', label: string, unit: string) => (
    <label className="pf-input">
      <input
        inputMode={name.endsWith('Area') ? 'decimal' : 'numeric'}
        value={draft[name]}
        aria-label={label}
        placeholder={name.endsWith('Area') ? label : t('自定义', '入力')}
        maxLength={10}
        onChange={(e) => set({ [name]: e.target.value.normalize('NFKC') })}
      />
      <span>{unit}</span>
    </label>
  )
  const limit = (key: 'maxWalk' | 'maxAge', title: string, options: number[], unit: string) => (
    <fieldset>
      <legend>{title}</legend>
      <div className="pf-limits">
        {choice(any, !draft[key], () => set({ [key]: '' }))}
        {options.map((n) =>
          choice(n + unit, draft[key] === String(n), () =>
            set({ [key]: draft[key] === String(n) ? '' : String(n) }),
          ),
        )}
        {field(key, title, unit)}
      </div>
    </fieldset>
  )
  return (
    <dialog
      ref={dialog}
      className="pf-dialog"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        if (picking) pick(false)
        else close()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      {picking ? (
        <StationPicker
          heading={id}
          available={availableStations}
          value={draft.stations}
          onChange={(stations) => set({ stations })}
          back={() => pick(false)}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (next) {
              onChange(next)
              close()
            }
          }}
        >
          <header>
            <h2 id={id}>
              <SlidersHorizontal size={19} />
              {t('筛选房源', '物件を絞り込む')}
            </h2>
            <button
              type="button"
              className="icon"
              aria-label={t('取消筛选修改', '変更せず閉じる')}
              onClick={close}
            >
              <X size={19} />
            </button>
          </header>
          <div className="pf-fields">
            <div className="pf-station">
              <button ref={stationButton} type="button" onClick={() => pick(true)}>
                <TrainFront size={17} />
                <strong>{t('线路与车站', '沿線・駅')}</strong>
                <span>{stationSummary(draft.stations, t) || t('选择线路和车站', '路線・駅を選択')}</span>
                <ChevronRight size={16} />
              </button>
              {draft.stations.length > 0 && (
                <button
                  type="button"
                  aria-label={t('清除车站', '駅をクリア')}
                  onClick={() => set({ stations: [] })}
                >
                  <X size={16} />
                </button>
              )}
            </div>
            <fieldset>
              <legend>{t('面积', '面積')}</legend>
              <div className="pf-size">
                {field('minArea', t('最小面积', '面積の下限'), '㎡')}
                <span>–</span>
                {field('maxArea', t('最大面积', '面積の上限'), '㎡')}
              </div>
            </fieldset>
            <fieldset>
              <legend>
                {t('户型', '間取り')}
                <small>{t('可多选，含带储物间的 +S 户型', '複数選択可・納戸付きも含む')}</small>
              </legend>
              <div className="pf-layouts">
                {choice(any, !draft.layouts.length, () => set({ layouts: [] }))}
                {layoutChoices.map((k) =>
                  choice(layoutName(k, t), draft.layouts.includes(k), () => toggleLayout(k)),
                )}
              </div>
            </fieldset>
            {limit(
              'maxWalk',
              draft.stations.length
                ? t('步行到所选车站 · 最多', '選択した駅までの徒歩分数・上限')
                : t('步行到车站 · 最多', '駅までの徒歩分数・上限'),
              [3, 5, 10, 15],
              '分',
            )}
            {!hideAge && limit('maxAge', t('楼龄 · 最多', '築年数・上限'), [5, 10, 15, 20], '年')}
            <p>
              {note && (
                <>
                  {note}
                  <br />
                </>
              )}
              {t(
                '只筛选有对应资料的房源，范围包含上下限。',
                '条件を指定した項目が不明な物件は除外します。上下限を含みます。',
              )}
            </p>
          </div>
          {message && <p role="alert">{message}</p>}
          <footer>
            <button type="button" className="pf-reset" onClick={() => update(emptyFilters)}>
              <RotateCcw size={15} />
              {t('重置', 'リセット')}
            </button>
            <button type="submit" className="primary" disabled={!next}>
              {count == null
                ? t('应用筛选', '条件を適用')
                : t('查看 ' + count.toLocaleString() + ' 条结果', count.toLocaleString() + ' 件を表示')}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  )
}
