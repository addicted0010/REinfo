// Replay completed local list pages only. No portal access, inserts or quote changes.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { suumoPage, type Capture } from './suumo.ts'
import { defaultDataDir } from './storage.ts'
import { Store } from './store.ts'

export async function backfillAttributes(
  root = process.env.REINFO_DATA_DIR || defaultDataDir,
  archives = join(root, 'raw'),
) {
  if (!existsSync(archives) || !existsSync(join(root, 'db/reinfo.sqlite')))
    throw Error('Existing archive and database required')
  const store = new Store(root, resolve(import.meta.dirname, '../data'))
  try {
    let pages = 0,
      updated = 0
    for (const day of readdirSync(archives).sort().reverse()) {
      if (!/^\d{4}-\d\d-\d\d$/.test(day)) continue
      const rows: Capture[] = []
      for (const file of readdirSync(join(archives, day)).sort()) {
        const m = /^SUUMO-(shinagawa|minato)-(rent|sale)-(\d+)\.html\.gz$/.exec(file)
        if (!m) continue
        const ward = m[1] as 'shinagawa' | 'minato',
          kind = m[2] as 'sale' | 'rent',
          page = Number(m[3])
        if (!store.done({ day, source: 'SUUMO', ward, kind, page, total: page })) continue
        const html = gunzipSync(readFileSync(join(archives, day, file)), { maxOutputLength: 16e6 }).toString(
          'utf8',
        )
        rows.push(...suumoPage(html, ward, kind, day, page).rows)
        pages++
      }
      if (rows.length) updated += store.backfillSuumo(day, rows)
    }
    return { pages, updated }
  } finally {
    store.close()
  }
}
if (import.meta.main) console.log(await backfillAttributes())
