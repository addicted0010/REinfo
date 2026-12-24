// Replay locally archived list pages without issuing any new portal requests.
// Only supplement existing daily observations. Never recreate ads or quotes.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Store } from './store.ts'
import { collectTowerRent } from './sale-source.ts'
import { suumoPage } from './suumo.ts'
import { defaultDataDir } from './storage.ts'
import type { Capture } from './suumo.ts'

const root = process.env.REINFO_DATA_DIR || defaultDataDir
export async function rematch(dataDir = root, archives = join(dataDir, 'raw')) {
  const store = new Store(dataDir, resolve(import.meta.dirname, '../data'))
  try {
    const stats = () => store.matches(new URLSearchParams('limit=1')).counts
    const before = stats()
    const errors: string[] = []
    let pages = 0,
      images = 0
    for (const day of existsSync(archives) ? readdirSync(archives).sort() : []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      let rows: Capture[] = []
      for (const file of readdirSync(join(archives, day))) {
        const m = /^(SUUMO|TOWERS\.SELECT)-(shinagawa|minato)-rent-(\d+)\.html\.gz$/.exec(file)
        if (!m) continue
        const ward = m[2] as 'shinagawa' | 'minato'
        const page = Number(m[3])
        if (!store.done({ source: m[1], ward, day, kind: 'rent', page, total: page })) continue
        try {
          const html = gunzipSync(readFileSync(join(archives, day, file)), {
            maxOutputLength: 16e6,
          }).toString('utf8')
          const batch =
            m[1] === 'SUUMO'
              ? suumoPage(html, ward, 'rent', day, page).rows
              : await collectTowerRent(async () => html, day, ward)
          rows.push(...batch)
          pages++
        } catch {
          errors.push(day + '/' + file)
        }
        if (rows.length >= 4000) {
          store.backfillTerms(day, rows)
          rows = []
        }
      }
      if (rows.length) store.backfillTerms(day, rows)
    }
    for (;;) {
      const n = await store.indexPlans(100)
      if (!n) break
      images += n
    }
    store.rebuildMatches()
    return { before, pages, images, errors, after: stats() }
  } finally {
    store.close()
  }
}
if (import.meta.main) console.log(JSON.stringify(await rematch()))
