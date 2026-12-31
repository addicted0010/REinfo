// Offline only. Use --apply to add missing SUUMO vicinity points after reviewing the dry run.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import type { Details } from './model.ts'
import { saleDetail } from './sale-detail.ts'
import { defaultDataDir, storage } from './storage.ts'

export function backfillSourcePoints(root = process.env.REINFO_DATA_DIR || defaultDataDir, apply = false) {
  if (!existsSync(join(root, 'db/reinfo.sqlite')) || !existsSync(join(root, 'raw')))
    throw Error('Existing database and archive required')
  const guard = storage(root)
  // Store construction imports the catalog and synchronizes matches. Neither belongs in a dry run.
  const db = new DatabaseSync(guard.file, { readOnly: !apply })
  try {
    const rows = db
      .prepare(
        `
      SELECT l.id, l.details, d.checked FROM sale_details d
      JOIN listings l ON l.id=d.listing_id
      JOIN observations o ON o.listing_id=l.id AND o.date=d.checked AND o.origin='daily'
      WHERE d.state='read' AND json_extract(l.details,'$.lat') IS NULL
        AND json_extract(l.details,'$.lng') IS NULL AND json_extract(l.details,'$.sourcePoint') IS NULL
    `,
      )
      .all()
    let missing = 0,
      updated = 0
    const changes: { id: string; before: string; after: string }[] = []
    for (const row of rows) {
      const id = String(row.id),
        day = String(row.checked)
      if (!/^suumo-nc-\d+$/.test(id) || !/^\d{4}-\d\d-\d\d$/.test(day)) continue
      const path = join(root, 'raw', day, 'SUUMO-all-' + id + '-1.html.gz')
      if (!existsSync(path)) {
        missing++
        continue
      }
      const before = String(row.details)
      const details: Details = JSON.parse(before)
      const bytes = readFileSync(path)
      try {
        const html = gunzipSync(bytes, { maxOutputLength: 16e6 }).toString('utf8')
        const { sourcePoint } = saleDetail(html, { ...details, id })
        if (sourcePoint) changes.push({ id, before, after: JSON.stringify({ ...details, sourcePoint }) })
      } catch {
        // Corrupt archives and stale listing identities are not evidence of a position.
      }
    }
    if (apply && changes.length) {
      guard.check()
      db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
      try {
        const update = db.prepare('UPDATE listings SET details=? WHERE id=? AND details=?')
        // The details trigger marks all changes for rematching. A vicinity point is
        // not matching evidence. Preserve any dirty entries that predate this write.
        const dirty = db.prepare('SELECT 1 FROM match_dirty WHERE id=?')
        const clear = db.prepare('DELETE FROM match_dirty WHERE id=?')
        for (const { id, before, after } of changes) {
          const pending = dirty.get(id)
          if (!update.run(after, id, before).changes) continue
          if (!pending) clear.run(id)
          updated++
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    return { dryRun: !apply, candidates: rows.length, missing, available: changes.length, updated }
  } finally {
    db.close()
  }
}

if (import.meta.main) console.log(backfillSourcePoints(undefined, process.argv.includes('--apply')))
