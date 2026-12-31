import { ExternalLink } from 'lucide-react'
import { useI18n } from './i18n'
import { locationLabel, type Point } from './locations'

export function LocationLabel({ point, shared }: { point: Point; shared: boolean }) {
  const { t } = useI18n()
  const label = locationLabel(point, t, shared)
  // A mixed group has no single property page that verifies all its ads.
  if (shared || point.precision === 'manual') return label
  const url = point.markerSource ?? (point.via === 'listing' && point.source.startsWith('https://www.google.com/maps/')
    ? point.source : point.addressSource ?? (point.precision === 'building' ? point.source : undefined))
  return url ? (
    <a className="location-source" href={url} title={point.modelId} target="_blank" rel="noreferrer">
      {label} <ExternalLink size={12} />
    </a>
  ) : (
    label
  )
}

export function PropertyCoordinates({ point }: { point: Point }) {
  const { t } = useI18n()
  if (point.precision !== 'building' && point.via !== 'listing') return null
  const coords = point.lat.toFixed(7) + ', ' + point.lng.toFixed(7)
  return (
    <div className="property-coordinates">
      <span>{coords}</span>
      <a href={'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(coords)}
        target="_blank" rel="noreferrer">
        {t('在 Google 地图看此点', 'Google マップで地点を表示')} <ExternalLink size={12} />
      </a>
    </div>
  )
}
