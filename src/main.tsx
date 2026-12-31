import { availableStations, selectedRoute, stationDetails } from './transit'
import { useState, useEffect, useMemo, useRef, createElement, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  PanelLeftClose,
  PanelLeftOpen,
  House,
  Map as MapIcon,
  ChartNoAxesCombined,
  Calculator,
  Languages,
  Database,
  Bookmark,
  Search,
  Plus,
  X,
  Import,
  ExternalLink,
  Images,
  MapPin,
  Menu,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  TrainFront,
  ListFilter,
  SlidersHorizontal,
  BookOpen,
  ClipboardList,
  Activity,
  GitCompareArrows,
  Building2,
} from 'lucide-react'
import { Locale, languages, savedLanguage, useI18n, ageLabel, direction, errors, type Language } from './i18n'
import { History } from './History'
import type { Listing, Page, Filter } from './types'
import { fmt, money, change, last, delta, same, mainId, api, exterior, day } from './utils'
import { atBuilding, point } from './locations'
import { useLocations } from './use-locations'
import { useMapHistory } from './use-map-history'
import { snapshot } from './map-history'
import { unitPrice } from './map-prices'
import { Dialogs, type Modal } from './Dialogs'
import { groupUnits, perUnit, unitKey } from './units'
import { CopyNotice, ListingId } from './ListingId'
import { normalizeIdQuery } from './listing-id'
import './style.css'
import { PropertyFilterBar } from './PropertyFilterBar'
import { emptyFilters, activeFilterCount, matchesProperty, type PropertyFilters } from './property-filters'
const Matches = lazy(() => import('./Matches'))
const MapView = lazy(() => import('./MapView'))
const Market = lazy(() => import('./Analysis').then((m) => ({ default: m.Market })))
const Compare = lazy(() => import('./Analysis').then((m) => ({ default: m.Compare })))
const NewCondos = lazy(() => import('./NewCondos'))
const References = lazy(() => import('./References'))
const Collection = lazy(() => import('./Collection'))
const paths: Record<Page, string> = {
  track: '/',
  matches: '/matches',
  newBuilds: '/new-builds',
  map: '/map',
  references: '/rents',
  market: '/market',
  compare: '/compare',
  collection: '/collection',
}
const activePage = () =>
  (Object.keys(paths) as Page[]).find((p) => paths[p] === window.location.pathname) || 'track'
function linkedPage() {
  if (activePage() !== 'track') return ''
  return normalizeIdQuery(new URLSearchParams(window.location.search).get('id') || '')
}
const chunkSize = 80
const narrow = window.matchMedia('(max-width: 740px)')
const district = (address: string) => address.match(/^(?:東京都)?([^区]{1,8}区)/)?.[1] || ''
function summarize(listing: Listing): Listing {
  const history = listing.history
  return { ...listing, history: history.length > 1 ? [history[0], last(history)] : history, media: [] }
}
declare const __VERSION__: string

