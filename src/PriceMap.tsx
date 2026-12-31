import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, LocateFixed, Minus, Plus, RotateCw, X, View } from 'lucide-react'
import { Map as GLMap, LngLatBounds, type GeoJSONSource, type MapMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useI18n, type Text } from './i18n'
import { day, fmt, money } from './utils'
import { atBuilding, locationLabel, type Locate } from './locations'
import { LocationLabel, PropertyCoordinates } from './LocationLabel'
import { MapSearch } from './MapSearch'
import type { Listing } from './types'
import type { MapHistory } from './use-map-history'
import { districts, type MapCamera } from './map-base'
import { columns, detailZoom, priceStyle } from './map-columns'
import {
  buildingKey,
  positionKey,
  priceDomain,
  priceLocations,
  unitPrice,
  type PriceLocation,
  type PriceRange,
  type PriceBuilding,
} from './map-prices'
import { MapTimeline } from './MapTimeline'
import './price-map.css'

type Props = {
  buildingsOnly: boolean
  locate: Locate
  camera: MapCamera
  kind: Listing['kind']
  candidates: Listing[]
  timeline: MapHistory
  selected?: Listing
  onSelect: (id: string | null) => void
  onDetail: (l: Listing) => void
}
const pitch = 48
const bearing = -24
function fit(map: GLMap, bounds: LngLatBounds) {
  if (bounds.isEmpty()) return
  const { clientWidth: w, clientHeight: h } = map.getContainer()
  const edge = Math.min(w * 0.12, 66)
  const camera = map.cameraForBounds(bounds, {
    padding: { left: edge, right: edge, top: Math.min(h * 0.21, 125), bottom: Math.min(h * 0.21, 125) },
    bearing,
    maxZoom: 15.5,
  })
  if (camera) map.easeTo({ ...camera, pitch, bearing, duration: 0, offset: [0, h * 0.035] })
}

function rangeText(range: PriceRange, kind: Listing['kind']) {
  const show = (p: number) => (kind === 'sale' ? fmt(p / 10000) : fmt(p, 0))
  const low = show(range.min),
    high = show(range.max)
  return low === high ? low : low + ' – ' + high
}
function locationName(loc: PriceLocation, t: Text) {
  return loc.buildings.size === 1
    ? loc.buildings.values().next().value!.name
    : loc.point.reference || districts.get(loc.key) || t('同一定位点', '同じ地点')
}

type Choice = { key: string; building?: string }
type Label = { location: PriceLocation; x: number; y: number }

// Direct labels help with sparse historical dates. Avoid covering a dense
// neighbourhood in text. Its full ranges are still available on hover or tap.
function priceLabels(map: GLMap, locations: Map<string, PriceLocation>) {
  const items: Label[] = []
  const { clientWidth: width, clientHeight: height } = map.getContainer()
  for (const location of locations.values()) {
    const { x, y } = map.project([location.point.lng, location.point.lat])
    if (x < 0 || x > width || y < 0 || y > height - (width <= 720 ? 200 : 158)) continue
    items.push({ location, x: Math.min(width - 77, Math.max(77, x)), y: y + 15 })
    if (items.length > 6) return []
  }
  return items.filter(
    (item, i) => !items.slice(0, i).some((p) => Math.abs(p.x - item.x) < 155 && Math.abs(p.y - item.y) < 52),
  )
}

