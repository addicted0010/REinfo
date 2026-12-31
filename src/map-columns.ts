import type { FeatureCollection, Polygon } from 'geojson'
import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl'
import { atBuilding, type Point } from './locations.ts'
import type { PriceLocation } from './map-prices.ts'
import { attribution, tileUrl } from './map-base.ts'

// A Web Mercator pixel covers half as many metres with each zoom level.
// Scale both ends identically so an enlarged column stays within the view.
function metres(field: string): ExpressionSpecification {
  return [
    'interpolate',
    ['exponential', 0.5],
    ['zoom'],
    7,
    ['*', ['get', field], 2 ** -7],
    20,
    ['*', ['get', field], 2 ** -20],
  ]
}

export function priceStyle(): StyleSpecification {
  return {
    version: 8,
    light: { anchor: 'viewport', position: [1.5, 215, 40], intensity: 0.48 },
    sources: {
      gsi: { type: 'raster', tiles: [tileUrl], tileSize: 256, maxzoom: 18, attribution },
      prices: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        maxzoom: 20,
        tolerance: 0,
      },
    },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': '#e5efed' } },
      {
        id: 'streets',
        type: 'raster',
        source: 'gsi',
        paint: { 'raster-saturation': -0.2, 'raster-opacity': 0.88 },
      },
      {
        id: 'columns',
        type: 'fill-extrusion',
        source: 'prices',
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-height': metres('top'),
          'fill-extrusion-base': metres('bottom'),
          'fill-extrusion-vertical-gradient': false,
        },
      },
    ],
  }
}

export const detailZoom = 15

// Each price range stays centred on its actual reference point at every zoom.
function footprint({ lat, lng }: Point, zoom: number, radius: number): Polygon {
  const dx = (radius * 360) / (512 * 2 ** zoom)
  const dy = dx * Math.cos((lat * Math.PI) / 180)
  const corner = (i: number, j: number) => [lng + dx * i, lat + dy * j]
  return {
    type: 'Polygon',
    coordinates: [[corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)]],
  }
}

export function columns(
  locations: Map<string, PriceLocation>,
  peak: number,
  zoom: number,
  height: number,
  active?: PriceLocation,
  locationCount = locations.size,
): FeatureCollection<Polygon> {
  const features: FeatureCollection<Polygon>['features'] = []
  // Dense overviews need thinner bars to leave neighbouring buildings
  // visible. Base this on the entire timeline, never the current day's rows.
  const dense = locationCount > 200
  const width = Math.min(11, Math.max(dense ? 1.6 : 2.6, (dense ? 2.3 : 4) + (zoom - 12) * 1.6))
  const maxHeight = Math.min(300, height * 0.36) * (dense ? Math.max(0.5, Math.min(1, (zoom - 9) / 5)) : 1)
  for (const location of locations.values()) {
    const { key, point, min, max } = location
    const scale = (maxHeight * (40075016.686 / 512) * Math.cos((point.lat * Math.PI) / 180)) / peak
    const selected = location === active
    const geometry = footprint(point, zoom, selected ? width * 1.25 : width)
    const add = (bottom: number, top: number, color: string) => {
      features.push({
        type: 'Feature',
        geometry,
        properties: { key, bottom: bottom * scale, top: top * scale, color },
      })
    }
    const [low, high] = atBuilding(point)
      ? [selected ? '#194384' : '#009686', selected ? '#ff7438' : '#ffac53']
      : [selected ? '#51328a' : '#807399', selected ? '#ad87e1' : '#c1b6d9']
    add(0, min, low)
    if (max > min) add(min, max, high)
  }
  return { type: 'FeatureCollection', features }
}
