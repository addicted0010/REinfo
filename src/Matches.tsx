import { selectedRoute } from './transit'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  ImageOff,
  Maximize2,
  RefreshCw,
  Search,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react'
import { ageLabel, direction, errors, useI18n } from './i18n'
import { PropertyFilterBar } from './PropertyFilterBar'
import {
  activeFilterCount,
  emptyFilters,
  matchesProperty,
  propertyParams,
  type PropertyFilters,
} from './property-filters'
import type { Listing } from './types'
import { api, day, fmt, last, money } from './utils'
import './matches.css'

const pageSize = 12
const states = ['pending', 'confirmed', 'excluded'] as const
type State = (typeof states)[number]
type Action = 'confirm' | 'exclude' | 'undo'
type Method = 'all' | 'auto' | 'manual'
type Fee = 'managementYen' | 'depositYen' | 'keyMoneyYen'
type Offer = Listing & Partial<Record<Fee, number | null>>
type Pair = {
  evidenceDay?: string
  a: Offer
  b: Offer
  automatic: boolean
  reasons: string[]
  state: State
  at: string
}
type Result = {
  counts: Record<State, number>
  automaticCount: number
  total: number
  items: Pair[]
  stations: string[]
}
const reviewReasons = new Set(['ambiguous', 'feeConflict', 'planConflict', 'priceConflict', 'manualReview'])
type Props = {
  initial?: { listing: Listing; state: State }
  changed: () => void
  visit: (id: string) => void
}
const keyOf = (p: Pair) => p.a.id + '/' + p.b.id

function Gallery({ listing }: { listing: Listing }) {
  const { t } = useI18n()
  const [index, setIndex] = useState(0)
  const modal = useRef<HTMLDialogElement>(null)
  const images = listing.media.toSorted((a, b) => Number(b.kind === 'plan') - Number(a.kind === 'plan'))
  const item = images[index] || images[0]
  if (!item)
    return (
      <div className="match-blank">
        <ImageOff size={18} />
        {t('暂无图片', '画像なし')}
      </div>
    )
  const label = item.kind === 'plan' ? t('户型图', '間取り図') : t('照片', '写真')
  const alt = listing.building + ' · ' + label
  const move = (n: number) => setIndex((index + n + images.length) % images.length)
  const controls = (
    <div className="match-controls">
      {images.length > 1 && (
        <button className="icon" onClick={() => move(-1)} aria-label={t('上一张', '前の画像')}>
          <ChevronLeft size={16} />
        </button>
      )}
      <span>
        {label} {index + 1}/{images.length}
      </span>
      {images.length > 1 && (
        <button className="icon" onClick={() => move(1)} aria-label={t('下一张', '次の画像')}>
          <ChevronRight size={16} />
        </button>
      )}
    </div>
  )
  return (
    <>
      <button
        className="match-image"
        onClick={() => modal.current?.showModal()}
        aria-label={t('放大', '拡大') + ' ' + alt}
      >
        <img src={item.url} alt={alt} />
        <Maximize2 size={16} />
      </button>
      {controls}
      <dialog
        className="dialog match-lightbox"
        ref={modal}
        aria-label={alt}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') move(-1)
          if (e.key === 'ArrowRight') move(1)
        }}
      >
        <div className="between">
          <strong>
            {listing.source} · {listing.building}
          </strong>
          <button className="icon" onClick={() => modal.current?.close()} aria-label={t('关闭', '閉じる')}>
            <X size={19} />
          </button>
        </div>
        <img src={item.url} alt={alt} />
        {controls}
      </dialog>
    </>
  )
}

