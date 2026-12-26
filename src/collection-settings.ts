// Limits are per Tokyo calendar day. Intervals are minimum seconds per host.
export const settingBounds = {
  detailLimit: [0, 3000],
  rentDetailLimit: [0, 3000],
  imageLimit: [0, 20000],
  listLimit: [1, 500],
  pageSeconds: [5, 300],
  imageSeconds: [3, 300],
  towersSeconds: [3, 300],
  rehouseSeconds: [3, 300],
} as const

export const defaultSettings = {
  revision: 0,
  suumo: true,
  suumoRent: true,
  suumoSale: true,
  suumoCondo: true,
  suumoHouse: true,
  towers: true,
  towersRent: true,
  towersSale: true,
  rehouse: true,
  detailLimit: 540,
  rentDetailLimit: 120,
  imageLimit: 6000,
  listLimit: 250,
  pageSeconds: 20,
  imageSeconds: 7,
  towersSeconds: 6,
  rehouseSeconds: 6,
}

export type CollectionSettings = typeof defaultSettings

export function activeSources(s: CollectionSettings) {
  const rent = s.suumo && s.suumoRent
  const sale = s.suumo && s.suumoSale
  const condo = s.suumo && s.suumoCondo
  const house = s.suumo && s.suumoHouse
  const rentDetailLimit = rent ? Math.min(s.detailLimit, s.rentDetailLimit) : 0
  const towersRent = s.towers && s.towersRent
  const towersSale = s.towers && s.towersSale
  return {
    rent,
    sale,
    condo,
    house,
    towersRent,
    towersSale,
    rehouse: s.rehouse,
    detailLimit: sale ? s.detailLimit : rentDetailLimit,
    rentDetailLimit,
    imageLimit: rent || sale ? s.imageLimit : 0,
    count: Number(rent || sale || condo || house) + Number(towersRent || towersSale) + Number(s.rehouse),
  }
}
