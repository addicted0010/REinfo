import { useEffect, useState } from 'react'
import { Crosshair, X } from 'lucide-react'
import type L from 'leaflet'
import { useI18n } from './i18n'
import { MapSearch } from './MapSearch'
import type { Listing } from './types'
import type { useLocations } from './use-locations'

export function PinEditor({
  map,
  listing,
  save,
  close,
  corrected,
}: {
  map: L.Map
  listing: Listing
  save: ReturnType<typeof useLocations>['adjust']
  close: () => void
  corrected: boolean
}) {
  const { t } = useI18n()
  const [problem, failed] = useState(false)
  const [center, setCenter] = useState(() => map.getCenter())
  useEffect(() => {
    const moved = () => setCenter(map.getCenter().wrap())
    moved()
    map.on('moveend', moved)
    return () => {
      map.off('moveend', moved)
    }
  }, [map])
  function apply(remove = false) {
    if (save(listing, remove ? undefined : map.getCenter().wrap())) close()
    else failed(true)
  }
  return (
    <>
      <Crosshair className="pin-target" size={32} />
      <section className="map-pop panel pin-editor" aria-label={t('校正位置', '位置を修正')}>
        <div className="location-title">
          <h2>
            {listing.building} {listing.room}
          </h2>
          <button className="icon" title={t('取消', 'キャンセル')} onClick={close}>
            <X size={17} />
          </button>
        </div>
        <MapSearch listing={listing} />
        <p>
          {t(
            '拖动地图或点选楼栋，让准星对准实际位置。',
            '地図を動かすか建物をタップし、中心を実際の位置に合わせます。',
          )}
        </p>
        <small className="muted">
          {t('仅校正这份挂牌，保存在此浏览器。', 'この掲載情報のみ、このブラウザーに保存します。')}
        </small>
        <div className="row">
          {corrected ? (
            <button className="link" onClick={() => apply(true)}>
              {t('恢复自动定位', '自動位置に戻す')}
            </button>
          ) : (
            <small>
              {center.lat.toFixed(6)}, {center.lng.toFixed(6)}
            </small>
          )}
          <button className="primary" onClick={() => apply()}>
            {t('保存位置', '位置を保存')}
          </button>
        </div>
        {problem && (
          <div className="danger" role="alert">
            {t('无法保存，请检查浏览器存储权限。', 'ブラウザーの保存設定を確認してください。')}
          </div>
        )}
      </section>
    </>
  )
}
