import areas from '../data/wardGeo.json' with { type: 'json' }
import type { RefObject } from 'react'

// Leaflet uses 256px tiles, MapLibre uses a 512px world at zoom 0.
export type MapCamera = RefObject<{ lat: number; lng: number; zoom: number } | null>

export const districts = new Map(
  Object.entries(areas).flatMap(([ward, info]) =>
    Object.entries(info.centers).map(([name, coordinates]) => [coordinates.join(), ward + name] as const),
  ),
)

export const tileUrl = 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'
const link = (href: string, label: string) =>
  '<a href="' + href + '" target="_blank" rel="noreferrer">' + label + '</a>'
export const attribution = [
  link('https://maps.gsi.go.jp/development/ichiran.html', '国土地理院（淡色地図）'),
  link('https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors'),
  link('https://geolonia.github.io/japanese-addresses/', 'Geolonia') +
    ' (' +
    link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0') +
    ')',
  link('https://towers.select/', 'TOWERS.SELECT'),
  link('https://www.e-stat.go.jp/gis', '総務省統計局'),
  link('https://nlftp.mlit.go.jp/isj/', '国交省 街区'),
  link('https://dataset.address-br.digital.go.jp/', 'デジタル庁 ABR'),
  link('https://www.houjin-bangou.nta.go.jp/download/zenken/', '国税庁法人番号公表サイト'),
  link('https://front.geospatial.jp/plateau_portal_site/', '東京都 PLATEAU'),
  link('https://docs.overturemaps.org/guides/places/', 'Overture Places'),
  link(
    'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html',
    '厚労省 医療情報ネット',
  ),
  'RE Info 加工',
].join(' · ')
