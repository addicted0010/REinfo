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
  Layers,
  Maximize2,
  RefreshCw,
  Search,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react'
import { ageLabel, direction, errors, useI18n } from './i18n'
import { ListingId } from './ListingId'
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
type Priority = '1' | 'mirror' | 'all'
const scopes = ['suumo', 'same', 'cross', 'all'] as const
type Scope = (typeof scopes)[number]
type Fee = 'managementYen' | 'depositYen' | 'keyMoneyYen'
type Offer = Listing & Partial<Record<Fee, number | null>>
type Pair = {
  evidenceDay?: string
  a: Offer
  b: Offer
  sizeA: number
  sizeB: number
  members?: Offer[]
  links?: { a: string; b: string; reasons: string[]; evidenceDay?: string }[]
  automatic: boolean
  reasons: string[]
  state: State
  at: string
}
type Evidence = {
  groups: number
  multi: number
  missingPlan: number
  missingPhoto: number
  queued: number
  mirrorPlan: number
  ambiguous: number
  rent: number
  missingDirection: number
  reviewedRent: number
  rentalAds: number
  pendingImages: number
}
type Result = {
  counts: Record<State, number>
  priorityCount: number
  automaticCount: number
  suumo: { units: number; ads: number; multi: number }
  evidence?: Evidence
  total: number
  items: Pair[]
  stations: string[]
}
const reviewReasons = new Set([
  'ambiguous',
  'feeConflict',
  'planConflict',
  'mirrorPlan',
  'mirrorPeer',
  'checkingMirror',
  'priceConflict',
  'manualReview',
])
const exactFields = new Set(['building', 'floor', 'area', 'sameFootprint', 'rentPrice', 'salePrice'])
type Props = {
  initial?: { listing: Listing; state: State }
  changed: () => void
  visit: (id: string) => void
}
const keyOf = (p: Pair) => p.a.id + '/' + p.b.id
function mirrorReason(pair: Pair) {
  const links = pair.links ?? [pair]
  if (links.some((p) => p.reasons.includes('mirrorPlan'))) return 'mirrorPlan'
  if (links.some((p) => p.reasons.includes('mirrorPeer'))) return 'mirrorPeer'
}
type ReviewProps = Pick<Props, 'visit'> & {
  pair: Pair
  filters?: PropertyFilters
  decide: (action: Action | 'group', selection: Pair) => void
  saving: boolean
}

function EvidenceSummary({ data }: { data: Evidence }) {
  const { t } = useI18n()
  const metrics = [
    [t('3 份及以上', '3件以上'), data.multi],
    [t('缺户型图', '図面なし'), data.missingPlan],
    [t('缺照片', '写真なし'), data.missingPhoto],
    [t('疑似镜像', '左右反転の疑い'), data.mirrorPlan],
  ] as const
  return (
    <section className="match-evidence" aria-label={t('优先核对组的资料情况', '優先確認グループの情報')}>
      <dl>
        {metrics.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <strong>{fmt(value)}</strong> {t('组', '組')}
            </dd>
          </div>
        ))}
      </dl>
      <p>
        <span>{t('组内任一份缺项即计入，组数可重叠。', '1件でも不足がある組を集計。重複あり。')}</span>
        {data.rentalAds > 0 && (
          <span>
            {t('已读出租详情', '賃貸詳細の取得数')} {fmt(data.reviewedRent)}/{fmt(data.rentalAds)}{' '}
            {t('份', '件')}
          </span>
        )}
        <span>
          {t('待下载图片', '画像の取得待ち')} {fmt(data.pendingImages)} {t('项', '件')}
        </span>
      </p>
    </section>
  )
}

function MissingInfo({ listing }: { listing: Offer }) {
  const { t } = useI18n()
  const missing = [
    !listing.media.some((m) => m.kind === 'plan') && t('户型图', '間取り図'),
    !listing.media.some((m) => m.kind === 'photo') && t('照片', '写真'),
    listing.floor == null && t('楼层', '所在階'),
    listing.floors == null && t('总层数', '建物階数'),
    !listing.direction && t('朝向', '方角'),
    !listing.room && t('房号', '部屋番号'),
  ].filter(Boolean)
  if (!missing.length) return null
  const fields = missing.join('、')
  return <span className="match-missing">{t(`缺少${fields}`, `${fields}は未取得`)}</span>
}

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

