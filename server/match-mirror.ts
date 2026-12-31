import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Visual } from './match-media.ts'

const python = resolve(import.meta.dirname, '../.local/vision/bin/python')
const worker = resolve(import.meta.dirname, '../scripts/plan_mirror.py')
const registration = existsSync(python)

export function mirrorSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plan_reflections(
      a TEXT REFERENCES image_blobs(digest) ON DELETE CASCADE,
      b TEXT REFERENCES image_blobs(digest) ON DELETE CASCADE,
      mirrored INTEGER CHECK(mirrored IN (0,1)), PRIMARY KEY(a,b)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pending_reflections ON plan_reflections(a,b) WHERE mirrored IS NULL;
  `)
}

// Fast path for direct reflections, including simple diagrams with too few
// landmarks for registration. Test all four rotations with and without a flip.
export function directMirror(a: Uint8Array, b: Uint8Array) {
  const sums = new Float64Array(8)
  let aa = 0,
    bb = 0
  for (let i = 0; i < 1024; i++) {
    const x = i % 32,
      y = i >> 5,
      ink = 255 - a[i]
    aa += ink * ink
    bb += (255 - b[i]) ** 2
    if (!ink) continue
    let u = x,
      v = y
    for (let r = 0; r < 4; r++) {
      sums[r] += ink * (255 - b[v * 32 + u])
      sums[r + 4] += ink * (255 - b[v * 32 + (31 - u)])
      const next = 31 - v
      v = u
      u = next
    }
  }
  const norm = Math.sqrt(aa * bb)
  const plain = Math.max(...sums.subarray(0, 4))
  const flip = Math.max(...sums.subarray(4))
  return norm > 0 && flip >= 0.97 * norm && flip - plain >= 0.03 * norm
}

export function reflectionReader(db: DatabaseSync) {
  const read = db.prepare('SELECT mirrored FROM plan_reflections WHERE a=? AND b=?')
  const queue = db.prepare('INSERT OR IGNORE INTO plan_reflections(a,b) VALUES(?,?)')
  return (left: Visual[], right: Visual[]) => {
    let checking = false
    for (const x of left)
      for (const y of right) {
        if (x.digest === y.digest) continue
        const result = read.get(x.digest, y.digest)
        if (result?.mirrored || (x.pixels && y.pixels && directMirror(x.pixels, y.pixels)))
          return 'mirrorPlan'
        if (result?.mirrored == null) {
          if (!result) queue.run(x.digest, y.digest)
          if (registration) checking = true
        }
      }
    return checking ? 'checkingMirror' : undefined
  }
}

function register(input: string) {
  return new Promise<boolean[]>((resolve, reject) => {
    const child = execFile(python, ['-I', worker], { timeout: 90000 }, (err, stdout) => {
      if (err) return reject(err)
      try {
        resolve(JSON.parse(stdout))
      } catch (e) {
        reject(e)
      }
    })
    child.stdin!.on('error', reject)
    child.stdin!.end(input)
  })
}

// Run outside the writer lock. The cache key is the actual pair of image
// digests, so finishing after a replacement or another worker is harmless.
export async function registerPlans(db: DatabaseSync, limit: number, write: (save: () => void) => void) {
  if (!registration) return 0
  const rows = db
    .prepare('SELECT a,b FROM plan_reflections WHERE mirrored IS NULL LIMIT ?')
    .all(Math.min(limit, 48))
  if (!rows.length) return 0
  const fetch = db.prepare('SELECT content FROM image_blobs WHERE digest=?')
  const images = new Map<string, string>()
  const pairs: [string, string][] = []
  let bytes = 0
  for (const { a, b } of rows) {
    for (const digest of [String(a), String(b)]) {
      if (images.has(digest)) continue
      const row = fetch.get(digest)
      if (!row) return 0
      const content = Buffer.from(row.content as Uint8Array)
      images.set(digest, content.toString('base64'))
      bytes += content.length
    }
    pairs.push([String(a), String(b)])
    if (bytes >= 12_000_000) break
  }
  let results: boolean[]
  try {
    results = await register(JSON.stringify([Object.fromEntries(images), pairs]))
    if (
      !Array.isArray(results) ||
      results.length !== pairs.length ||
      results.some((v) => typeof v !== 'boolean')
    )
      throw new Error('Invalid plan registration result')
  } catch (error) {
    // A local worker failure must not cause the collector to mark an already
    // saved image as a failed download. Leave the comparisons queued for retry.
    console.error('Floor plan registration failed', error)
    return 0
  }
  write(() => {
    const save = db.prepare('UPDATE plan_reflections SET mirrored=? WHERE a=? AND b=? AND mirrored IS NULL')
    const dirty = db.prepare(
      'INSERT OR IGNORE INTO match_dirty SELECT listing_id FROM image_links WHERE digest=?',
    )
    for (const [i, [a, b]] of pairs.entries()) if (save.run(+results[i], a, b).changes) dirty.run(a)
  })
  return results.length
}
