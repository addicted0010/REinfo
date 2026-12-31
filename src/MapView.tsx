import { selectedRoute } from './transit'
import type { PropertyFilters } from './property-filters'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  Box,
  MapPinPen,
  Map as FlatMap,
  LocateFixed,
  Minus,
  Plus,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { useI18n, ageLabel, type Text } from './i18n'
import { last, money } from './utils'
import { atBuilding, type Point, type Locate } from './locations'
import { LocationLabel, PropertyCoordinates } from './LocationLabel'
import { MapSearch } from './MapSearch'
import type { useLocations } from './use-locations'
import type { Listing } from './types'
import { attribution, districts, tileUrl, type MapCamera } from './map-base'
import { buildingKey } from './map-prices'
import type { MapHistory } from './use-map-history'
import { PinEditor } from './PinEditor'
import './map-extra.css'

interface Props {
  locate: Locate
  filters: PropertyFilters
  listings: Listing[]
  selected?: Listing
  onSelect: (id: string | null) => void
  onDetail: (l: Listing) => void
}

type Group = {
  pos: L.LatLng
  point: Point
  location: string
  buildings: Map<string, string>
  items: Listing[]
  sale: number
  rent: number
}
function ranges(listings: Listing[], locate: Locate) {
  const groups = new Map<string, Group>()
  const counts = new Map<string, number>()
  let count = 0,
    approximate = 0
  for (const l of listings) {
    const p = locate(l)
    if (!p) continue
    const key = [p.lat, p.lng].join()
    let group = groups.get(key)
    if (!group) {
      group = {
        pos: L.latLng(p.lat, p.lng),
        point: p,
        location: p.reference || districts.get(key) || '',
        buildings: new Map(),
        items: [],
        sale: 0,
        rent: 0,
      }
      groups.set(key, group)
      if (!atBuilding(p)) approximate++
    } else if (atBuilding(group.point) && !atBuilding(p)) {
      group.point = p
      approximate++
    }
    group.items.push(l)
    group.buildings.set(buildingKey(l, p), l.building)
    group[l.kind] = Math.min(group[l.kind] || Infinity, last(l.history).yen)
    const ward = l.address.match(/^(?:東京都)?(品川区|港区)/)?.[1]
    if (ward) counts.set(ward, (counts.get(ward) ?? 0) + 1)
    count++
  }
  return { groups: Array.from(groups.values()), counts, count, approximate }
}

function fit(map: L.Map, groups: Group[]) {
  if (!groups.length) map.setView([35.618, 139.722], 14)
  else
    map.fitBounds(L.latLngBounds(groups.map((g) => g.pos)), {
      paddingTopLeft: [64, 100],
      paddingBottomRight: [64, 70],
      maxZoom: 17,
      animate: false,
    })
}

function priceLabel(g: Group, t: Text) {
  if (g.items.length === 1) {
    const l = g.items[0]
    return money(g[l.kind]) + t(' 万', '万円') + (l.kind === 'rent' ? '/月' : '')
  }
  const labels = []
  if (g.sale) labels.push(t('售 ', '売 ') + money(g.sale) + t('万起', '万円〜'))
  if (g.rent) labels.push(t('租 ', '賃 ') + money(g.rent) + t('万/月起', '万円/月〜'))
  return labels.join('\n')
}

// Only render visible locations. Never spread one district's listings into fictitious building coordinates.
function clustersFor(map: L.Map, groups: Group[], selected?: Group) {
  const clusters: { anchor: L.Point; locations: Group[]; count: number }[] = []
  const bounds = map.getBounds().pad(0.25)
  const detailed = map.getZoom() >= 18.5
  const viewport = groups.filter((g) => bounds.contains(g.pos))
  if (selected && viewport.includes(selected)) {
    viewport.splice(viewport.indexOf(selected), 1)
    viewport.unshift(selected)
  }
  for (const group of viewport) {
    const pos = map.latLngToLayerPoint(group.pos)
    const near =
      !detailed &&
      clusters.find((c) => Math.abs(pos.x - c.anchor.x) < 121 && Math.abs(pos.y - c.anchor.y) < 57)
    if (near) {
      near.locations.push(group)
      near.count += group.items.length
    } else clusters.push({ anchor: pos, locations: [group], count: group.items.length })
  }
  return clusters
}

