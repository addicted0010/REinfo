import { useState } from 'react'
import { ArrowLeft, Check, RotateCcw, Search, X } from 'lucide-react'
import { useI18n, type Text } from './i18n'
import { railLines, stationKey } from './rail'
import './stations.css'

export function stationSummary(stations: string[], t: Text) {
  const short = stations.slice(0, 2).join(' / ')
  if (stations.length <= 2) return short
  return short + t(' 等 ' + stations.length + ' 站', ' ほか計' + stations.length + '駅')
}

type Props = {
  heading: string
  available?: string[]
  value: string[]
  onChange: (stations: string[]) => void
  back: () => void
}

const searchKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replaceAll('线', '線')
    .replaceAll('黑', '黒')
    .replaceAll('桥', '橋')
    .replaceAll('东', '東')
    .replaceAll('银', '銀')
    .replaceAll('门', '門')
    .replaceAll('滨', '浜')
    .replace(/[駅站]$/, '')
const included = new Set(railLines.flatMap((line) => [...line.stations]))

export default function StationPicker({ heading, available, value, onChange, back }: Props) {
  const { t } = useI18n()
  const [query, search] = useState('')
  const [line, choose] = useState(
    () => railLines.find((l) => value[0] && l.stations.includes(value[0]))?.name,
  )
  const selected = new Set(value)
  const covered = new Set([...(available ?? []), ...value].map(stationKey).filter(Boolean))
  const other = [...covered]
    .filter((station) => !included.has(station))
    .sort((a, b) => a.localeCompare(b, 'ja'))
  const term = searchKey(query)
  const exact = stationKey(query)
  const lines = [
    ...railLines,
    { name: t('其他车站', 'その他の駅'), color: '#758985', stations: other },
  ].flatMap((l) => {
    const whole = searchKey(l.name).includes(term)
    const stations = l.stations.filter(
      (s) => (!available || covered.has(s)) && (whole || searchKey(s).includes(term) || s === exact),
    )
    return stations.length ? [{ ...l, stations }] : []
  })
  const active = lines.find((l) => l.name === line) ?? lines[0]
  const all = active?.stations.every((s) => selected.has(s))
  function toggle(stations: string[], remove: boolean) {
    onChange(remove ? value.filter((s) => !stations.includes(s)) : [...new Set([...value, ...stations])])
  }
  return (
    <div className="rail-picker">
      <header>
        <h2 id={heading}>
          <button
            type="button"
            className="icon"
            aria-label={t('返回筛选', '絞り込みに戻る')}
            onClick={back}
            autoFocus
          >
            <ArrowLeft size={20} />
          </button>
          {t('线路与车站', '沿線・駅')}
        </h2>
        <span>{t('可跨线路多选', '複数路線から選択可')}</span>
      </header>
      <label className="rail-search">
        <Search size={16} />
        <input
          type="search"
          aria-label={t('搜索线路或车站', '路線名・駅名で検索')}
          placeholder={t('搜索线路或车站', '路線名・駅名で検索')}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {value.length > 0 && (
        <div className="rail-chosen">
          {value.map((s) => (
            <button
              key={s}
              type="button"
              aria-label={t('移除', '解除 ') + s}
              onClick={() => toggle([s], true)}
            >
              {s}
              <X size={13} />
            </button>
          ))}
        </div>
      )}
      {active ? (
        <div className="rail-columns">
          <div className="rail-lines" role="group" aria-label={t('选择线路', '路線を選択')}>
            {lines.map((l) => {
              const n = l.stations.filter((s) => selected.has(s)).length
              return (
                <button type="button" aria-pressed={l === active} key={l.name} onClick={() => choose(l.name)}>
                  <i style={{ background: l.color }} />
                  <span>{l.name}</span>
                  {n > 0 && <b aria-hidden="true">{n}</b>}
                </button>
              )
            })}
          </div>
          <div className="rail-stops" key={active.name} role="group" aria-label={t('选择车站', '駅を選択')}>
            <button type="button" className="rail-all" onClick={() => toggle(active.stations, all)}>
              <span>{t(active.stations.length + ' 站', active.stations.length + '駅')}</span>
              {all
                ? t('取消全选', '全解除')
                : term
                  ? t('全选所示', '表示中を全選択')
                  : t('全选本线', 'この路線を全選択')}
            </button>
            {active.stations.map((s) => {
              const picked = selected.has(s)
              return (
                <button
                  type="button"
                  key={s}
                  className="rail-stop"
                  role="checkbox"
                  aria-checked={picked}
                  onClick={() => toggle([s], picked)}
                >
                  <i style={{ borderColor: active.color }} />
                  <span>{s}</span>
                  <b>{picked && <Check size={14} strokeWidth={3} />}</b>
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <p className="rail-none">
          {term
            ? t('没有匹配的线路或车站', '該当する路線・駅はありません')
            : t('暂无车站信息', '駅の情報がありません')}
        </p>
      )}
      <p className="rail-hint">
        {t(
          '任选一站即可。换乘站在各条线路中同步勾选。',
          'いずれかの駅に該当する物件を表示します。乗換駅の選択は路線間で共通です。',
        )}
      </p>
      <footer>
        <button type="button" className="pf-reset" disabled={!value.length} onClick={() => onChange([])}>
          <RotateCcw size={15} />
          {t('清除车站', '駅をクリア')}
        </button>
        <button type="button" className="primary" onClick={back}>
          {value.length
            ? t('完成 · ' + value.length + ' 站', '決定 · ' + value.length + '駅')
            : t('完成', '決定')}
        </button>
      </footer>
    </div>
  )
}
