import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import { useI18n } from './i18n'
import { now } from './utils'
import type { MapHistory } from './use-map-history'

export function MapTimeline({ days: all, day, setDay }: Pick<MapHistory, 'days' | 'day' | 'setDay'>) {
  const { t } = useI18n()
  const [playing, play] = useState(false)
  const [full, showAll] = useState<boolean>()
  const recent = useMemo(() => {
    const cutoff = new Date(Date.parse(all.at(-1)!) - 29 * 86400000).toISOString().slice(0, 10)
    return all.slice(all.findIndex((d) => d >= cutoff))
  }, [all])
  const canZoom = recent.length >= 2 && recent.length < all.length
  const days = canZoom && !(full ?? all.length <= 60) && day >= recent[0] ? recent : all
  const index = days.indexOf(day)
  const end = days.length - 1
  const previous = index < 0 ? days.findLastIndex((d) => d < day) : index - 1
  const next = index < 0 ? previous + 1 : index + 1
  const position = index < 0 ? Math.max(0, Math.min(previous + 0.5, end)) : index
  const label = t('按有记录的日期回放', '記録のある日付を再生')
  useEffect(() => {
    if (!playing) return
    if (next > end) {
      play(false)
      return
    }
    const timer = window.setTimeout(() => setDay(days[next]), 850)
    return () => window.clearTimeout(timer)
  }, [playing, days, next, end, setDay])
  function jump(date: string) {
    play(false)
    setDay(date)
  }
  return (
    <section className="map-timeline" aria-label={t('历史挂牌', '掲載履歴')}>
      <div className="time-actions">
        <button
          className="time-play icon"
          disabled={end < 1}
          title={playing ? t('暂停', '一時停止') : label}
          onClick={() => {
            if (!playing && next > end) setDay(days[0])
            play(!playing)
          }}
        >
          {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </button>
        <button
          className="icon"
          disabled={previous < 0}
          title={t('上个记录日', '前の記録日')}
          onClick={() => jump(days[previous])}
        >
          <ChevronLeft size={18} />
        </button>
        <input
          type="date"
          aria-label={t('选择日期', '日付を選択')}
          value={day}
          max={now()}
          onChange={(e) => {
            const date = e.target.value
            if (date && e.target.validity.valid) {
              if (date < recent[0]) showAll(true)
              jump(date)
            }
          }}
        />
        <button
          className="icon"
          disabled={next > end}
          title={t('下个记录日', '次の記録日')}
          onClick={() => jump(days[next])}
        >
          <ChevronRight size={18} />
        </button>
        <button className="time-latest" disabled={index === end} onClick={() => jump('')}>
          {t('最新', '最新')}
        </button>
      </div>
      <div className="time-track">
        <input
          type="range"
          min={0}
          max={Math.max(1, end)}
          step={1}
          aria-label={t('拖动查看有记录的日期', '記録日のスライダー')}
          aria-valuetext={day}
          disabled={end < 1}
          value={position}
          style={{ backgroundSize: (end > 0 ? position / end : 1) * 100 + '% 4px, 100% 4px' }}
          onChange={(e) => jump(days[+e.target.value])}
        />
        <div className="time-labels">
          <span>{days[0]}</span>
          {canZoom ? (
            <select
              aria-label={t('时间条范围', 'スライダーの範囲')}
              value={days === all ? 'all' : 'recent'}
              onChange={(e) => {
                const latest = e.target.value === 'recent'
                showAll(!latest)
                jump(latest && day < recent[0] ? '' : day)
              }}
            >
              <option value="recent">
                {t('近 30 天', '直近30日')} · {recent.length}
                {t(' 个记录日', ' 日分')}
              </option>
              <option value="all">
                {t('全部', '全期間')} · {all.length}
                {t(' 个记录日', ' 日分')}
              </option>
            </select>
          ) : (
            <span>
              {days.length}
              {t(' 个记录日', ' 日分の記録')}
            </span>
          )}
          {end > 0 && <span>{days[end]}</span>}
        </div>
      </div>
    </section>
  )
}
