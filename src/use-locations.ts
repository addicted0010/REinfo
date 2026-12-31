import { useEffect, useMemo, useState } from 'react'
import buildingsUrl from '../data/buildingGeo.json?url'
import modelsUrl from '../data/plateauGeo.json?url'
import streetsUrl from '../data/streetGeo.json?url'
import { createLocator, point, type Locate, type References } from './locations'
import type { Listing } from './types'

async function read(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw Error('location_data_unavailable')
  return response.json()
}

const pinStorage = 'reinfo.map-pins.v1'
type Pin = { lat: number; lng: number; address: string; building: string }
function readPins(): Map<string, Pin> {
  try {
    return new Map(JSON.parse(localStorage.getItem(pinStorage) ?? '[]'))
  } catch {
    return new Map()
  }
}

export function useLocations(active: boolean, records: Listing[]) {
  const [pins, setPins] = useState(readPins)
  const [refs, setRefs] = useState<References>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active || refs || failed) return
    let stale = false
    Promise.all([
      read(buildingsUrl),
      read(streetsUrl),
      read(modelsUrl).catch(() => ({})),
      read('/api/map-references').catch(() => ({})),
    ]).then(
      ([buildings, streets, models, extras]) => {
        if (!stale) setRefs({ buildings, streets, models, ...extras })
      },
      () => {
        if (!stale) setFailed(true)
      },
    )
    return () => {
      stale = true
    }
  }, [active, refs, failed])
  const automatic = useMemo(
    () => (active && refs ? createLocator(records, refs) : point),
    [active, refs, records],
  )
  // Bind an explicit correction to one unchanged ad. Never feed it back
  // into address matching or override coordinates supplied in the catalog.
  const locate = useMemo<Locate>(
    () => (l) => {
      const pin = pins.get(l.id)
      if (
        pin &&
        l.lat == null &&
        pin.address === l.address &&
        pin.building === l.building &&
        Number.isFinite(pin.lat) &&
        Math.abs(pin.lat) <= 85.051129 &&
        Number.isFinite(pin.lng) &&
        Math.abs(pin.lng) <= 180
      )
        return { lat: pin.lat, lng: pin.lng, precision: 'manual', source: 'browser' }
      return automatic(l)
    },
    [pins, automatic],
  )
  function adjust(l: Listing, position?: { lat: number; lng: number }) {
    const next = readPins()
    if (position)
      next.set(l.id, { lat: position.lat, lng: position.lng, building: l.building, address: l.address })
    else next.delete(l.id)
    try {
      localStorage.setItem(pinStorage, JSON.stringify([...next]))
      setPins(next)
      return true
    } catch {
      return false
    }
  }
  return { locate, adjust, loading: !failed && !refs, failed, retry: () => setFailed(false) }
}