function PricePopup({
  location,
  locate,
  building,
  kind,
  unit,
  choose,
  onDetail,
}: {
  location: PriceLocation
  locate: Locate
  building?: PriceBuilding
  kind: Listing['kind']
  unit: string
  choose: (choice?: Choice) => void
  onDetail: Props['onDetail']
}) {
  const { t } = useI18n()
  const back = location.buildings.size > 1 && !!building
  const name = building?.name || locationName(location, t)
  const items = building?.items
  const position = (items && locate(items[0])) || location.point
  const reference = position.reference || districts.get(location.key)
  const ranges = !building && [...location.buildings.values()].sort((a, b) => b.max - a.max)
  return (
    <section className="map-pop price-pop" data-approximate={!atBuilding(position)} aria-label={name}>
      <div className="price-heading">
        {back && (
          <button
            className="icon"
            title={t('返回同点房源', '同じ地点の物件一覧へ')}
            onClick={() => choose({ key: location.key })}
          >
            <ChevronLeft size={18} />
          </button>
        )}
        {!atBuilding(position) && <span className="price-approx">{t('近似', '概算')}</span>}
        <h2 title={name}>{name}</h2>
        <button className="icon" title={t('关闭', '閉じる')} onClick={() => choose()}>
          <X size={17} />
        </button>
      </div>
      <div className="price-summary">
        <strong>{rangeText(building ?? location, kind)}</strong> {unit}
      </div>
      <div className="muted price-caption">
        {reference && name !== reference && reference + ' · '}
        <LocationLabel point={position} shared={!building} />
        {' · '}
        {items?.length ?? location.count}
        {t(' 户', ' 戸')}
      </div>
      <PropertyCoordinates point={position} />
      {items?.[0] && <MapSearch listing={items[0]} />}
      <div className="location-items" key={building?.key ?? location.key}>
        {ranges &&
          ranges.map((b) => (
            <button
              className="price-entry"
              key={b.key}
              onClick={() => choose({ key: location.key, building: b.key })}
            >
              <span>
                <span className="price-entry-title">{b.name}</span>
                <span className="price-sub">
                  <span className="mini-column">
                    <i style={{ width: (b.min / location.max) * 100 + '%' }} />
                    <i style={{ width: ((b.max - b.min) / location.max) * 100 + '%' }} />
                  </span>
                  {b.items.length}
                  {t(' 户', ' 戸')}
                </span>
              </span>
              <b>{rangeText(b, kind)}</b>
              <ChevronRight size={15} />
            </button>
          ))}
        {items?.map((l) => {
          const q = l.history[0]
          return (
            <button className="price-entry" key={l.id} onClick={() => onDetail(l)}>
              <span>
                <span className="price-entry-title">
                  {[l.floor && l.floor + t(' 楼', '階'), l.room && '#' + l.room, l.layout, l.area + ' ㎡']
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="price-sub">
                  {day(q)} · {l.source === 'Manual' ? t('手动录入', '手入力') : l.source}
                </span>
              </span>
              <span className="price-totals">
                <b>{rangeText({ min: unitPrice(l), max: unitPrice(l) }, kind)}</b>
                <small>
                  {money(q.yen)} {t('万', '万円')}
                  {kind === 'rent' && '/月'}
                </small>
              </span>
              <ChevronRight size={15} />
            </button>
          )
        })}
      </div>
    </section>
  )
}

export default function PriceMap({
  camera,
  buildingsOnly,
  locate,
  kind,
  candidates,
  timeline,
  selected,
  onSelect,
  onDetail,
}: Props) {
  const { t } = useI18n()
  const host = useRef<HTMLDivElement>(null)
  const previousMode = useRef(buildingsOnly)
  const lastKind = useRef<Listing['kind']>(undefined)
  const focused = useRef<string | undefined>(undefined)
  const [map, ready] = useState<GLMap>()
  const [unavailable, webglError] = useState(false)
  const [offline, tileError] = useState(false)
  const [open, setOpen] = useState<Choice>()
  const [hover, setHover] = useState<Choice & { x: number; y: number }>()
  const [labels, setLabels] = useState<Label[]>([])
  const { rows, data, days, error } = timeline
  const unit = kind === 'sale' ? t('万日元/㎡', '万円/㎡') : t('日元/㎡·月', '円/㎡・月')
  const domain = useMemo(() => {
    const { points, peak, locationCount } = priceDomain(data ? candidates : [], data ?? {}, locate)
    const bounds = new LngLatBounds()
    for (const p of points.values()) bounds.extend([p.lng, p.lat])
    return { points, peak, bounds, locationCount }
  }, [candidates, data, locate])
  const { locations, count, months, noArea, unlocated, approximate } = useMemo(
    () => priceLocations(rows, domain.points),
    [rows, domain],
  )
  const pin = selected && domain.points.get(selected.id)
  const active = pin ? locations.get(positionKey(pin)) : open && locations.get(open.key)
  const building =
    active &&
    (active.buildings.size === 1
      ? active.buildings.values().next().value
      : active.buildings.get(selected ? buildingKey(selected, pin) : open?.building || ''))
  const target = hover && locations.get(hover.key)

  useEffect(() => {
    let instance: GLMap
    try {
      instance = new GLMap({
        container: host.current!,
        style: priceStyle(),
        center: [139.732, 35.635],
        zoom: 12,
        minZoom: 7,
        maxZoom: 18,
        pitch,
        minPitch: 25,
        maxPitch: 63,
        bearing,
        attributionControl: { compact: false },
        renderWorldCopies: false,
        canvasContextAttributes: { antialias: true },
      })
    } catch {
      webglError(true)
      return
    }
    // Reduce perspective distortion so distant prices remain comparable.
    instance.setVerticalFieldOfView(18)
    instance.on('style.load', () => ready(instance))
    instance.on('error', (e) => {
      if ('sourceId' in e && e.sourceId === 'gsi') tileError(true)
    })
    instance.on('sourcedata', (e) => {
      if (e.sourceId === 'gsi' && e.tile?.state === 'loaded') tileError(false)
    })
    const resize = new ResizeObserver(() => instance.resize())
    resize.observe(host.current!)
    return () => {
      if (lastKind.current) {
        const { lat, lng } = instance.getCenter()
        camera.current = { lat, lng, zoom: instance.getZoom() }
      }
      resize.disconnect()
      instance.remove()
    }
  }, [])
  useEffect(() => {
    if (!map || !data) return
    const toggled = previousMode.current !== buildingsOnly
    previousMode.current = buildingsOnly
    if (camera.current) {
      const { lat, lng, zoom } = camera.current
      camera.current = null
      map.jumpTo({ center: [lng, lat], zoom })
    } else if (!domain.bounds.isEmpty()) {
      const preserveView = lastKind.current && (toggled || lastKind.current !== kind)
      if (!preserveView || !map.getBounds().intersects(domain.bounds)) fit(map, domain.bounds)
    }
    lastKind.current = kind
    setOpen(undefined)
    setHover(undefined)
  }, [map, domain.bounds, data, kind, camera, buildingsOnly])
  useEffect(() => {
    if (!selected) {
      focused.current = undefined
      return
    }
    if (!map || !pin || focused.current === selected.id) return
    focused.current = selected.id
    setOpen(undefined)
    map.easeTo({
      center: [pin.lng, pin.lat],
      zoom: Math.max(map.getZoom(), detailZoom),
      offset: [0, -map.getContainer().clientHeight * 0.11],
      duration: 380,
    })
  }, [map, pin, selected?.id])
  useEffect(() => {
    if (!map) return
    const source = map.getSource<GeoJSONSource>('prices')!
    const update = () => {
      const zoom = map.getZoom()
      const close = zoom >= detailZoom
      const { clientHeight: height, clientWidth: width } = map.getContainer()
      // Avoid sending thousands of off-screen columns to the GeoJSON worker.
      const visible = close
        ? new Map(
            [...locations].filter(([, l]) => {
              const { x, y } = map.project([l.point.lng, l.point.lat])
              return x > -220 && x < width + 220 && y > -220 && y < height + 450
            }),
          )
        : locations
      source.setData(columns(visible, domain.peak, zoom, height, active, domain.locationCount))
      setLabels(map.isMoving() ? [] : priceLabels(map, visible))
    }
    update()
    map.on('moveend', update)
    return () => {
      map.off('moveend', update)
    }
  }, [map, locations, domain, active])
  useEffect(() => {
    if (!map) return
    const hit = (e: MapMouseEvent): Choice | undefined => {
      const { x, y } = e.point
      const layers = ['columns']
      const feature =
        map.queryRenderedFeatures(e.point, { layers })[0] ??
        map.queryRenderedFeatures(
          [
            [x - 3, y - 3],
            [x + 3, y + 3],
          ],
          { layers },
        )[0]
      if (feature) return { key: feature.properties.key }
    }
    const leave = () => {
      setHover(undefined)
      map.getCanvas().style.cursor = ''
    }
    const move = (e: MapMouseEvent) => {
      if (map.isMoving()) return
      const choice = hit(e)
      if (!choice) return leave()
      map.getCanvas().style.cursor = 'pointer'
      setHover({ ...choice, x: e.point.x, y: e.point.y })
    }
    const click = (e: MapMouseEvent) => {
      leave()
      onSelect(null)
      setOpen(hit(e))
    }
    map.on('click', click)
    map.on('mousemove', move)
    map.on('mouseout', leave)
    const hide = () => {
      leave()
      setLabels([])
    }
    map.on('movestart', hide)
    return () => {
      map.off('click', click)
      map.off('mousemove', move)
      map.off('mouseout', leave)
      map.off('movestart', hide)
    }
  }, [map, onSelect])
  const choose = (next?: Choice) => {
    onSelect(null)
    setOpen(next)
  }

  const message = unavailable
    ? t('无法启动 WebGL，请使用 2D 地图。', 'WebGL を起動できません。2D 地図をご利用ください。')
    : error
      ? t('无法读取历史报价。', '掲載履歴を取得できません。')
      : !data || !map
        ? t('加载 3D 地图…', '3D 地図を読み込み中…')
        : !days.length
          ? t('当前筛选条件下没有报价。', 'この条件の価格記録はありません。')
          : !rows.length && timeline.hidden > 0
            ? t(
                '暂无楼栋定位，取消“只看楼栋”可查看近似位置。',
                '建物の位置は未確定です。「建物のみ」を解除すると概算位置を表示します。',
              )
            : !rows.length
              ? t('这一天没有报价记录', 'この日の価格記録はありません')
              : !count
                ? t('这些房源缺少面积或位置。', '面積または位置情報がありません。')
                : ''
  return (
    <div className="price-map">
      <div ref={host} className="map-host" />
      {labels.map(({ location, x, y }) => {
        const name = locationName(location, t)
        // Reserve the end for a wing or house number, even on narrow labels.
        const chars = Array.from(name)
        return (
          <button
            key={location.key}
            className="price-label"
            title={name}
            data-approximate={!atBuilding(location.point)}
            style={{ left: x, top: y }}
            onClick={() => choose({ key: location.key })}
          >
            <span>
              {!atBuilding(location.point) && t('近似 · ', '概算 · ')}
              <span>{chars.slice(0, -4).join('')}</span>
              {chars.slice(-4).join('')}
            </span>
            <b>{rangeText(location, kind)}</b>
          </button>
        )
      })}
      {!unavailable && (
        <>
          <div
            className="map-key price-key"
            data-approximate={approximate > 0 && approximate === locations.size}
          >
            <div className="row">
              <b>{kind === 'sale' ? t('出售单价', '売買単価') : t('月租单价', '月額賃料')}</b>
              <span>{unit}</span>
            </div>
            <div className="price-legend">
              <i />
              {t('至最低价', '最低値まで')}
              <i />
              {t('至最高价', '最高値まで')}
            </div>
            <div className="muted">
              {count}
              {t(' 户', ' 戸')} · {locations.size}
              {t(' 处', ' 地点')}
            </div>
            {buildingsOnly && timeline.hidden > 0 && (
              <div className="muted">
                {t(
                  '另有 ' + timeline.hidden + ' 户未定位到楼栋',
                  '建物未特定の ' + timeline.hidden + ' 戸を除外',
                )}
              </div>
            )}
            {approximate > 0 && (
              <div className="muted approximate-key">
                <i />
                {t('含 ' + approximate + ' 处近似位置', 'うち概算位置 ' + approximate + ' 地点')}
                {t(' · 点柱看明细', ' · 柱で詳細を表示')}
              </div>
            )}
            {months > 0 && (
              <div className="muted">
                {t('含月度记录 ', '月単位の記録 ')}
                {months}
                {t(' 户', ' 戸')}
              </div>
            )}
            {!!(noArea || unlocated) && (
              <div className="muted">
                {noArea > 0 && t('缺面积 ', '面積不明 ') + noArea + ' '}
                {unlocated > 0 && t('未定位 ', '位置不明 ') + unlocated}
              </div>
            )}
          </div>
          <div className="map-controls">
            <button
              title={t('全部范围', '全体表示')}
              onClick={() => {
                choose()
                if (map) fit(map, domain.bounds)
              }}
            >
              <LocateFixed size={18} />
            </button>
            <button title={t('放大', '拡大')} onClick={() => map?.zoomIn()}>
              <Plus size={18} />
            </button>
            <button title={t('缩小', '縮小')} onClick={() => map?.zoomOut()}>
              <Minus size={18} />
            </button>
            <button title={t('旋转视角', '地図を回転')} onClick={() => map?.rotateTo(map.getBearing() + 45)}>
              <RotateCw size={17} />
            </button>
            <button
              title={t('切换俯视角度', '傾きを変更')}
              onClick={() =>
                map?.easeTo({
                  pitch: map.getPitch() > 55 ? 30 : map.getPitch() > 40 ? 60 : pitch,
                })
              }
            >
              <View size={18} />
            </button>
          </div>
          {!!days.length && <MapTimeline {...timeline} />}
        </>
      )}
      {message && (
        <div className="price-message" role="status">
          {message}
          {error && (
            <button className="link" onClick={timeline.retry}>
              {t('重试', '再試行')}
            </button>
          )}
          {data && !rows.length && !timeline.hidden && days.length > 0 && (
            <button className="link" onClick={() => timeline.setDay('')}>
              {t('查看最新记录', '最新の記録を表示')}
            </button>
          )}
        </div>
      )}
      {offline && !unavailable && (
        <span className="offline">{t('底图加载失败，请检查网络。', '背景地図を読み込めません。')}</span>
      )}
      {target && hover && (
        <div
          className="price-tip"
          style={{
            left: hover.x,
            top: hover.y,
            transform:
              'translate(' +
              (hover.x > host.current!.clientWidth - 220 ? 'calc(-100% - 10px)' : '12px') +
              ', ' +
              (hover.y < 95 ? '10px' : 'calc(-100% - 12px)') +
              ')',
          }}
        >
          <div>{locationName(target, t)}</div>
          <b>
            {rangeText(target, kind)} {unit}
          </b>
          <div>
            {locationLabel(target.point, t, target.buildings.size > 1)} · {target.count}
            {t(' 户', ' 戸')}
          </div>
        </div>
      )}
      {active && !unavailable && (
        <PricePopup
          location={active}
          locate={locate}
          building={building}
          kind={kind}
          unit={unit}
          choose={choose}
          onDetail={onDetail}
        />
      )}
    </div>
  )
}
