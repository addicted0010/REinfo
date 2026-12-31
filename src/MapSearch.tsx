import { ExternalLink } from 'lucide-react'
import { useI18n } from './i18n'
import { mapSearch } from './map-search'
import type { Listing } from './types'

export function MapSearch({ listing }: { listing: Listing }) {
  const { t } = useI18n()
  const search = mapSearch(listing)
  if (!search) return null
  return (
    <div className="map-search-links">
      <span>{t('查楼名', '建物名で検索')}</span>
      <a href={search.web} title={search.query} target="_blank" rel="noreferrer">
        {t('查门牌', '物件概要')} <ExternalLink size={12} />
      </a>
      <a href={search.google} title={search.query} target="_blank" rel="noreferrer">
        Google Maps <ExternalLink size={12} />
      </a>
      <a href={search.yahoo} title={search.query} target="_blank" rel="noreferrer">
        Yahoo!マップ <ExternalLink size={12} />
      </a>
    </div>
  )
}