const pageSize = 16
function LocationPopup({
  filters,
  group,
  edit,
  locate,
  selected,
  onSelect,
  onDetail,
}: Pick<Props, 'onDetail' | 'onSelect' | 'filters' | 'locate'> & {
  group: Group
  selected: Listing
  edit: (l: Listing) => void
}) {
  const { t } = useI18n()
  const [building, choose] = useState('')
  const [index, move] = useState(0)
  const many = group.buildings.size > 1
  const filtered = useMemo(() => {
    const rows = building
      ? group.items.filter((item) => buildingKey(item, locate(item)) === building)
      : group.items
    if (!rows.includes(selected) || rows[0] === selected) return rows
    return [selected, ...rows.filter((l) => l !== selected)]
  }, [group, selected, building, locate])
  const pages = Math.ceil(filtered.length / pageSize)
  const page = Math.min(index, Math.max(0, pages - 1))
  const position = many && !building ? group.point : locate(filtered[0] ?? selected) ?? group.point
  const heading = many ? group.location || t('同一位置', '同じ地点') : selected.building
  return (
    <section className="map-pop panel location-pop" aria-label={heading}>
      <div className="location-title">
        <h2>{heading}</h2>
        <button className="icon" title={t('关闭', '閉じる')} onClick={() => onSelect(null)}>
          <X size={16} />
        </button>
      </div>
      <div className="muted location-caption">
        {!many &&
          (position.reference || selected.address) &&
          (position.reference || selected.address) + ' · '}
        <LocationLabel point={position} shared={many && !building} />
        {' · '}
        {filtered.length}
        {t(' 份档案', '件')}
      </div>
      <PropertyCoordinates point={position} />
      {(many || pages > 1) && (
        <div className="location-pickers">
          {many && (
            <select
              value={building}
              aria-label={t('筛选楼栋', '建物で絞り込む')}
              onChange={(e) => {
                choose(e.target.value)
                move(0)
              }}
            >
              <option value="">
                {t('全部楼名', '全建物')} ({group.buildings.size})
              </option>
              {Array.from(group.buildings, ([key, name]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {pages > 1 && (
            <div className="location-pager">
              <button
                className="icon"
                disabled={page === 0}
                title={t('上一页', '前のページ')}
                onClick={() => move(page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              {page + 1} / {pages}
              <button
                className="icon"
                disabled={page === pages - 1}
                title={t('下一页', '次のページ')}
                onClick={() => move(page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      )}
      {(!many || building) && filtered[0] && <MapSearch listing={filtered[0]} />}
      <div className="location-items" key={building + '-' + page}>
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map((l) => {
          const q = last(l.history)
          const age = ageLabel(l, t)
          const { station, walk } = selectedRoute(l, filters) ?? l
          return (
            <div className="location-row" key={l.id}>
              <button className="popup-row" onClick={() => onDetail(l)}>
                {many && <strong>{l.building}</strong>}
                <span className="location-facts">
                  <span>
                    {l.kind === 'sale' ? t('出售', '売買') : t('出租', '賃貸')}　
                    {l.floor && l.floor + t('楼', '階')} {l.room && '#' + l.room} {l.layout}{' '}
                    {l.area && l.area + ' ㎡'}
                    {(station || walk != null || age) && (
                      <small>
                        {[
                          station && station + t('站', '駅'),
                          walk != null && t('步行 ' + walk + ' 分钟', '徒歩' + walk + '分'),
                          age,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                    <small>
                      {q.end || q.date} · {l.source === 'Manual' ? t('手动录入', '手入力') : l.source}
                    </small>
                  </span>
                  <b className="row">
                    {money(q.yen)} {t('万', '万円')}
                    {l.kind === 'rent' ? '/月' : ''}
                    <ChevronRight size={16} />
                  </b>
                </span>
              </button>
              {l.lat == null && (
                <button className="edit-pin icon" title={t('校正位置', '位置を修正')} onClick={() => edit(l)}>
                  <MapPinPen size={17} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

const PriceMap = lazy(() => import('./PriceMap'))

type MapProps = Omit<Props, 'locate'> & {
  locations: ReturnType<typeof useLocations>
  buildingsOnly: boolean
  setBuildingsOnly: (enabled: boolean) => void
  priceKind?: Listing['kind']
  candidates: Listing[]
  timeline: MapHistory
  switchMode: (enabled: boolean) => void
}

export default function MapView({
  priceKind,
  switchMode,
  candidates,
  timeline,
  locations,
  buildingsOnly,
  setBuildingsOnly,
  ...props
}: MapProps) {
  const { t } = useI18n()
  const camera: MapCamera = useRef(null)
  if (locations.loading)
    return <div className="no-hit">{t('加载楼栋与门牌…', '建物と住所を読み込み中…')}</div>
  return (
    <>
      <div className="map-modes switch" role="group" aria-label={t('地图模式', '地図モード')}>
        <button aria-pressed={!priceKind} onClick={() => priceKind && switchMode(false)}>
          <FlatMap size={16} />
          {t('2D 地图', '2D 地図')}
        </button>
        <button aria-pressed={!!priceKind} onClick={() => !priceKind && switchMode(true)}>
          <Box size={16} />
          {t('3D 单价', '3D 単価')}
        </button>
        <label
          className="building-filter"
          title={t('只显示匹配到楼栋或手动定位的房源', '建物を照合できた物件と手入力の地点のみ表示')}
        >
          <input
            type="checkbox"
            checked={buildingsOnly}
            onChange={(e) => {
              props.onSelect(null)
              setBuildingsOnly(e.target.checked)
            }}
          />
          {t('只看楼栋', '建物のみ')}
        </label>
      </div>
      {locations.failed && (
        <button className="offline" onClick={locations.retry}>
          {t('楼栋与门牌数据加载失败，点此重试', '建物・住所データの取得に失敗しました。再試行')}
        </button>
      )}
      {priceKind ? (
        <Suspense fallback={<div className="no-hit">{t('加载 3D 地图…', '3D 地図を読み込み中…')}</div>}>
          <PriceMap
            {...props}
            buildingsOnly={buildingsOnly}
            locate={locations.locate}
            camera={camera}
            kind={priceKind}
            candidates={candidates}
            timeline={timeline}
          />
        </Suspense>
      ) : (
        <StandardMap
          {...props}
          buildingsOnly={buildingsOnly}
          adjust={locations.adjust}
          locate={locations.locate}
          camera={camera}
        />
      )}
    </>
  )
}

function StandardMap({
  filters,
  adjust,
  buildingsOnly,
  locate,
  listings,
  selected,
  onSelect,
  onDetail,
  camera,
}: Props & { camera: MapCamera; buildingsOnly: boolean; adjust: ReturnType<typeof useLocations>['adjust'] }) {
  const { t, lang } = useI18n()
  const host = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const previousMode = useRef(buildingsOnly)
  const automatic = useRef<{ center: L.LatLng; zoom: number }>(null)
  const [editing, setEditing] = useState<string>()
  const adjusting = !!editing && editing === selected?.id
  const [offline, setOffline] = useState(false)
  const { groups, counts, count, approximate } = useMemo(() => ranges(listings, locate), [listings, locate])
  const signature = groups
    .map((g) => g.pos.toString())
    .sort()
    .join()
  const selectedGroup = selected ? groups.find((g) => g.items.includes(selected)) : undefined
  useEffect(() => {
    const map = L.map(host.current!, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 8,
      maxZoom: 19,
      zoomSnap: 0.5,
    })
    mapRef.current = map
    L.control.attribution({ prefix: false, position: 'bottomright' }).addTo(map)
    let ok = 0,
      failed = 0
    const tiles = L.tileLayer(tileUrl, {
      attribution,
      maxNativeZoom: 18,
      maxZoom: 19,
      updateWhenIdle: true,
    })
    tiles.on('loading', () => {
      ok = 0
      failed = 0
    })
    tiles.on('tileload', () => {
      ok++
      setOffline(false)
    })
    tiles.on('tileerror', () => {
      failed++
      if (failed > 2 && !ok) setOffline(true)
    })
    tiles.on('load', () => {
      if (failed > 0 && !ok) setOffline(true)
    })
    tiles.addTo(map)
    const resize = new ResizeObserver(() => {
      map.invalidateSize({ pan: false })
    })
    resize.observe(host.current!)
    return () => {
      const center = map.getCenter()
      if (!automatic.current?.center.equals(center) || automatic.current.zoom !== map.getZoom()) {
        camera.current = { lat: center.lat, lng: center.lng, zoom: map.getZoom() - 1 }
      }
      resize.disconnect()
      tiles.off()
      map.remove()
      mapRef.current = null
    }
  }, [])
  useEffect(() => {
    const map = mapRef.current!
    const toggled = previousMode.current !== buildingsOnly
    previousMode.current = buildingsOnly
    if (toggled && map.getZoom() != null) {
      const bounds = map.getBounds()
      if (!groups.length || groups.some((g) => bounds.contains(g.pos))) return
    }
    if (camera.current) {
      const { lat, lng, zoom } = camera.current
      map.setView([lat, lng], zoom + 1)
      camera.current = null
    } else {
      fit(map, groups)
      automatic.current = { center: map.getCenter(), zoom: map.getZoom() }
    }
  }, [signature, buildingsOnly])
  useEffect(() => {
    const map = mapRef.current!
    if (adjusting && selectedGroup) {
      map.setView(selectedGroup.pos, Math.max(map.getZoom(), 18), { animate: false })
      return
    }
    setEditing(undefined)
    if (selectedGroup) {
      const zoom = Math.max(map.getZoom(), 16)
      const offset = Math.max(0, map.getSize().y * 0.21 - 10)
      map.setView(map.unproject(map.project(selectedGroup.pos, zoom).add([0, offset]), zoom), zoom, {
        animate: false,
      })
    }
  }, [selected?.id, signature, adjusting])
  useEffect(() => {
    const map = mapRef.current!
    function click(event: L.LeafletMouseEvent) {
      if (adjusting) map.panTo(event.latlng, { animate: false })
      else onSelect(null)
    }
    map.on('click', click)
    const layer = L.layerGroup().addTo(map)
    function paint() {
      layer.clearLayers()
      if (adjusting) return
      for (const { locations, count } of clustersFor(map, groups, selectedGroup)) {
        const g = locations[0]
        const active = g === selectedGroup
        const cluster = locations.length > 1
        const pin = document.createElement('span')
        pin.textContent = cluster
          ? locations.length + t(' 处', '地点') + ' · ' + count + t(' 组房源', '件')
          : priceLabel(g, t)
        const size = pin.textContent.includes('\n') ? 48 : 32
        const variant = active
          ? 'hot'
          : cluster
            ? 'many'
            : g.sale && g.rent
              ? 'multi'
              : g.sale
                ? 'sale'
                : 'rent'
        pin.className = 'pin ' + variant + (!cluster && !atBuilding(g.point) ? ' approx' : '')
        const title = cluster
          ? t('放大查看', '拡大して表示')
          : g.buildings.size === 1
            ? g.items[0].building
            : g.location
        const marker = L.marker(g.pos, {
          icon: L.divIcon({
            html: pin,
            className: 'map-pin',
            iconSize: [80, size],
            iconAnchor: [40, size + 5],
          }),
          title,
          zIndexOffset: active ? 500 : 0,
        }).addTo(layer)
        marker.on('click', () => {
          if (cluster) {
            onSelect(null)
            const bounds = L.latLngBounds(locations.map((item) => item.pos))
            map.setView(
              bounds.getCenter(),
              Math.min(19, Math.max(map.getZoom() + 1, map.getBoundsZoom(bounds, false, L.point(120, 145)))),
            )
          } else onSelect(g.items[0].id)
        })
      }
    }
    paint()
    map.on('moveend', paint)
    return () => {
      map.off('moveend', paint)
      map.off('click', click)
      layer.remove()
    }
  }, [groups, lang, selectedGroup, onSelect, adjusting])
  return (
    <>
      <div className="map-host" ref={host} />
      <div className="map-key" hidden={adjusting}>
        <b>
          {groups.length} {t('处', '地点')} · {count} {t('组房源', '件')}
        </b>
        {counts.size > 0 && (
          <div className="muted">{Array.from(counts, ([ward, n]) => ward + ' ' + n).join(' · ')}</div>
        )}
        <div className="muted">
          {t('最后挂牌价', '最終掲載価格')}
          {!!approximate &&
            t(' · ' + approximate + ' 处近似（虚线）', ' · 概算 ' + approximate + ' 地点（破線）')}
        </div>
        {buildingsOnly && !count && (
          <div className="muted">
            {t('取消“只看楼栋”可查看近似位置', '「建物のみ」を解除して概算位置を表示')}
          </div>
        )}
        {count !== listings.length && (
          <span>
            {listings.length - count}
            {t(' 组未定位', ' 件は位置不明')}
          </span>
        )}
      </div>
      <div className="map-controls">
        <button
          title={t('全部范围', '全体表示')}
          onClick={() => {
            onSelect(null)
            fit(mapRef.current!, groups)
          }}
        >
          <LocateFixed size={19} />
        </button>
        <button title={t('放大', '拡大')} onClick={() => mapRef.current!.zoomIn()}>
          <Plus size={18} />
        </button>
        <button title={t('缩小', '縮小')} onClick={() => mapRef.current!.zoomOut()}>
          <Minus size={18} />
        </button>
      </div>
      {offline && (
        <span className="offline">
          {t('底图加载失败，请检查网络。', '背景地図を読み込めません。接続を確認してください。')}
        </span>
      )}
      {adjusting && selected && mapRef.current ? (
        <PinEditor
          map={mapRef.current}
          listing={selected}
          save={adjust}
          close={() => setEditing(undefined)}
          corrected={locate(selected)?.source === 'browser'}
        />
      ) : (
        selectedGroup &&
        selected && (
          <LocationPopup
            edit={(l) => {
              onSelect(l.id)
              setEditing(l.id)
            }}
            filters={filters}
            key={selected.id}
            group={selectedGroup}
            locate={locate}
            selected={selected}
            onSelect={onSelect}
            onDetail={onDetail}
          />
        )
      )}
    </>
  )
}
