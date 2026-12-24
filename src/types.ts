import type { Details, Observation, MediaKind } from '../server/model.ts'
export type LeaseCosts = {
  managementYen?: number | null
  depositYen?: number | null
  keyMoneyYen?: number | null
}
export type Candidate = Details & LeaseCosts & { id?: string; history: Observation[] }
export type Listing = Candidate & {
  costsDay?: string
  saleDetail?: { state: 'read' | 'missing' | 'failed' | 'archive'; checked: string }
  id: string
  pageId: string
  pageAliases?: string[]
  unitId?: string
  buildingId?: string
  pending?: number
  watch: boolean
  media: Media[]
}
export type Media = { id: string; kind: MediaKind; url: string }
export type { Observation, MediaKind }
export type Page =
  | 'track'
  | 'map'
  | 'market'
  | 'references'
  | 'compare'
  | 'collection'
  | 'matches'
  | 'newBuilds'
export type Filter = 'all' | 'sale' | 'rent' | 'watch'
