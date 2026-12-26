import sharp from 'sharp'
export type Visual = { shared?: boolean; digest: string; pixels: Uint8Array | null }
export type Gallery = { id: string; plans: Visual[]; photos: Visual[] }

// Use only local files. A small RGB thumbnail preserves colour as well as
// spatial layout. Reject low-detail assets and nearly blank placeholders.
export async function photoPixels(bytes: Uint8Array) {
  try {
    const raw = await sharp(bytes, { limitInputPixels: 25_000_000 })
      .rotate()
      .flatten({ background: 'white' })
      .toColourspace('srgb')
      .resize(16, 16, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer()
    if (raw.length !== 16 * 16 * 3) return null
    let sum = 0,
      squares = 0,
      edges = 0
    for (let i = 0; i < raw.length; i += 3) {
      const light = (raw[i] + raw[i + 1] * 2 + raw[i + 2]) / 4
      sum += light
      squares += light * light
      if (i % 48 !== 0 && Math.abs(raw[i] - raw[i - 3]) > 15) edges++
    }
    if (squares / 256 - (sum / 256) ** 2 < 360 || edges < 28) return null
    return raw
  } catch {
    return null
  }
}
export async function planPixels(bytes: Uint8Array) {
  try {
    const raw = await sharp(bytes, { limitInputPixels: 25000000 })
      .rotate()
      .flatten({ background: 'white' })
      .greyscale()
      .resize(32, 32, { fit: 'contain', background: 'white' })
      .raw()
      .toBuffer()
    if (raw.length !== 1024 || raw.filter((x) => x < 218).length < 35) return null
    return raw
  } catch {
    return null
  }
}
function inkCosine(a: Uint8Array, b: Uint8Array) {
  let xy = 0,
    xx = 0,
    yy = 0
  for (let i = 0; i < a.length; i++) {
    const x = 255 - a[i],
      y = 255 - b[i]
    xy += x * y
    xx += x * x
    yy += y * y
  }
  return xy ? xy / Math.sqrt(xx * yy) : 0
}
function closePhoto(a: Visual, b: Visual) {
  if (!a.pixels || !b.pixels) return false
  if (a.digest === b.digest) return true
  const max = a.pixels.length * 6.5 ** 2
  let sum = 0
  for (let i = 0; i < a.pixels.length; i++) {
    sum += (a.pixels[i] - b.pixels[i]) ** 2
    if (sum > max) return false
  }
  return true
}
// Ignore repeated exteriors, amenities and model photos. The caller has
// marked known facade slots and digests used on unrelated ads. Keep them
// in the comparison set so they can still veto compressed copies elsewhere.
// Count visually distinct pairs once, even when a gallery repeats variants.
export function mediaEvidence(a: Gallery, b: Gallery, building: Gallery[], peers?: Set<string>) {
  let plan: 'plan' | 'planSimilar' | undefined
  let best: number | undefined
  for (const x of a.plans)
    for (const y of b.plans) {
      if (!x.pixels || !y.pixels) continue
      if (x.digest === y.digest) plan = 'plan'
      best = Math.max(best ?? 0, inkCosine(x.pixels, y.pixels))
    }
  if (!plan && best != null && best >= 0.985) plan = 'planSimilar'
  const matching: Visual[] = []
  for (const x of a.photos) {
    if (x.shared || !x.pixels || matching.some((p) => closePhoto(p, x))) continue
    const y = b.photos.find(
      (other) => !other.shared && closePhoto(x, other) && !matching.some((p) => closePhoto(p, other)),
    )
    if (!y) continue
    if (
      building.some(
        (h) =>
          h.id !== a.id &&
          h.id !== b.id &&
          h.photos.some((p) => (p.shared || !peers?.has(h.id)) && (closePhoto(x, p) || closePhoto(y, p))),
      )
    )
      continue
    matching.push(x)
    if (matching.length === 2) break
  }
  return { plan, similarity: best, planConflict: best != null && best < 0.79, photos: matching.length }
}

// A floor plan reused by a different apartment is a model, not independent
// evidence for an inferred match. Check compressed copies as well as hashes.
export function specificPlan(
  a: Gallery,
  b: Gallery,
  building: Gallery[],
  peers: Set<string>,
  threshold = 0.985,
) {
  return !building.some(
    (h) =>
      !peers.has(h.id) &&
      h.plans.some(
        (x) =>
          x.pixels &&
          [...a.plans, ...b.plans].some((y) => y.pixels && inkCosine(x.pixels!, y.pixels) >= threshold),
      ),
  )
}