function ComparePair({
  pair,
  filters,
  visit,
  decide,
  saving,
}: Pick<Props, 'visit'> & {
  pair: Pair
  filters?: PropertyFilters
  decide: (action: Action) => void
  saving: boolean
}) {
  const { t, lang } = useI18n()
  const { a, b, state } = pair
  const sides = [a, b]
  const rules: Record<string, string> = {
    building: t('楼名', '建物名'),
    address: t('地址', '住所'),
    room: t('房号', '部屋番号'),
    floor: t('楼层', '所在階'),
    height: t('总层数一致', '建物の階数が一致'),
    area: t('面积', '面積'),
    layout: t('户型', '間取り'),
    direction: t('朝向', '方角'),
    location: t('位置', '位置'),
    plan: t('相同户型图', '間取り図一致'),
    planSimilar: t('相似户型图', '間取り図類似'),
    photo1: t('1 张非通用照片吻合', '共通写真を除き1枚一致'),
    photo2: t('至少 2 张非通用照片吻合', '共通写真を除き2枚以上一致'),
    rentPrice: t('采集日租金一致', '収集日の賃料が一致'),
    management: t('管理费一致', '管理費が一致'),
    deposit: t('押金一致', '敷金が一致'),
    keyMoney: t('礼金一致', '礼金が一致'),
    unique: t('双方各自平台均无其他候选', '双方の掲載元に他の候補なし'),
    ambiguous: t('还有相同规格的候选', '同じ条件の候補が他にもあります'),
    feeConflict: t('租赁费用有差异', '賃貸費用に差があります'),
    planConflict: t('户型图差异明显', '間取り図に大きな差があります'),
    sameFootprint: t('面积完全一致', '面積が完全に一致'),
    priceConflict: t('同日报价不同', '同日の掲載価格が異なります'),
    manualReview: t('已撤销，等待人工确认', '取り消し済み、手動で要確認'),
  }
  const evidence = pair.reasons.filter(
    (code) => !reviewReasons.has(code) && !(code === 'area' && pair.reasons.includes('sameFootprint')),
  )
  const concerns = pair.reasons.filter((code) => reviewReasons.has(code))
  const fees: [Fee, string][] = [
    ['managementYen', t('管理费', '管理費')],
    ['depositYen', t('押金', '敷金')],
    ['keyMoneyYen', t('礼金', '礼金')],
  ]
  const route = (l: Offer) => (filters && selectedRoute(l, filters)) || l
  const fields: [string, (l: Offer) => string | undefined | null][] = [
    [rules.address, (l) => l.address],
    [rules.room, (l) => l.room],
    [
      rules.floor,
      (l) =>
        l.floor ? l.floor + t(' 楼', '階') + (l.floors ? ' / ' + l.floors + t(' 层', '階建') : '') : null,
    ],
    [rules.area, (l) => (l.area ? fmt(l.area, 4) + ' ㎡' : null)],
    [rules.layout, (l) => l.layout],
    [rules.direction, (l) => direction(l.direction, lang)],
    [t('建成', '築年月'), (l) => l.built],
    [t('楼龄', '築年数'), (l) => ageLabel(l, t, false)],
    [t('车站', '駅'), (l) => route(l).station],
    [t('步行到站', '駅徒歩'), (l) => (route(l).walk == null ? null : route(l).walk + t(' 分钟', '分'))],
  ]
  if (filters) {
    fields.unshift([
      t('筛选条件', '絞り込み'),
      (l) => (matchesProperty(l, filters) ? t('符合', '該当') : t('未匹配', '対象外')),
    ])
  }
  for (const [key, label] of fees) {
    if (sides.some((l) => l[key] != null)) {
      fields.push([label, (l) => (l[key] == null ? null : fmt(l[key], 0) + t(' 日元', ' 円'))])
    }
  }
  if (
    sides.some(
      (l) =>
        l.costsDay &&
        (l.costsDay !== last(l.history).date || (pair.evidenceDay && pair.evidenceDay !== l.costsDay)),
    )
  ) {
    fields.push([t('费用采集日', '費用の収集日'), (l) => l.costsDay || null])
  }
  const diff = Math.abs(last(a.history).yen - last(b.history).yen)
  const unit = (l: Listing) => t('万日元', '万円') + (l.kind === 'rent' ? '/月' : '')
  const timestamp = new Date(pair.at)
  const automatic = pair.automatic && state === 'confirmed'
  return (
    <section className="panel match-pair">
      <div className="between match-caption">
        <h2>
          {state === 'pending'
            ? t('核对两份档案', '2件の物件を照合')
            : automatic
              ? t('自动合并', '自動統合')
              : state === 'confirmed'
                ? t('人工合并', '手動統合')
                : t('已排除', '除外済み')}
        </h2>
        {Number.isFinite(timestamp.getTime()) && (
          <time className="muted" dateTime={pair.at}>
            {timestamp.toLocaleString('sv-SE', {
              timeZone: 'Asia/Tokyo',
              dateStyle: 'short',
              timeStyle: 'short',
            })}{' '}
            JST
          </time>
        )}
      </div>
      {!!evidence.length && (
        <div className="match-reasons">
          <span>{t('匹配依据', '照合の根拠')}</span>
          {pair.evidenceDay && (
            <span>
              {t('比对采集日', '照合データの収集日')} · {pair.evidenceDay}
            </span>
          )}
          {evidence.map((code) => (
            <span key={code}>{rules[code] || code}</span>
          ))}
        </div>
      )}
      {!!concerns.length && (
        <div className="match-concerns">
          <CircleAlert size={16} />
          <span>{concerns.map((code) => rules[code]).join('。')}</span>
        </div>
      )}
      <div className="match-duo">
        {sides.map((l, i) => (
          <div key={l.id}>
            <div className="match-source">
              <b>{i ? 'B' : 'A'}</b>
              {l.url ? (
                <a href={l.url} target="_blank" rel="noreferrer">
                  {l.source} <ExternalLink size={13} />
                </a>
              ) : (
                l.source
              )}
            </div>
            <button className="match-title" onClick={() => visit(l.id)}>
              {l.building} <ArrowUpRight size={14} />
            </button>
          </div>
        ))}
        {sides.map((l) => (
          <div key={l.id} className="match-price">
            <strong>{money(last(l.history).yen)}</strong> {unit(l)}
            <div>
              {l.kind === 'rent' ? t('出租', '賃貸') : t('出售', '売買')} · {day(last(l.history))}
            </div>
          </div>
        ))}
      </div>
      {a.kind === b.kind && (
        <p className="match-gap">
          {t('末次报价相差', '最終掲載価格の差')}{' '}
          <strong>
            {money(diff)} {unit(a)}
          </strong>
        </p>
      )}
      {(a.media.length > 0 || b.media.length > 0) && (
        <div className="match-duo match-galleries">
          {sides.map((l) => (
            <div key={l.id}>
              <Gallery listing={l} />
            </div>
          ))}
        </div>
      )}
      <table className="match-fields">
        <thead>
          <tr>
            <th scope="col">{t('项目', '項目')}</th>
            {sides.map((l, i) => (
              <th key={l.id} scope="col">
                {i ? 'B' : 'A'} · {l.source}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map(([name, get]) => {
            const x = get(a) || '—',
              y = get(b) || '—'
            return (
              <tr key={name} className={x !== y && x !== '—' && y !== '—' ? 'match-different' : ''}>
                <th scope="row">{name}</th>
                <td>{x}</td>
                <td>{y}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="match-duo match-details">
        {sides.map((l, i) => (
          <button key={l.id} className="link" onClick={() => visit(l.id)}>
            {i ? 'B' : 'A'} · {t('查看详情', '詳細を見る')}
            <ArrowUpRight size={15} />
          </button>
        ))}
      </div>
      <div className="between match-actions">
        <p className="muted">
          {t(
            '合并只关联档案，保留各自报价。合并和排除均可撤销。',
            '統合後も各物件の掲載価格は残ります。統合・除外は取り消せます。',
          )}
        </p>
        <div className="row">
          {state === 'pending' ? (
            <>
              <button className="icon-text" disabled={saving} onClick={() => decide('exclude')}>
                <X size={16} />
                {t('不同户', '別の住戸')}
              </button>
              <button className="primary" disabled={saving} onClick={() => decide('confirm')}>
                <Check size={17} />
                {t('同一户', '同じ住戸')}
              </button>
            </>
          ) : (
            <button className="icon-text" disabled={saving} onClick={() => decide('undo')}>
              <Undo2 size={16} />
              {state === 'confirmed' ? t('撤销合并', '統合を取り消す') : t('撤销排除', '除外を取り消す')}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

export default function Matches({ changed, visit, initial }: Props) {
  const { t } = useI18n()
  const titles = {
    pending: t('待确认', '要確認'),
    confirmed: t('已合并', '統合済み'),
    excluded: t('已排除', '除外済み'),
  }
  const [state, setState] = useState<State>(initial?.state || 'pending')
  const [method, setMethod] = useState<Method>('all')
  const [focus, setFocus] = useState(initial?.listing)
  const [q, search] = useState('')
  const [filters, setFilters] = useState<PropertyFilters>(emptyFilters)
  const filtered = activeFilterCount(filters) > 0
  const [offset, page] = useState(0)
  const [index, select] = useState(0)
  const [revision, reload] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; data: Result }>()
  const [failure, fail] = useState<{ key: string; error: unknown }>()
  const [feedback, notify] = useState<{ action?: Action; error?: Error }>()
  const [saving, save] = useState(false)
  const query = new URLSearchParams({
    state,
    ...(state === 'confirmed' && method !== 'all' ? { method } : {}),
    offset: String(offset),
    limit: String(pageSize),
    q: q.trim(),
    listing: focus?.id || '',
    ...propertyParams(filters),
  }).toString()
  const key = query + '#' + revision
  const result = snapshot?.key === key ? snapshot.data : undefined
  const error = failure?.key === key ? failure.error : undefined
  const pos = Math.min(index, (result?.items.length || 1) - 1)
  const pair = result?.items[pos]
  useEffect(() => {
    let stale = false
    const timer = window.setTimeout(
      () => {
        api<Result>('matches?' + query)
          .then((data) => {
            if (stale) return
            if (offset && !data.items.length) {
              page(Math.max(0, Math.floor((data.total - 1) / pageSize) * pageSize))
              select(0)
            } else {
              setSnapshot({ key, data })
              fail(undefined)
            }
          })
          .catch((error) => {
            if (!stale) fail({ key, error })
          })
      },
      q.trim() ? 220 : 0,
    )
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [query, key, offset, q])
  function reset() {
    page(0)
    select(0)
    notify(undefined)
  }
  function changeFilters(next: PropertyFilters) {
    setFilters(next)
    reset()
  }
  function navigate(next: number) {
    notify(undefined)
    if (next < 0 || next >= result!.total) return
    page(Math.floor(next / pageSize) * pageSize)
    select(next % pageSize)
  }
  async function decide(action: Action) {
    if (!pair || saving) return
    save(true)
    notify(undefined)
    try {
      await api<{ ok: true }>('matches', 'POST', { a: pair.a.id, b: pair.b.id, state: pair.state, action })
      notify({ action })
      reload((n) => n + 1)
      changed()
    } catch (e) {
      const error = e instanceof Error ? e : new Error()
      notify({ error })
      if (error.message === 'stale_match' || error.message === 'match_conflict') reload((n) => n + 1)
    } finally {
      save(false)
    }
  }
  const success = {
    confirm: t('已合并，可在「已合并」撤销。', '統合しました。「統合済み」から取り消せます。'),
    exclude: t('已排除，可在「已排除」撤销。', '除外しました。「除外済み」から取り消せます。'),
    undo: t('已撤销。', '取り消しました。'),
  }
  const placeholder = t('搜索楼名、地址或来源', '建物名・住所・掲載元で検索')
  const methods = { all: t('全部', 'すべて'), auto: t('自动', '自動'), manual: t('人工', '手動') }
  return (
    <div className="match-view">
      <div className="match-intro">
        <div className="match-summary">
          <ShieldCheck size={18} />
          <strong>
            {t('全库已自动合并', '全体の自動統合数')}{' '}
            {snapshot?.data.automaticCount != null ? fmt(snapshot.data.automaticCount) : '–'} {t('对', '組')}
          </strong>
          <span>
            {t(
              '只自动合并把握高的组合，有疑问的留在「待确认」。',
              '確度の高い組だけを自動統合し、判断が必要な組は「要確認」に残します。',
            )}
          </span>
        </div>
        <p>
          {t(
            '双方都有图片时，比对户型图和非通用照片。缺图时，严格核对房源资料、双方在各自平台的候选是否唯一、同日报价和租赁费用。楼层不同的房源不会合并。',
            '双方に画像がある場合は、間取り図と使い回しを除いた写真を照合します。画像が不足する場合は、物件情報、各掲載元で候補が一つかどうか、同日の価格、賃貸費用を厳しく照合します。所在階が異なる物件は統合しません。',
          )}
        </p>
      </div>
      {focus && (
        <button
          className="link"
          disabled={saving}
          onClick={() => {
            setFocus(undefined)
            reset()
          }}
        >
          {focus.building} · {t('取消限定，查看全部', '絞り込みを解除')} <X size={14} />
        </button>
      )}
      <div className="between match-tools">
        <div className="match-tabs">
          {states.map((s) => (
            <button
              key={s}
              disabled={saving}
              aria-pressed={s === state}
              onClick={() => {
                setState(s)
                setMethod('all')
                reset()
              }}
            >
              {titles[s]} <span>{result ? fmt(result.counts[s]) : '–'}</span>
            </button>
          ))}
        </div>
        <div className="row">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              aria-label={placeholder}
              placeholder={placeholder}
              value={q}
              disabled={saving}
              maxLength={160}
              onChange={(e) => {
                search(e.target.value)
                reset()
              }}
            />
          </label>
          <button
            className="icon"
            aria-label={t('刷新', '更新')}
            disabled={saving}
            onClick={() => {
              notify(undefined)
              reload((n) => n + 1)
            }}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        <fieldset className="match-filters" disabled={saving}>
          <PropertyFilterBar
            value={filters}
            availableStations={result?.stations}
            onChange={changeFilters}
            note={t(
              '任一份挂牌同时满足所选条件即可显示。',
              'どちらか一方の掲載物件がすべての条件を満たす組を表示します。',
            )}
          />
        </fieldset>
      </div>
      {state === 'confirmed' && (
        <div className="match-method" role="group" aria-label={t('合并方式', '統合方法')}>
          <span>{t('合并方式', '統合方法')}</span>
          {(['all', 'auto', 'manual'] as const).map((m) => (
            <button
              type="button"
              key={m}
              disabled={saving}
              aria-pressed={method === m}
              onClick={() => {
                setMethod(m)
                reset()
              }}
            >
              {methods[m]}
            </button>
          ))}
        </div>
      )}
      {feedback?.action && (
        <p role="status" className="match-message">
          {success[feedback.action]}
        </p>
      )}
      {feedback?.error && (
        <p role="alert" className="match-message danger">
          {feedback.error.message === 'stale_match'
            ? t('这组记录刚被修改，请核对最新状态。', '情報が変更されました。最新の状態をご確認ください。')
            : feedback.error.message === 'match_conflict'
              ? t(
                  '与已有的合并或排除记录冲突，请先核对关联档案。',
                  '既存の統合・除外と矛盾しています。関連物件をご確認ください。',
                )
              : errors(feedback.error, t)}
        </p>
      )}
      {error ? (
        <p role="alert" className="danger">
          {errors(error, t)}
        </p>
      ) : !result ? (
        <div className="no-hit">{t('读取中…', '読み込み中…')}</div>
      ) : !pair ? (
        <div className="panel no-hit">
          {q.trim() || filtered
            ? t(
                '未找到匹配结果，请调整搜索或筛选条件。',
                '該当する組はありません。検索語や絞り込み条件を変更してください。',
              )
            : t('当前没有此类记录。', 'この状態の記録はありません。')}
        </div>
      ) : (
        <div className="match-work">
          <section className="panel match-list">
            <div className="between match-pages">
              <button
                className="icon"
                disabled={saving || !offset}
                aria-label={t('上一页', '前のページ')}
                onClick={() => navigate(offset - pageSize)}
              >
                <ChevronLeft size={17} />
              </button>
              <span>
                {offset + 1}–{offset + result.items.length} / {fmt(result.total)} {t('对', '組')}
              </span>
              <button
                className="icon"
                disabled={saving || offset + pageSize >= result.total}
                aria-label={t('下一页', '次のページ')}
                onClick={() => navigate(offset + pageSize)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
            <div className="match-options" key={key}>
              {result.items.map((p, i) => (
                <button
                  key={keyOf(p)}
                  disabled={saving}
                  aria-pressed={pos === i}
                  onClick={() => navigate(offset + i)}
                >
                  <strong>{p.a.building}</strong>
                  <span>
                    {state === 'confirmed' && (
                      <b className="match-method-label">{p.automatic ? methods.auto : methods.manual}</b>
                    )}
                    {p.a.source} · {p.b.source}
                  </span>
                  <span>
                    {[
                      p.a.room && '#' + p.a.room,
                      p.a.floor && p.a.floor + t('楼', '階'),
                      p.a.area && fmt(p.a.area) + ' ㎡',
                      p.a.layout,
                    ]
                      .filter(Boolean)
                      .join(' · ') || p.b.building}
                  </span>
                </button>
              ))}
            </div>
            <div className="match-mobile">
              <button
                className="icon"
                disabled={saving || offset + pos === 0}
                aria-label={t('上一组', '前の組')}
                onClick={() => navigate(offset + pos - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <select
                aria-label={t('选择对照组', '照合する組を選択')}
                value={pos}
                disabled={saving}
                onChange={(e) => navigate(offset + Number(e.target.value))}
              >
                {result.items.map((p, i) => (
                  <option value={i} key={keyOf(p)}>
                    {offset + i + 1}/{result.total} · {p.a.building} {p.a.room || ''}
                  </option>
                ))}
              </select>
              <button
                className="icon"
                disabled={saving || offset + pos + 1 >= result.total}
                aria-label={t('下一组', '次の組')}
                onClick={() => navigate(offset + pos + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </section>
          <ComparePair
            key={keyOf(pair)}
            pair={pair}
            filters={filtered ? filters : undefined}
            visit={visit}
            saving={saving}
            decide={decide}
          />
        </div>
      )}
    </div>
  )
}