function App({ changeLang }: { changeLang: (l: Language) => void }) {
  const { lang, t, nextLanguage } = useI18n()
  const langButton = t('切换为' + languages[nextLanguage].name, languages[nextLanguage].name + 'に切り替え')
  const [page, display] = useState<Page>(activePage)
  const pageTo = (p: Page) => {
    if (window.location.pathname !== paths[p]) window.history.pushState(null, '', paths[p])
    display(p)
  }
  const [collapsed, collapse] = useState(localStorage.getItem('compact') === 'true')
  const [mobileNav, toggle] = useState(false)
  const [showDetail, show] = useState(() => !!linkedPage())
  const [property, setProperty] = useState<PropertyFilters>(emptyFilters)
  const [query, search] = useState(linkedPage)
  const [filter, choose] = useState<Filter>('all')
  const [mapKind, setMapKind] = useState<Listing['kind']>()
  const priceKind = page === 'map' ? mapKind : undefined
  const [mapFiltersOpen, toggleMapFilters] = useState(false)
  const [ascending, sortPrices] = useState(false)
  const [ward, setWard] = useState('')
  const [source, setSource] = useState('')
  const [reviewFilter, setReviewFilter] = useState<{ listing: Listing; state: 'pending' | 'confirmed' }>()
  const [newFilter, setNewFilter] = useState<{ ward: 'minato' | 'shinagawa'; type: 'house' | 'condo' }>()
  const [reviewKey, resetReview] = useState(0)
  const [limit, setLimit] = useState(chunkSize)
  const [small, setSmall] = useState(narrow.matches)
  const [resolved, resolve] = useState<{ summary: Listing; data: Listing | null }>()
  const [id, select] = useState(localStorage.getItem('lastListing') || mainId)
  const [records, record] = useState<Listing[]>([])
  const [failed, fail] = useState(false)
  const [loaded, load] = useState(false)
  const [notice, notify] = useState('')
  const [modal, open] = useState<Modal>(null)
  const [sort, setSort] = useState<'date' | 'long' | 'changes'>('date')
  const [pinned, focusMap] = useState<string | null>(null)
  const timer = useRef<number>(0)
  const mainRef = useRef<HTMLElement>(null)
  const cardsRef = useRef<HTMLDivElement>(null)
  const revision = useRef(0)
  const title = {
    track: t('房源追踪', '物件トラッカー'),
    newBuilds: t('新房追踪', '新築物件'),
    matches: t('房源去重', '重複の確認'),
    map: t('地图找房', '地図で探す'),
    references: t('租金样本', '賃料サンプル'),
    market: t('区域行情', 'エリア相場'),
    compare: t('租买试算', '賃貸・購入比較'),
    collection: t('采集状态', '収集状況'),
  }
  const icons = {
    track: House,
    newBuilds: Building2,
    matches: GitCompareArrows,
    map: MapIcon,
    market: ChartNoAxesCombined,
    references: ClipboardList,
    compare: Calculator,
    collection: Activity,
  }
  const labels = {
    all: t('全部', 'すべて'),
    sale: t('出售', '売買'),
    rent: t('出租', '賃貸'),
    watch: t('已关注', '保存済み'),
  }
  function toast(msg: string) {
    clearTimeout(timer.current)
    notify(msg)
    timer.current = window.setTimeout(() => notify(''), 4000)
  }
  async function fetchSummary() {
    const requested = ++revision.current
    const rows = await api<Listing[]>('summary')
    if (requested !== revision.current) return rows
    record(rows)
    fail(false)
    load(true)
    return rows
  }
  function reload() {
    fetchSummary().catch(() => {
      fail(true)
      load(true)
    })
  }
  useEffect(() => {
    if (page === 'track' || page === 'map') reload()
    function restorePage() {
      const current = activePage()
      if (current === 'track' || current === 'map') reload()
      const target = linkedPage()
      if (target) {
        reset()
        search(target)
      }
      show(!!target)
      toggle(false)
      focusMap(null)
      open(null)
      display(current)
    }
    window.addEventListener('popstate', restorePage)
    const resize = () => setSmall(narrow.matches)
    narrow.addEventListener('change', resize)
    return () => {
      narrow.removeEventListener('change', resize)
      window.removeEventListener('popstate', restorePage)
    }
  }, [])
  useEffect(() => {
    document.documentElement.lang = languages[lang].locale
    document.title = title[page] + ' · RE Info'
  }, [lang, page])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggle(false)
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
  const sources = useMemo(() => Array.from(new Set(records.map((l) => l.source))).sort(), [records])
  const wards = useMemo(
    () => Array.from(new Set(['品川区', '港区', ...records.map((l) => district(l.address)).filter(Boolean)])),
    [records],
  )
  const units = useMemo(() => groupUnits(records), [records])
  const pageId = normalizeIdQuery(query)
  const pageRows = useMemo(
    () => (pageId ? records.filter((l) => l.pageId === pageId || l.pageAliases?.includes(pageId)) : records),
    [records, pageId],
  )
  const isMap = page === 'map'
  const locations = useLocations(isMap, records)
  // 3D implies a specific building. Keep 2D inclusive for finding and
  // correcting uncertain addresses. An explicit choice applies to both maps.
  const [only, setBuildingsOnly] = useState<boolean>()
  const buildingsOnly = only ?? !!priceKind
  const precise = isMap && buildingsOnly ? locations.locate : undefined
  const basicMatches = useMemo(
    () =>
      pageRows
        .filter(
          (l) =>
            (!ward || district(l.address) === ward) &&
            (!source || l.source === source) &&
            (priceKind
              ? l.kind === priceKind && (filter !== 'watch' || l.watch)
              : filter === 'all' || l.kind === filter || (filter === 'watch' && l.watch)) &&
            (pageId ||
              !query ||
              same(
                [
                  l.building,
                  l.room,
                  l.address,
                  l.station,
                  l.routes?.map((r) => r.line + ' ' + r.station).join(' '),
                  l.layout,
                  l.source,
                  l.floor && l.floor + t('楼', '階'),
                  l.area,
                  l.direction,
                  direction(l.direction, lang),
                ].join(' '),
                query,
              )),
        )
        .sort((a, b) => {
          if (sort === 'long') return a.history[0].date.localeCompare(b.history[0].date)
          if (sort === 'changes') return change(a) - change(b)
          const q1 = last(a.history),
            q2 = last(b.history)
          return (q2.end || q2.date).localeCompare(q1.end || q1.date)
        }),
    [pageRows, pageId, ward, source, filter, query, sort, lang, priceKind],
  )
  const stations = useMemo(() => availableStations(basicMatches), [basicMatches])
  const allMatches = useMemo(() => {
    const criteria = priceKind && property.maxAge ? { ...property, maxAge: '' } : property
    return activeFilterCount(criteria)
      ? basicMatches.filter((l) => matchesProperty(l, criteria))
      : basicMatches
  }, [basicMatches, property, priceKind])
  const rawMatches = useMemo(
    () => precise ? allMatches.filter((l) => atBuilding(precise(l))) : allMatches,
    [allMatches, precise],
  )
  const timeline = useMapHistory(!!priceKind, records, rawMatches, property, allMatches)
  const previewCount = (filters: PropertyFilters) => {
    const pool = precise ? basicMatches.filter((l) => atBuilding(precise(l))) : basicMatches
    if (priceKind && timeline.data && timeline.day) {
      const candidates = pool.filter((l) => matchesProperty(l, filters, timeline.day))
      return snapshot(candidates, timeline.data, timeline.day).length
    }
    const seen = new Set<string>()
    for (const l of pool) if (matchesProperty(l, filters)) seen.add(unitKey(l) + '/' + l.kind)
    return seen.size
  }
  const filtered = useMemo(() => {
    if (!priceKind) return perUnit(rawMatches, id)
    return timeline.rows.slice().sort((a, b) => {
      const x = unitPrice(a),
        y = unitPrice(b)
      return x && y && ascending ? x - y : y - x
    })
  }, [priceKind, timeline.rows, ascending, rawMatches, id])
  const current = filtered.find((x) => x.id === id) || filtered[0]
  const hiddenPage = !!pageId && pageRows.length > 0 && !current
  const pinnedItem = filtered.find((l) => l.id === pinned)
  const sidebar = page === 'track' || isMap
  const wanted =
    page === 'track' && (!small || showDetail || modal === 'price' || modal === 'media') ? current : undefined
  const visibleRows = filtered.slice(0, limit)
  const activeRow = isMap ? pinnedItem : current
  // Keep a restored or map-selected listing visible even when it sorts beyond the first page.
  if (activeRow && !visibleRows.includes(activeRow)) {
    visibleRows.pop()
    visibleRows.unshift(activeRow)
  }
  const response = wanted && resolved?.summary === wanted ? resolved : undefined
  // Only explicit detail visits get a permalink. Filtering the list should
  // not fill browser history with a new entry for every keystroke.
  useEffect(() => {
    if (page !== 'track' || !loaded || failed) return
    const url = new URL(window.location.href)
    if (showDetail && current) url.searchParams.set('id', current.pageId)
    else url.searchParams.delete('id')
    if (url.href !== window.location.href) window.history.replaceState(null, '', url)
  }, [page, loaded, failed, showDetail, current?.pageId])
  useEffect(() => {
    if (!wanted || resolved?.summary === wanted) return
    let stale = false
    api('listings/' + wanted.id).then(
      (data) => {
        if (!stale) resolve({ summary: wanted, data: data.id === wanted.id ? data : null })
      },
      () => {
        if (!stale) resolve({ summary: wanted, data: null })
      },
    )
    return () => {
      stale = true
    }
  }, [wanted, resolved?.summary])
  const neighbors = useMemo(
    () =>
      current && page === 'track'
        ? perUnit(
            records.filter(
              (o) =>
                unitKey(o) !== unitKey(current) &&
                (o.buildingId || o.building) === (current.buildingId || current.building) &&
                district(o.address) === district(current.address) &&
                matchesProperty(o, property),
            ),
          )
        : [],
    [records, current, page, property],
  )
  useEffect(() => {
    setLimit(chunkSize)
    if (cardsRef.current) cardsRef.current.scrollTop = 0
  }, [filter, ward, source, query, sort, property, priceKind, ascending, buildingsOnly])
  useEffect(() => {
    if (!isMap) {
      setMapKind(undefined)
      setBuildingsOnly(undefined)
    }
  }, [isMap])
  function switchMapMode(enable: boolean) {
    const preferred = filter === 'sale' || filter === 'rent' ? filter : pinnedItem?.kind
    const initial =
      preferred ?? (rawMatches.length && !rawMatches.some((l) => l.kind === 'sale') ? 'rent' : 'sale')
    setMapKind(enable ? initial : undefined)
    toggleMapFilters(false)
    const quote = pinnedItem && last(pinnedItem.history)
    timeline.setDay(enable && quote?.date.length === 10 ? quote.end || quote.date : '')
    if (!enable) focusMap(null)
  }
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [current?.id, page])
  const go = (p: Page) => {
    if (!sidebar && (p === 'map' || p === 'track')) reload()
    pageTo(p)
    toggle(false)
    show(false)
    focusMap(null)
  }
  function openReview(listing?: Listing, state: 'confirmed' | 'pending' = 'pending') {
    setReviewFilter(listing ? { listing, state } : undefined)
    resetReview((n) => n + 1)
    go('matches')
  }
  async function visitReviewed(target: string) {
    try {
      const listing =
        records.find((row) => row.id === target) || (await fetchSummary()).find((row) => row.id === target)
      if (listing) {
        reset()
        visit(listing)
      } else toast(t('暂时无法打开档案', '物件を表示できません'))
    } catch (error) {
      toast(errors(error, t))
    }
  }
  function visit(l: Listing) {
    if (priceKind && property.maxAge && !matchesProperty(l, property)) {
      setProperty({ ...property, maxAge: '' })
    }
    select(l.id)
    localStorage.setItem('lastListing', l.id)
    pageTo('track')
    show(true)
  }
  const refresh = (l: Listing) => {
    revision.current++
    const summary = summarize(l)
    record((prev) =>
      prev.some((item) => item.id === l.id)
        ? prev.map((o) => (o.id === l.id ? summary : o))
        : [summary, ...prev],
    )
    resolve((prev) => (prev?.summary.id === l.id ? { summary, data: l } : prev))
  }
  const reset = () => {
    setBuildingsOnly(isMap ? false : undefined)
    setProperty(emptyFilters)
    choose('all')
    timeline.setDay('')
    setWard('')
    setSource('')
    search('')
    focusMap(null)
    show(false)
  }
  async function watch(l: Listing) {
    try {
      const updated = await api('listings/' + l.id, 'PATCH', { watch: !l.watch })
      refresh(updated)
      if (!updated.watch && filter === 'watch' && l.id === current?.id) show(false)
      toast(updated.watch ? t('已加入关注', '保存しました') : t('已取消关注', '保存を解除しました'))
    } catch (e) {
      toast(errors(e, t))
    }
  }
  const bookmark = (l: Listing) => (
    <button
      className="icon bookmark"
      aria-pressed={l.watch}
      title={l.watch ? t('取消关注', '保存を解除') : t('关注房源', '物件を保存')}
      onClick={() => watch(l)}
    >
      <Bookmark size={17} fill={l.watch ? 'currentColor' : 'none'} />
    </button>
  )
  const menu = (
    <button
      className="icon hamburger"
      onClick={() => toggle(true)}
      aria-label={t('打开导航', 'メニューを開く')}
    >
      <Menu />
    </button>
  )
  const fees = (l: Listing) => t('万日元', '万円') + (l.kind === 'rent' ? '/月' : '')
  function visitRelated(l: Listing) {
    if (!rawMatches.some((o) => o.id === l.id)) {
      reset()
      if (matchesProperty(l, property)) setProperty(property)
    }
    visit(l)
  }
  function card(l: Listing) {
    const route = selectedRoute(l, property) ?? l
    const count = units.get(unitKey(l))?.filter((item) => item.kind === l.kind).length || 1
    const active = (isMap ? pinnedItem?.id : current?.id) === l.id
    const q = last(l.history)
    const diff = change(l)
    return (
      <div key={l.id} className={'listing-card ' + (active ? 'selected' : '')}>
        <button
          className="listing"
          aria-pressed={active}
          onClick={() => {
            if (isMap && locations.locate(l) && (!priceKind || l.area)) {
              focusMap(l.id)
              select(l.id)
            } else visit(l)
          }}
        >
          <div className="row card-tag">
            <span className={'kind ' + l.kind}>{labels[l.kind]}</span>{' '}
            {route.station && <span className="card-station">{route.station + t('站', '駅')}</span>}{' '}
            {!priceKind && count > 1 ? (
              <span className="unit-tag">
                {count} {t('份挂牌', '件の掲載')}
              </span>
            ) : l.pending ? (
              <span className="unit-tag ask">{t('待核对', '要確認')}</span>
            ) : null}
            <span className="date">{priceKind ? day(q) : q.end || q.date}</span>
          </div>
          <strong>
            {l.building} {l.room && '#' + l.room}
          </strong>
          <div className="muted">
            {[
              l.floor && l.floor + t(' 楼', '階'),
              l.layout,
              l.area && l.area + ' ㎡',
              l.direction && direction(l.direction, lang),
              route.walk != null && t('步行 ' + route.walk + ' 分', '徒歩' + route.walk + '分'),
              ageLabel(l, t, true, priceKind ? timeline.day : undefined),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="row card-price">
            {money(q.yen)}{' '}
            <small>
              {t('万', '万円')}
              {l.kind === 'rent' ? '/月' : ''}
            </small>
            {priceKind && !!l.area && (
              <small className="map-card-rate">
                {priceKind === 'sale'
                  ? fmt(unitPrice(l) / 10000) + t(' 万/㎡', ' 万円/㎡')
                  : fmt(unitPrice(l), 0) + t(' 日元/㎡·月', ' 円/㎡・月')}
              </small>
            )}
            {l.history.length > 1 && (
              <span className={'rate ' + (diff < 0 ? 'down' : diff > 0 ? 'up' : '')}>{delta(diff)}</span>
            )}
          </div>
        </button>
        {bookmark(l)}
        {isMap && (
          <button className="tiny-detail" title={t('打开详情', '詳細を開く')} onClick={() => visit(l)}>
            <ArrowUpRight size={16} />
          </button>
        )}
      </div>
    )
  }
  function details(l: Listing) {
    const q = last(l.history)
    const diff = change(l)
    const unit = l.area ? q.yen / l.area : 0
    const age = ageLabel(l, t, !!l.built)
    const stops = stationDetails(l)
    const photos = l.media.filter((m) => m.kind === 'photo')
    const plans = l.media.filter((m) => m.kind === 'plan')
    const photo = photos[0] || plans[0] || exterior(l)
    const reference = t('楼栋外观参考图', '建物外観の参考写真')
    const source = l.source === 'Manual' ? t('手动录入', '手入力') : l.source
    const saleState = l.saleDetail?.state
    const detailNote =
      saleState === 'archive'
        ? t(
            '原挂牌链接已跳转。楼层、朝向和图片已按中介编号核对。',
            '元の掲載ページは転送されています。階数・向き・画像は仲介会社の物件番号で照合済みです。',
          )
        : saleState === 'missing'
          ? t(
              '原挂牌已无法直接打开，暂不能确认在售状态。',
              '掲載ページを開けないため、販売状況は未確認です。',
            )
          : saleState === 'failed'
            ? t('未能核实原页资料，暂不补入。', '掲載内容を照合できず、詳細の反映を保留しています。')
            : !saleState &&
                l.source === 'SUUMO' &&
                l.kind === 'sale' &&
                l.id.startsWith('suumo-nc-') &&
                (!l.floor || !l.direction)
              ? t(
                  '待采集详情。每日优先核对仍在列表中的已关注房源。',
                  '詳細は未取得です。掲載中のお気に入り物件を優先して確認します。',
                )
              : ''
    const p = point(l)
    const linked = units.get(unitKey(l)) || [l]
    return (
      <div className="detail-body" key={l.id}>
        <button className="back link" onClick={() => show(false)}>
          <ArrowLeft size={16} />
          {t('返回列表', '一覧へ戻る')}
        </button>
        <section className="panel overview">
          <div className="intro">
            <div className="hero-data">
              <div className="row eyebrow">
                <span className={'kind ' + l.kind}>{labels[l.kind]}</span>
                {source}
                {l.url && (
                  <a
                    className="row"
                    href={l.url}
                    rel="noreferrer"
                    target="_blank"
                    title={t('查看原页', '掲載元を見る')}
                  >
                    <ExternalLink size={14} />
                  </a>
                )}
                <ListingId value={l.pageId} />
              </div>
              <h1>
                {l.building} {l.room && '#' + l.room}
              </h1>
              <div className="address row muted">
                {l.address && (
                  <>
                    <MapPin size={14} />
                    {l.address}
                  </>
                )}
                {p && (
                  <button
                    className="link"
                    onClick={() => {
                      go('map')
                      focusMap(l.id)
                    }}
                  >
                    {t('看地图', '地図')}
                    <ChevronRight size={13} />
                  </button>
                )}
              </div>
              <div className="muted recent">
                {t('最后记录的挂牌价', '最終掲載価格')}　{q.end || q.date}
              </div>
              <div className="amount row">
                <b>{money(q.yen)}</b>
                <span>{fees(l)}</span>
                {l.history.length > 1 && (
                  <span className={'delta ' + (diff < 0 ? 'down' : diff > 0 ? 'up' : '')}>{delta(diff)}</span>
                )}
              </div>
              <div className="muted subprice">
                {t('首次', '初回')} {money(l.history[0].yen)} {fees(l)}
                {unit > 0 && (
                  <>
                    　·　
                    {l.kind === 'rent'
                      ? fmt(Math.round(unit)) + t(' 日元/㎡·月', ' 円/㎡・月')
                      : fmt(unit / 10000) + t(' 万日元/㎡', ' 万円/㎡')}
                  </>
                )}
              </div>
            </div>
            <button className={'hero-image ' + (photo ? '' : 'no-photo')} onClick={() => open('media')}>
              {photo ? (
                <img
                  className={!photos.length && plans.length ? 'cover-plan' : undefined}
                  src={photo.url}
                  alt={l.media.length ? l.building : l.building + ' · ' + reference}
                />
              ) : (
                <div className="empty-photo">
                  <Images size={30} />
                  <span>{t('添加本地图片', '画像を追加')}</span>
                </div>
              )}
              <span className="photo-action">
                <Images size={15} />
                {l.media.length
                  ? t('照片 ', '写真 ') + photos.length + ' · ' + t('户型图 ', '間取り ') + plans.length
                  : photo
                    ? reference
                    : t('照片与户型图', '写真・間取り')}
              </span>
            </button>
          </div>
          <div className="facts">
            {[
              [t('面积', '専有面積'), l.area ? l.area + ' ㎡' : '—'],
              ...(l.balconyArea != null ? [[t('阳台面积', 'バルコニー面積'), l.balconyArea + ' ㎡']] : []),
              [t('户型', '間取り'), l.layout || '—'],
              [
                t('楼层', '所在階'),
                l.floor
                  ? l.floor + t(' 楼', '階') + (l.floors ? ' / ' + l.floors + t(' 层', '階') : '')
                  : '—',
              ],
              [t('朝向', '向き'), direction(l.direction, lang)],
              [l.built ? t('建成时间', '築年月') : t('楼龄', '築年数'), l.built || age || '—'],
            ].map(([k, v]) => (
              <div key={k}>
                <span className="muted">{k}</span>
                <strong>{v}</strong>
                {k === t('建成时间', '築年月') && age && <small className="muted">{age}</small>}
                {k === t('楼龄', '築年数') && l.ageAsOf && (
                  <small className="muted">
                    {t('挂牌标注', '掲載情報')} · {l.ageAsOf.slice(0, 7)}
                  </small>
                )}
              </div>
            ))}
          </div>
          {detailNote && (
            <div className="detail-note muted">
              {detailNote}
              {saleState === 'archive' && l.mediaUrl && (
                <a href={l.mediaUrl} rel="noreferrer" target="_blank">
                  {t('查看补充来源', '補足資料を見る')} <ExternalLink size={12} />
                </a>
              )}
            </div>
          )}
          <div className="detail-tools between">
            <div className="detail-stops muted">
              {stops.length === 0 && (
                <span className="row">
                  <TrainFront size={15} />
                  {t('车站未知', '最寄駅不明')}
                </span>
              )}
              {stops.map((r) => {
                const hit =
                  property.stations.includes(r.station) &&
                  (!property.maxWalk || (r.walk != null && r.walk <= +property.maxWalk))
                return (
                  <span key={r.station} className={'row' + (hit ? ' route-hit' : '')}>
                    <TrainFront size={15} />
                    <span>
                      {r.station + t('站', '駅')}
                      {r.walk != null && ' · ' + t('步行 ', '徒歩') + r.walk + t(' 分钟', '分')}
                    </span>
                    {r.line && <small>{r.line}</small>}
                  </span>
                )
              })}
            </div>
            <div className="row">
              <button className="icon-text" onClick={() => watch(l)}>
                <Bookmark size={15} fill={l.watch ? 'currentColor' : 'none'} />
                {l.watch ? labels.watch : t('关注', '保存')}
              </button>
              <button className="primary" onClick={() => open('price')}>
                <Plus size={16} />
                {t('记录价格', '価格を追加')}
              </button>
            </div>
          </div>
        </section>
        {(linked.length > 1 || !!l.pending) && (
          <section className="panel unit-sources">
            {linked.length > 1 && (
              <>
                <div className="between">
                  <h2>{t('同一户的挂牌', '同一住戸の掲載')}</h2>
                  <button className="link" onClick={() => openReview(l, 'confirmed')}>
                    {t('管理合并', '統合を管理')} <ChevronRight size={15} />
                  </button>
                </div>
                <p className="muted">
                  {t(
                    '各平台保留独立报价，选择一条查看它的价格记录。',
                    '掲載元を選択すると、その物件の価格履歴を確認できます。',
                  )}
                </p>
                {linked.map((o) => (
                  <button
                    className="unit-quote"
                    key={o.id}
                    aria-pressed={o.id === l.id}
                    onClick={() => visitRelated(o)}
                  >
                    <span>
                      {o.source} · {labels[o.kind]}
                    </span>
                    <small>{last(o.history).end || last(o.history).date}</small>
                    <b>
                      {money(last(o.history).yen)} {fees(o)}
                    </b>
                  </button>
                ))}
              </>
            )}
            {!!l.pending && (
              <button className="unit-pending" onClick={() => openReview(l)}>
                <GitCompareArrows size={17} />
                {t('核对疑似重复的挂牌', '重複の可能性を確認')} · {l.pending}
                <ChevronRight size={16} />
              </button>
            )}
          </section>
        )}
        <History listing={l} append={() => open('price')} />
        {neighbors.length > 0 && (
          <section className="panel neighbors">
            <h2>{t('同楼其他档案', '同じ建物の記録')}</h2>
            {neighbors.map((o) => (
              <button key={o.id} className="between" onClick={() => visitRelated(o)}>
                <span>
                  {[
                    labels[o.kind],
                    o.floor && o.floor + t(' 楼', '階'),
                    o.room && '#' + o.room,
                    o.layout,
                    o.area && o.area + ' ㎡',
                    o.direction && direction(o.direction, lang),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <b className="row">
                  {money(last(o.history).yen)} {fees(o)} <ChevronRight size={16} />
                </b>
              </button>
            ))}
          </section>
        )}
      </div>
    )
  }
  const app = (
    <div
      className={
        'workspace ' +
        (collapsed ? 'compact ' : '') +
        (mobileNav ? 'menu-open ' : '') +
        (showDetail && page === 'track' ? 'detail-mode ' : '') +
        (isMap ? 'map-mode' : '')
      }
    >
      {mobileNav && (
        <button
          className="scrim"
          onClick={() => toggle(false)}
          aria-label={t('关闭导航', 'メニューを閉じる')}
        />
      )}
      <aside className="rail">
        <div className="brand">
          <img src="/logo.svg" width={36} alt="" />
          <div>
            <b>RE Info</b>
            <small>v{__VERSION__}</small>
          </div>
          <button
            className="collapse icon"
            title={t('收起导航栏', '折りたたむ')}
            onClick={() => {
              collapse(true)
              localStorage.setItem('compact', 'true')
            }}
          >
            <PanelLeftClose size={17} />
          </button>
          <button className="hamburger icon" onClick={() => toggle(false)}>
            <X size={18} />
          </button>
        </div>
        <button
          className="extend nav-item"
          title={t('展开导航栏', '展開する')}
          onClick={() => {
            collapse(false)
            localStorage.setItem('compact', 'false')
          }}
        >
          <PanelLeftOpen size={19} />
        </button>
        <nav>
          {(Object.keys(title) as Page[]).map((key) => (
            <button
              className="nav-item"
              key={key}
              title={title[key]}
              aria-current={key === page ? 'page' : undefined}
              onClick={() => {
                if (key === 'newBuilds') setNewFilter(undefined)
                key === 'matches' ? openReview() : go(key)
              }}
            >
              {createElement(icons[key], { size: 19 })}
              <span>{title[key]}</span>
            </button>
          ))}
        </nav>
        <div className="bottom">
          <button
            className="nav-item"
            title={t('导入资料', 'データ取込')}
            onClick={() => {
              toggle(false)
              open('import')
            }}
          >
            <Import size={18} />
            <span>{t('导入资料', 'データ取込')}</span>
          </button>
          <button
            className="nav-item"
            title={t('数据说明', 'データについて')}
            onClick={() => {
              toggle(false)
              open('about')
            }}
          >
            <BookOpen size={18} />
            <span>{t('数据说明', 'データについて')}</span>
          </button>
          <button
            className="nav-item"
            aria-label={langButton}
            title={langButton}
            onClick={() => changeLang(nextLanguage)}
          >
            <Languages size={19} />
            <span>
              {languages[lang].name}
              <i> / {languages[nextLanguage].name}</i>
            </span>
          </button>
          <div className="status">
            <Database size={17} />
            <span>{t('Mac mini 数据库', 'Mac mini の DB')}</span>
            <i className={failed ? 'off' : ''} />
          </div>
        </div>
      </aside>
      {sidebar && (
        <aside className="collection">
          <div className={'list-head' + (small && priceKind && !mapFiltersOpen ? ' compact-map-head' : '')}>
            <div className="between">
              <div className="row">
                {menu}
                <h1>{title[page]}</h1>
              </div>
              <div className="row">
                {small && priceKind && (
                  <button
                    className="icon-text map-filter-toggle"
                    aria-expanded={mapFiltersOpen}
                    onClick={() => toggleMapFilters(!mapFiltersOpen)}
                  >
                    <SlidersHorizontal size={15} />
                    {mapFiltersOpen ? t('收起', '閉じる') : t('搜索与筛选', '検索・条件')}
                    {!mapFiltersOpen && (ward || source || query || activeFilterCount(property) > 0) && ' •'}
                  </button>
                )}
                <button className="add icon" title={t('添加房源', '物件を追加')} onClick={() => open('add')}>
                  <Plus size={19} />
                </button>
              </div>
            </div>
            <label className="search">
              <Search size={16} />
              <input
                value={query}
                aria-label={t('搜索房源', '物件検索')}
                placeholder={t('搜索编号、楼名、车站或户型', '物件番号・建物名・駅・間取りを検索')}
                onChange={(e) => {
                  search(e.target.value)
                  focusMap(null)
                }}
              />
              {query && (
                <button aria-label={t('清空搜索', '検索をクリア')} onClick={() => search('')}>
                  <X size={15} />
                </button>
              )}
            </label>
            <div className="switch">
              {(Object.keys(labels) as Filter[])
                .filter((k) => !priceKind || k !== 'all')
                .map((k) => (
                  <button
                    key={k}
                    aria-pressed={priceKind && k !== 'watch' ? priceKind === k : filter === k}
                    onClick={() => {
                      if (!priceKind) choose(k)
                      else if (k === 'watch') choose(filter === 'watch' ? priceKind : 'watch')
                      else if (k === 'sale' || k === 'rent') {
                        setMapKind(k)
                        if (filter !== 'watch') choose(k)
                      }
                      focusMap(null)
                    }}
                  >
                    {priceKind && k === 'watch' && <Bookmark size={13} />}
                    {labels[k]}
                  </button>
                ))}
            </div>
            <div className="listing-filters">
              <select
                aria-label={t('行政区', '行政区')}
                value={ward}
                onChange={(e) => {
                  setWard(e.target.value)
                  focusMap(null)
                }}
              >
                <option value="">{t('全部区域', '全地域')}</option>
                {wards.map((w) => (
                  <option value={w} key={w}>
                    {w}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('房源来源', '掲載元')}
                value={source}
                onChange={(e) => {
                  setSource(e.target.value)
                  focusMap(null)
                }}
              >
                <option value="">{t('全部来源', '全掲載元')}</option>
                {sources.map((s) => (
                  <option value={s} key={s}>
                    {s === 'Manual' ? t('手动录入', '手入力') : s}
                  </option>
                ))}
              </select>
            </div>
            <PropertyFilterBar
              value={property}
              availableStations={stations}
              onChange={(v) => {
                setProperty(v)
                focusMap(null)
              }}
              resultCount={previewCount}
            />
            <div className="list-count between muted">
              <span>
                {filtered.length} {t('组房源', '件')}{' '}
                {priceKind
                  ? timeline.day && ' · ' + timeline.day
                  : rawMatches.length > filtered.length && (
                      <>
                        · {rawMatches.length} {t('份挂牌', '掲載')}
                      </>
                    )}
              </span>
              <label className="row">
                <ListFilter size={14} />
                {priceKind ? (
                  <select
                    aria-label={t('单价排序', '単価順')}
                    value={ascending ? 'asc' : 'desc'}
                    onChange={(e) => sortPrices(e.target.value === 'asc')}
                  >
                    <option value="desc">{t('单价从高到低', '単価が高い順')}</option>
                    <option value="asc">{t('单价从低到高', '単価が安い順')}</option>
                  </select>
                ) : (
                  <select
                    aria-label={t('排序', '並べ替え')}
                    value={sort}
                    onChange={(e) => setSort(e.target.value as typeof sort)}
                  >
                    <option value="date">{t('最近记录', '新しい順')}</option>
                    <option value="long">{t('最早记录', '古い順')}</option>
                    <option value="changes">{t('累计降幅', '値下げ率')}</option>
                  </select>
                )}
              </label>
            </div>
          </div>
          <div className="cards" ref={cardsRef}>
            {visibleRows.map(card)}
            {limit < filtered.length && (
              <button className="icon-text more-listings" onClick={() => setLimit((n) => n + chunkSize)}>
                {t('加载更多', 'もっと見る')} · {limit} / {filtered.length}
              </button>
            )}
            {!current && (
              <div className="no-hit">
                {!loaded || (priceKind && !timeline.data && !timeline.error)
                  ? t('读取中…', '読み込み中…')
                  : failed
                    ? t('无法连接 Mac mini', '接続に失敗しました')
                    : hiddenPage
                      ? t('这套房源被当前筛选条件隐藏。', 'この物件は現在の絞り込み条件に合いません。')
                      : t('没有符合条件的档案', '該当する物件はありません')}
                <button
                  className="link"
                  onClick={
                    failed
                      ? reload
                      : () => {
                          reset()
                          if (hiddenPage) search(pageId)
                        }
                  }
                >
                  {failed
                    ? t('重试', '再試行')
                    : hiddenPage
                      ? t('清除其他条件并查看', '他の条件を解除して表示')
                      : t('显示全部', 'すべて表示')}
                </button>
              </div>
            )}
          </div>
        </aside>
      )}
      <main className={sidebar ? (isMap ? 'map-page' : 'detail') : 'wide-page'} ref={mainRef}>
        {!sidebar && (
          <div className="wide-title row">
            {menu}
            <h1>{title[page]}</h1>
          </div>
        )}
        <Suspense fallback={<div className="no-hit">{t('读取中…', '読み込み中…')}</div>}>
          {page === 'track' ? (
            current ? (
              response?.data ? (
                details(response.data)
              ) : (
                <div className="no-hit">
                  <button className="back link" onClick={() => show(false)}>
                    <ArrowLeft size={16} />
                    {t('返回列表', '一覧へ戻る')}
                  </button>
                  {response?.data === null ? (
                    <>
                      {t('无法读取这份档案', '物件データを取得できませんでした')}
                      <button className="link" onClick={() => resolve(undefined)}>
                        {t('重试', '再試行')}
                      </button>
                    </>
                  ) : (
                    t('读取中…', '読み込み中…')
                  )}
                </div>
              )
            ) : (
              <div className="no-hit">
                <House size={26} />
                {loaded ? t('选择或添加房源', '物件を選択・登録') : t('读取中…', '読み込み中…')}
                <button className="link" onClick={reset}>
                  {t('返回全部', '一覧へ')}
                </button>
              </div>
            )
          ) : isMap ? (
            <MapView
              locations={locations}
              buildingsOnly={buildingsOnly}
              setBuildingsOnly={setBuildingsOnly}
              priceKind={priceKind}
              candidates={rawMatches}
              timeline={timeline}
              switchMode={switchMapMode}
              filters={property}
              listings={filtered}
              selected={pinnedItem}
              onSelect={focusMap}
              onDetail={visit}
            />
          ) : page === 'newBuilds' ? (
            <NewCondos initial={newFilter} />
          ) : page === 'matches' ? (
            <Matches key={reviewKey} changed={reload} visit={visitReviewed} initial={reviewFilter} />
          ) : page === 'market' ? (
            <Market />
          ) : page === 'references' ? (
            <References />
          ) : page === 'collection' ? (
            <Collection
              view={(area, site, kind) => {
                if (kind === 'house' || kind === 'condo') {
                  setNewFilter({ ward: area === '港区' ? 'minato' : 'shinagawa', type: kind })
                  go('newBuilds')
                  return
                }
                setProperty(emptyFilters)
                search('')
                select('')
                setSort('date')
                setWard(area)
                setSource(site)
                choose(kind)
                go('track')
              }}
            />
          ) : (
            <Compare />
          )}
        </Suspense>
      </main>
      {modal && (
        <Dialogs
          modal={modal}
          close={() => open(null)}
          listing={response?.data || undefined}
          reload={fetchSummary}
          update={refresh}
          toast={toast}
          visit={(l) => {
            reset()
            visit(l)
          }}
        />
      )}
      {notice && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
    </div>
  )
  return <CopyNotice.Provider value={toast}>{app}</CopyNotice.Provider>
}
function Root() {
  const [lang, set] = useState<Language>(savedLanguage)
  return (
    <Locale.Provider value={lang}>
      <App
        changeLang={(l) => {
          set(l)
          localStorage.setItem('locale', l)
        }}
      />
    </Locale.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<Root />)
