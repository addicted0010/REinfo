import { useEffect, useRef, useState } from 'react'
import { Plus, ArrowDownRight, ArrowUpRight, ArrowRight, ExternalLink } from 'lucide-react'
import { day, money, fmt, last } from './utils'
import { useI18n } from './i18n'
import type { Listing, Observation } from './types'

function time(date: string) {
  return Date.parse(date.length === 7 ? date + '-01' : date)
}
function end(o: Observation) {
  const date = o.end || o.date
  if (date.length === 10) return time(date)
  return Date.UTC(+date.slice(0, 4), +date.slice(5), 0)
}
function extent(data: Observation[]) {
  const prices = data.map((p) => p.yen / 10000)
  const min = Math.min(...prices),
    max = Math.max(...prices)
  const rough = (max - min || min * 0.1) / 3
  const base = 10 ** Math.floor(Math.log10(rough))
  const tick = ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * base >= rough) || 10) * base
  const lo = Math.max(0, Math.floor((min - tick * 0.17) / tick) * tick)
  const hi = Math.ceil((max + tick * 0.17) / tick) * tick
  return { lo, hi, tick, prices }
}
function Trend({ data }: { data: Observation[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, width] = useState(0)
  const [active, set] = useState<number | null>(null)
  useEffect(() => {
    const ro = new ResizeObserver(([entry]) => width(Math.floor(entry.contentRect.width)))
    ro.observe(ref.current!)
    return () => ro.disconnect()
  }, [])
  const { t } = useI18n()
  const { lo, hi, tick, prices } = extent(data)
  const h = 220,
    yp = 16,
    pad = Math.min(72, Math.max(40, fmt(hi, 3).length * 7 + 13)),
    right = w - 16
  const start = time(data[0].date),
    stop = end(last(data))
  const x = (d: number) =>
    start === stop ? (right + pad) / 2 : pad + ((right - pad) * (d - start)) / (stop - start)
  const y = (v: number) => yp + ((hi - v) / (hi - lo)) * (h - yp - 34)
  const points = data.map((o, i) => ({ x: x(time(o.date)), end: x(end(o)), y: y(prices[i]), o }))
  const path = points.map((p, i) => (i ? ' H' + p.x + ' V' : 'M' + p.x + ' ') + p.y + ' H' + p.end).join('')
  const ticks = Array.from({ length: Math.round((hi - lo) / tick) + 1 }, (_, j) => lo + j * tick)
  const intervals = Math.max(
    1,
    Math.min(6, Math.floor((right - pad) / 84), Math.floor((stop - start) / 86400000)),
  )
  const ticksX = Array.from({ length: start === stop ? 1 : intervals + 1 }, (_, i) => {
    const d = start + ((stop - start) * i) / intervals
    const date = new Date(d).toISOString()
    return {
      x: x(d),
      label:
        stop - start < 140 * 86400000
          ? date.slice(5, 10).replace('-', '/')
          : date.slice(0, 7).replace('-', '/'),
    }
  })
  const idx = active == null ? points.length - 1 : Math.min(active, points.length - 1)
  const p = points[idx]
  return (
    <div ref={ref} className="price-chart">
      {w > 0 && (
        <svg
          width={w}
          height={h}
          viewBox={'0 0 ' + w + ' ' + h}
          role="img"
          aria-label={t('历史挂牌价，单位万日元', '掲載価格の推移（万円）')}
          onPointerLeave={() => set(null)}
          onPointerMove={(e) => {
            const at = e.clientX - e.currentTarget.getBoundingClientRect().left
            const dist = (i: number) => Math.max(points[i].x - at, at - points[i].end, 0)
            set(points.reduce((j, _, i) => (dist(i) <= dist(j) ? i : j), 0))
          }}
        >
          <defs>
            <linearGradient id="area" x2="0" y2="1">
              <stop stopColor="#159779" stopOpacity=".14" />
              <stop offset="1" stopColor="#159779" stopOpacity=".012" />
            </linearGradient>
          </defs>
          {ticks.map((v, i) => (
            <g key={i}>
              <line x1={pad} x2={right} y1={y(v)} y2={y(v)} stroke="#d8e3df" strokeDasharray="3 4" />
              <text x={pad - 10} textAnchor="end" y={y(v) + 4}>
                {fmt(v, 4)}
              </text>
            </g>
          ))}
          {ticksX.map(({ x, label }, i) => (
            <text
              x={i === intervals ? w - 2 : x}
              key={i}
              y={h - 7}
              textAnchor={i === intervals ? 'end' : 'middle'}
            >
              {label}
            </text>
          ))}
          {points.map((pt, i) => {
            const next = points[i + 1]
            if (!next || next.x <= pt.end || time(next.o.date) - end(pt.o) < 86400000 * 65) return null
            return (
              <rect
                key={i}
                x={pt.end}
                y={yp}
                height={h - yp - 34}
                width={next.x - pt.end}
                fill="#8b9f99"
                opacity=".055"
              />
            )
          })}
          {points.length > 1 &&
            stop - start < 365 * 86400000 &&
            points.every((pt, i) => !i || time(pt.o.date) - end(points[i - 1].o) <= 86400000 * 65) && (
              <path d={path + ' V' + (h - 34) + ' H' + pad + ' Z'} fill="url(#area)" />
            )}
          {points.map((pt, i) => {
            const next = points[i + 1]
            const gap = next && time(next.o.date) - end(pt.o) > 86400000 * 65
            return (
              <g key={i}>
                <path
                  d={'M' + pt.x + ' ' + pt.y + ' H' + pt.end}
                  fill="none"
                  stroke="#087866"
                  strokeWidth="2.5"
                />
                {next && (
                  <path
                    d={
                      'M' +
                      pt.end +
                      ' ' +
                      pt.y +
                      (gap ? ' L' + next.x + ' ' + next.y : ' H' + next.x + ' V' + next.y)
                    }
                    fill="none"
                    stroke="#087866"
                    strokeWidth={gap ? 1.5 : 2.5}
                    strokeDasharray={gap ? '4 5' : undefined}
                    strokeLinejoin="round"
                    opacity={gap ? 0.6 : 1}
                  />
                )}
              </g>
            )
          })}
          {points.map((pt, i) => (
            <circle
              key={i}
              cx={pt.x}
              cy={pt.y}
              r={i === idx ? 4.8 : 3.5}
              fill={i === idx ? '#087866' : 'white'}
              stroke="#087866"
              strokeWidth={2}
            />
          ))}
          <circle cx={p.x} cy={p.y} r="10" fill="#087866" opacity=".12" />
          {active != null && (
            <line x1={p.x} x2={p.x} y1={yp} y2={h - 34} stroke="#087866" strokeDasharray="2 4" />
          )}
        </svg>
      )}
      {active != null && (
        <div
          className="chart-tip"
          style={{ left: Math.min(w - 155, Math.max(0, p.x - 68)), top: p.y < 90 ? 95 : 12 }}
        >
          {day(p.o)}
          <b>
            {money(p.o.yen)} {t('万日元', '万円')}
          </b>
        </div>
      )}
    </div>
  )
}

export function History({ listing: l, append }: { listing: Listing; append: () => void }) {
  const { t } = useI18n()
  const [period, setPeriod] = useState(0)
  const options = [1, 3, 0]
  const unit = t('万日元', '万円') + (l.kind === 'rent' ? '/月' : '')
  const cutoff = new Date(end(last(l.history)))
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - period)
  const visible = period ? l.history.filter((o) => end(o) >= cutoff.getTime()) : l.history
  const gap = visible.some((o, i) => i > 0 && time(o.date) - end(visible[i - 1]) > 86400000 * 65)
  return (
    <>
      <section className="panel history">
        <div className="between">
          <h2>{t('挂牌价格走势', '掲載価格の推移')}</h2>
          <div className="switch">
            {options.map((x) => (
              <button key={x} onClick={() => setPeriod(x)} aria-pressed={period === x}>
                {x ? x + t(' 年', '年') : t('全部', '全期間')}
              </button>
            ))}
          </div>
        </div>
        <div className="muted chart-unit">
          {unit} · {visible[0].date} — {last(visible).end || last(visible).date}
        </div>
        <Trend data={visible} key={period} />
        <div className="chart-note muted">
          {gap
            ? t(
                '虚线表示超过 65 天的记录空档，期间报价未知。',
                '破線は65日を超える記録の空白。期間中の価格は不明です。',
              )
            : t(
                '按可见挂牌记录绘制，实际调价日期及成交价未知。',
                '掲載記録に基づく推移です。実際の改定日・成約価格は不明です。',
              )}
        </div>
      </section>
      <section className="panel ledger">
        <div className="between">
          <h2>
            {t('价格记录', '価格履歴')} <small>{l.history.length}</small>
          </h2>
          <button className="link" onClick={append}>
            <Plus size={15} />
            {t('记录价格', '価格を追加')}
          </button>
        </div>
        <table>
          <thead>
            <tr>
              <th>{t('记录日期', '記録日')}</th>
              <th>
                {t('报价', '価格')} ({unit})
              </th>
              <th>{t('较前次', '前回比')}</th>
            </tr>
          </thead>
          <tbody>
            {l.history
              .map((o, i) => {
                const diff = i ? o.yen - l.history[i - 1].yen : 0
                const Icon = diff < 0 ? ArrowDownRight : diff > 0 ? ArrowUpRight : ArrowRight
                return (
                  <tr key={o.date}>
                    <td>{day(o)}</td>
                    <td>{money(o.yen)}</td>
                    <td className={diff < 0 ? 'down' : diff > 0 ? 'up' : 'muted'}>
                      {i === 0 ? (
                        t('首次记录', '初回')
                      ) : (
                        <span className="row">
                          <Icon size={15} />
                          {diff ? money(Math.abs(diff)) : t('持平', '変化なし')}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })
              .reverse()}
          </tbody>
        </table>
        <div className="source muted">
          {t('档案来源', '掲載元')}　
          {l.url ? (
            <a href={l.url} target="_blank" rel="noreferrer">
              {l.source} <ExternalLink size={13} />
            </a>
          ) : (
            t('手动录入', '手入力')
          )}
        </div>
      </section>
    </>
  )
}