function Review(props: ReviewProps) {
  const { pair, saving, decide, visit, filters } = props
  const { t, lang } = useI18n()
  const { members } = pair
  const [sides, setSides] = useState(() => {
    // The first row in a multi-ad group may not be the pair that needs review.
    const mirror = pair.links?.find((p) => p.reasons.includes('mirrorPlan'))
    const left = members?.find((m) => m.id === mirror?.a)
    const right = members?.find((m) => m.id === mirror?.b)
    return left && right ? [left, right] : [pair.a, pair.b]
  })
  if (!members || members.length < 3 || pair.state !== 'pending') return <ComparePair {...props} />
  const [a, b] = sides
  const link = pair.links?.find((p) => (p.a === a.id && p.b === b.id) || (p.a === b.id && p.b === a.id))
  const flagged = pair.links?.some((p) => p.reasons.some((code) => reviewReasons.has(code)))
  const mirror = mirrorReason(pair)
  const count = members.length
  return (
    <div className="match-review">
      <section className="panel match-cluster">
        <h2>{pair.a.building}</h2>
        <p className="muted">
          {t(
            `SUUMO 内有 ${count} 份挂牌可能属于同一户。选择 A、B 可在下方逐项对照。`,
            `SUUMO 内の${count}件が同じ住戸の可能性があります。A・Bを選ぶと下で比較できます。`,
          )}
        </p>
        <ul>
          {members.map((l) => {
            const preview = l.media.find((m) => m.kind === 'plan') ?? l.media[0]
            const description = [
              l.room && '#' + l.room,
              l.floor != null && l.floor + t(' 楼', '階'),
              l.area != null && fmt(l.area, 4) + ' ㎡',
              l.layout,
              l.direction && direction(l.direction, lang),
              l.balconyArea != null && t('阳台 ', 'バルコニー ') + fmt(l.balconyArea, 4) + ' ㎡',
            ]
              .filter(Boolean)
              .join(' · ')
            const quote = last(l.history)
            return (
              <li key={l.id}>
                <div className="match-preview">
                  {preview ? <img alt="" loading="lazy" src={preview.url} /> : <ImageOff size={17} />}
                </div>
                <div className="match-member">
                  <button className="link" onClick={() => visit(l.id)}>
                    {l.pageId} <ArrowUpRight size={13} />
                  </button>
                  <strong>
                    {money(quote.yen)} {t('万日元', '万円')}
                    {l.kind === 'rent' && '/月'}
                  </strong>
                  <span>{day(quote)}</span>
                  <span>{description}</span>
                  {filters && !matchesProperty(l, filters) && (
                    <span>{t('未匹配筛选条件', '絞り込み対象外')}</span>
                  )}
                  <MissingInfo listing={l} />
                </div>
                <div className="row">
                  {['A', 'B'].map((name, index) => (
                    <button
                      key={name}
                      disabled={saving}
                      aria-pressed={sides[index].id === l.id}
                      aria-label={t(`设 ${l.pageId} 为 ${name}`, `${l.pageId} を ${name} に指定`)}
                      onClick={() => {
                        const other = sides[1 - index]
                        const rest = other.id === l.id ? sides[index] : other
                        setSides(index ? [rest, l] : [l, rest])
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
        {members.some((m) => m.floor == null) && (
          <div className="match-concerns">
            <CircleAlert size={16} />
            <span>
              {t(
                '部分挂牌缺少楼层信息，其他楼层也可能有相同户型。',
                '所在階が不明な掲載があります。別の階にも同じ間取りがある可能性があります。',
              )}
            </span>
          </div>
        )}
        {flagged && (
          <div className="match-concerns">
            <CircleAlert size={16} />
            <span>
              {mirror
                ? t(
                    '组内有疑似镜像户型。请先核对下方的户型图，确认全部挂牌属于同一户再整组合并。',
                    '左右反転した間取りの可能性があります。下の間取り図を確認し、全件が同じ住戸の場合のみ一括統合してください。',
                  )
                : t(
                    '组内有资料差异或相同规格的其他候选，合并前请核对每份挂牌。',
                    '掲載情報の差異や同条件の別候補があります。統合前に各掲載をご確認ください。',
                  )}
            </span>
          </div>
        )}
        <div className="between match-actions">
          <p className="muted">
            {t(
              '整组合并包含上方全部挂牌，保留每份报价和图片。',
              '上記すべてを統合し、各掲載の価格と画像を保持します。',
            )}
          </p>
          <button className="primary" disabled={saving} onClick={() => decide('group', pair)}>
            <Layers size={16} />
            {t(`合并全部 ${count} 份为一户`, `${count}件すべてを1戸に統合`)}
          </button>
        </div>
      </section>
      {link ? (
        <ComparePair
          {...props}
          key={a.id + '/' + b.id}
          pair={{ ...pair, a, b, reasons: link.reasons, evidenceDay: link.evidenceDay }}
        />
      ) : (
        <p className="match-message">
          {t('这两份暂无比对记录，请重新选择。', 'この2件の照合記録がありません。選び直してください。')}
        </p>
      )}
    </div>
  )
}

function ComparePair({ pair, filters, visit, decide, saving }: ReviewProps) {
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
    salePrice: t('同日售价一致', '同日の販売価格が一致'),
    repeatLease: t('连续两天租金与三项费用一致', '2日連続で賃料と3費目が一致'),
    planSupport: t('户型图轮廓相近', '間取り図の形状が近似'),
    sameSource: t('同平台', '同じ掲載元'),
    exactListing: t('同栋同层，面积和同日报价完全一致', '同じ棟・階で面積と同日の掲載価格が一致'),
    cohort: t('站内有多份同规格挂牌', 'サイト内に同条件の掲載が複数'),
    specificPlan: t('未见其他户复用此户型图', '別の住戸で同じ間取り図の使用なし'),
    sameRoute: t('车站和步行时间一致', '駅と徒歩分数が一致'),
    sameAge: t('楼龄一致', '築年数が一致'),
    balcony: t('阳台面积一致', 'バルコニー面積が一致'),
    builtMonth: t('建成年月一致', '築年月が一致'),
    management: t('管理费一致', '管理費が一致'),
    deposit: t('押金一致', '敷金が一致'),
    keyMoney: t('礼金一致', '礼金が一致'),
    unique: t('同层没有其他相似候选', '同じ階に他の類似候補なし'),
    ambiguous: t('还有相同规格的候选', '同じ条件の候補が他にもあります'),
    feeConflict: t('租赁费用有差异', '賃貸費用に差があります'),
    planConflict: t('户型图差异明显', '間取り図に大きな差があります'),
    mirrorPlan: t(
      '疑似镜像户型，可能是同层左右两户',
      '間取りが左右反転しているようです。同じ階の別住戸かもしれません',
    ),
    checkingMirror: t('正在核对户型图是否为镜像', '間取り図の左右反転を確認中'),
    mirrorPeer: t('关联挂牌中有疑似镜像户型', '関連する掲載に左右反転した間取りの疑いがあります'),
    sameFootprint: t('面积完全一致', '面積が完全に一致'),
    priceConflict: t('同日报价不同', '同日の掲載価格が異なります'),
    manualReview: t('已撤销，等待人工确认', '取り消し済み、手動で要確認'),
  }
  const exact = pair.reasons.includes('exactListing')
  const evidence = pair.reasons.filter((code) => {
    if (reviewReasons.has(code)) return false
    if (exact) return !exactFields.has(code)
    return code !== 'area' || !pair.reasons.includes('sameFootprint')
  })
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
  if (sides.some((l) => l.balconyArea != null)) {
    fields.push([
      t('阳台面积', 'バルコニー面積'),
      (l) => (l.balconyArea != null ? fmt(l.balconyArea, 4) + ' ㎡' : null),
    ])
  }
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
            ? pair.members
              ? t('单独核对 A 和 B', 'A・Bを個別に照合')
              : t('核对两份档案', '2件の物件を照合')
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
      {state === 'confirmed' && a.pageId === b.pageId && (
        <div className="match-unit">
          <ListingId value={a.pageId} compact />
          <span>{t(`这户共 ${pair.sizeA} 份挂牌`, `この住戸の掲載は計${pair.sizeA}件`)}</span>
          {pair.sizeA > 2 && (
            <span>{t('这里显示其中一条合并记录。', '統合履歴のうち1件を表示中です。')}</span>
          )}
        </div>
      )}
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
          <span>
            {concerns.map((code) => rules[code]).join('。')}
            {state === 'pending' &&
              concerns.includes('mirrorPlan') &&
              t(
                '。请对照下方两张图的房号、指北针和厨房位置，再选择「同一户」或「不同户」。',
                '。下の図で部屋番号・方位記号・キッチンの位置を見比べ、「同じ住戸」か「別の住戸」を選んでください。',
              )}
            {state === 'pending' &&
              concerns.includes('mirrorPeer') &&
              !concerns.includes('mirrorPlan') &&
              t('。请先核对相关挂牌，再决定是否合并。', '。関連する掲載を確認してから統合をご判断ください。')}
            {state === 'pending' &&
              concerns.includes('planConflict') &&
              t(
                '。补齐资料后若仍有冲突，不会自动合并。',
                '。追加情報の取得後も矛盾が残る場合、自動統合は行いません。',
              )}
          </span>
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
            {(state !== 'confirmed' || a.pageId !== b.pageId) && (
              <div className="match-unit">
                <ListingId value={l.pageId} compact />
                {(i ? pair.sizeB : pair.sizeA) > 1 && (
                  <span>
                    {t(`含 ${i ? pair.sizeB : pair.sizeA} 份挂牌`, `掲載${i ? pair.sizeB : pair.sizeA}件`)}
                  </span>
                )}
              </div>
            )}
            {state === 'pending' && l.source === 'SUUMO' && <MissingInfo listing={l} />}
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
          {pair.members
            ? t('此处的操作只针对当前选择的 A 和 B。', 'ここでの操作は選択中のA・Bのみが対象です。')
            : t(
                '合并只关联档案，保留各自报价。合并和排除均可撤销。',
                '統合後も各物件の掲載価格は残ります。統合・除外は取り消せます。',
              )}
        </p>
        <div className="row">
          {state === 'pending' ? (
            <>
              <button className="icon-text" disabled={saving} onClick={() => decide('exclude', pair)}>
                <X size={16} />
                {t('不同户', '別の住戸')}
              </button>
              <button className="primary" disabled={saving} onClick={() => decide('confirm', pair)}>
                <Check size={17} />
                {t('同一户', '同じ住戸')}
              </button>
            </>
          ) : (
            <button className="icon-text" disabled={saving} onClick={() => decide('undo', pair)}>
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
  const [scope, setScope] = useState<Scope>(initial ? 'all' : 'suumo')
  const [priority, setPriority] = useState<Priority>(initial ? 'all' : '1')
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
  const [feedback, notify] = useState<{ action?: Action; groupSize?: number; error?: Error }>()
  const [saving, save] = useState(false)
  const suumoReview = scope === 'suumo' && state === 'pending'
  const query = new URLSearchParams({
    state,
    scope,
    ...(suumoReview && priority !== 'all' ? { priority } : {}),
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
  async function decide(action: Action | 'group', choice: Pair) {
    if (saving) return
    save(true)
    notify(undefined)
    try {
      const body =
        action === 'group'
          ? { members: choice.members!.map((l) => l.id), state: 'pending', action: 'confirm' }
          : { a: choice.a.id, b: choice.b.id, state: choice.state, action }
      await api<{ ok: true }>('matches', 'POST', body)
      notify(action === 'group' ? { action: 'confirm', groupSize: choice.members!.length } : { action })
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
  const scopeLabels = {
    suumo: t('SUUMO 站内', 'SUUMO 内'),
    same: t('所有平台站内', '同一サイト内'),
    cross: t('跨平台', 'サイト間'),
    all: t('全部', 'すべて'),
  }
  const stats = snapshot?.data.suumo
  const mirrorLabels = {
    mirrorPlan: t('疑似镜像', '左右反転の疑い'),
    mirrorPeer: t('关联镜像', '関連に反転の疑い'),
  }
  const queues: [Priority, string, number | undefined][] = [
    ['1', t('优先核对', '優先確認'), result?.priorityCount],
    ['mirror', mirrorLabels.mirrorPlan, result?.evidence?.mirrorPlan],
    ['all', t('全部候选', '全候補'), result?.counts.pending],
  ]
  function emptyMessage() {
    if (suumoReview && priority === 'mirror')
      return q.trim() || filtered || focus
        ? t('没有符合当前条件的疑似镜像户型。', '現在の条件で左右反転の疑いがある間取りはありません。')
        : t('暂无需要核对的疑似镜像户型。', '確認が必要な左右反転の候補はありません。')
    if (suumoReview && priority === '1' && result?.counts.pending)
      return t(
        '暂无优先核对项。可切换到「全部候选」查看其他挂牌。',
        '優先確認の対象がありません。「全候補」で他の掲載を確認できます。',
      )
    return q.trim() || filtered
      ? t(
          '未找到匹配结果，请调整搜索或筛选条件。',
          '該当する組はありません。検索語や絞り込み条件を変更してください。',
        )
      : t('当前没有此类记录。', 'この状態の記録はありません。')
  }
  const sourceText = (p: Pair) => {
    const mirror = p.state === 'pending' && mirrorReason(p)
    const prefix = mirror ? mirrorLabels[mirror] + ' · ' : ''
    if (p.state === 'confirmed' && p.sizeA > 2 && p.a.pageId === p.b.pageId)
      return p.a.pageId + ' · ' + t(`共 ${p.sizeA} 份挂牌`, `計${p.sizeA}件の掲載`)
    if (p.a.source !== p.b.source) return prefix + p.a.source + ' · ' + p.b.source
    return prefix + p.a.source + ' · ' + (p.members?.length ?? 2) + t(' 份挂牌', '件の掲載')
  }
  const methods = { all: t('全部', 'すべて'), auto: t('自动', '自動'), manual: t('人工', '手動') }
  return (
    <div className="match-view">
      <div className="match-intro">
        <div className="match-summary">
          <ShieldCheck size={18} />
          <strong>
            {stats
              ? t(
                  `SUUMO 站内已将 ${fmt(stats.ads)} 份挂牌合并为 ${fmt(stats.units)} 户`,
                  `SUUMO 内の掲載${fmt(stats.ads)}件を${fmt(stats.units)}戸に統合`,
                )
              : t('SUUMO 站内去重', 'SUUMO 内の重複確認')}
          </strong>
          {stats && (
            <span>
              {t(`其中 ${fmt(stats.multi)} 户有 3 份及以上挂牌`, `うち${fmt(stats.multi)}戸は掲載3件以上`)}
            </span>
          )}
        </div>
        <p>
          {scope === 'suumo'
            ? t(
                '出租和出售分开比对。楼名相同、已知地址不冲突就视为同栋。楼层、面积和同日报价完全一致时默认合并，不要求朝向、户型或照片一致。房号不同的分开保留，疑似镜像户型请手动确认。可在「已合并」撤销。',
                '賃貸と売買は別々に照合します。建物名が一致し、判明している住所に矛盾がなければ同じ棟とみなします。階・面積・同日の掲載価格が一致すれば、方角・間取り・写真が違っても原則として自動統合します。部屋番号が異なる場合は統合せず、左右反転の疑いがある場合は手動での確認をお願いします。「統合済み」から取り消せます。',
              )
            : t(
                '先在同一平台内去重，再做跨平台比对。证据不足时留待确认。',
                '同じサイト内の掲載を先に照合し、その後サイト間で比較します。不確実な場合は確認をお願いします。',
              )}
        </p>
      </div>
      <div className="match-method match-scope" role="group" aria-label={t('比对范围', '照合範囲')}>
        <span>{t('比对范围', '照合範囲')}</span>
        {scopes.map((s) => (
          <button
            key={s}
            disabled={saving}
            aria-pressed={scope === s}
            onClick={() => {
              setScope(s)
              reset()
            }}
          >
            {scopeLabels[s]}
          </button>
        ))}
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
          {focus.pageId} · {focus.building} · {t('取消房源限定', '物件の絞り込みを解除')} <X size={14} />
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
                if (e.target.value.trim()) setPriority('all')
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
              'いずれかの掲載物件がすべての条件を満たす組を表示します。',
            )}
          />
        </fieldset>
      </div>
      {suumoReview && (
        <div className="match-method" role="group" aria-label={t('核对顺序', '確認の優先度')}>
          {queues.map(([mode, label, count]) => (
            <button
              key={mode}
              disabled={saving}
              aria-pressed={priority === mode}
              onClick={() => {
                setPriority(mode)
                reset()
              }}
            >
              {label} {count == null ? '–' : fmt(count)}
            </button>
          ))}
          <small>
            {priority === 'mirror'
              ? t(
                  '仅显示包含疑似镜像户型的组，请对照原图确认是否为同一户。',
                  '左右反転の疑いがある組だけを表示します。間取り図を見比べて同じ住戸かご確認ください。',
                )
              : t(
                  '优先核对疑似镜像户型、同层同价的候选和撤销过的记录。',
                  '左右反転の疑いがある間取り、同じ階で価格が一致する候補、取り消し済みの記録を優先します。',
                )}
          </small>
        </div>
      )}
      {suumoReview && priority === '1' && result?.evidence && result.evidence.groups > 0 && (
        <EvidenceSummary data={result.evidence} />
      )}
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
          {snapshot && (
            <small>
              {t(
                `全库共 ${fmt(snapshot.data.automaticCount)} 条自动合并记录，每条可单独撤销。`,
                `全体の自動統合は${fmt(snapshot.data.automaticCount)}件です。履歴ごとに取り消せます。`,
              )}
            </small>
          )}
        </div>
      )}
      {feedback?.action && (
        <p role="status" className="match-message">
          {feedback.groupSize
            ? t(
                `已将 ${feedback.groupSize} 份挂牌合并为一户，可在「已合并」逐条撤销。`,
                `${feedback.groupSize}件を1戸に統合しました。「統合済み」から個別に取り消せます。`,
              )
            : success[feedback.action]}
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
        <div className="panel no-hit">{emptyMessage()}</div>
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
                {offset + 1}–{offset + result.items.length} / {fmt(result.total)}{' '}
                {state === 'pending' ? t('组', '組') : t('条', '件')}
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
                  <span className={p.state === 'pending' && mirrorReason(p) ? 'match-mirror' : undefined}>
                    {state === 'confirmed' && (
                      <b className="match-method-label">{p.automatic ? methods.auto : methods.manual}</b>
                    )}
                    {sourceText(p)}
                  </span>
                  <span>
                    {[
                      p.a.room && '#' + p.a.room,
                      p.a.floor && p.a.floor + t('楼', '階'),
                      p.a.area && fmt(p.a.area, 4) + ' ㎡',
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
                    {offset + i + 1}/{result.total} ·{' '}
                    {(p.members ||
                      (p.state === 'pending' && mirrorReason(p)) ||
                      (p.state === 'confirmed' && p.sizeA > 2)) &&
                      sourceText(p) + ' · '}
                    {p.a.building} {p.a.room || ''}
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
          <Review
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
