import type { DatabaseSync } from 'node:sqlite'
import { formatPageId } from '../src/listing-id.ts'
import type { NewCondo } from './new-condo.ts'
import type { Batch } from './collection-schema.ts'

// A development may be sold in stages or advertised with a range. Keeping a
// complete dated snapshot avoids turning a price band's lower end into a sale.
export function newBuildSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS new_builds(
   id TEXT, day TEXT, ward TEXT, type TEXT CHECK(type IN ('condo','house')),
   details TEXT NOT NULL CHECK(json_valid(details)), PRIMARY KEY(id,day)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS new_build_pages(
   number INTEGER PRIMARY KEY, project TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS new_build_page AFTER INSERT ON new_builds BEGIN
   INSERT OR IGNORE INTO new_build_pages(project) VALUES(NEW.id);
  END;
  INSERT OR IGNORE INTO new_build_pages(project)
   SELECT id FROM new_builds GROUP BY id ORDER BY min(day),id;`)
}

export function saveNewBuilds(db: DatabaseSync, b: Batch, rows: NewCondo[]) {
  if (
    b.source !== 'SUUMO' ||
    !['condo', 'house'].includes(b.kind) ||
    !['shinagawa', 'minato'].includes(b.ward)
  )
    throw Error('invalid project scope')
  const prev = db.prepare('SELECT day,ward,type,details FROM new_builds WHERE id=? ORDER BY day DESC LIMIT 1')
  const save = db.prepare('INSERT INTO new_builds(id,day,ward,type,details) VALUES(?,?,?,?,?)')
  let added = 0,
    seen = 0,
    changed = 0,
    ignored = b.skipped || 0
  for (const row of rows) {
    const url = new URL(row.url)
    if (
      !row.id ||
      !row.building ||
      !row.priceText ||
      url.origin !== 'https://suumo.jp' ||
      url.username ||
      url.password ||
      ![row.low, row.high].every((x) => x == null || (Number.isSafeInteger(x) && x > 0)) ||
      (row.low != null && row.high != null && row.low > row.high)
    )
      throw Error('invalid project details')
    const previous = prev.get(row.id)
    if (previous) {
      const old: NewCondo = JSON.parse(String(previous.details))
      if (previous.ward !== b.ward || previous.type !== b.kind || old.url !== row.url) {
        ignored++
        continue
      }
      if (previous.day === b.day) {
        if (old.priceText !== row.priceText) ignored++
        continue
      }
      if (old.priceText !== row.priceText || old.low !== row.low || old.high !== row.high) changed++
    } else added++
    save.run(row.id, b.day, b.ward, b.kind, JSON.stringify(row))
    seen++
  }
  db.prepare(
    'INSERT INTO captures(day,source,ward,kind,page,total,seen,added,changed,ignored) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(b.day, b.source, b.ward, b.kind, b.page, b.total, seen, added, changed, ignored)
  db.prepare('DELETE FROM collection_errors WHERE day=? AND source=? AND ward=? AND kind=?').run(
    b.day,
    b.source,
    b.ward,
    b.kind,
  )
  return { seen, added, changed, ignored }
}

export function newBuildList(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT p.number,n.ward,n.type,n.details,(SELECT json_group_array(json_object(
    'date', day,'priceText',json_extract(details,'$.priceText'),
    'low',json_extract(details,'$.low'),'high',json_extract(details,'$.high')) ORDER BY day)
    FROM new_builds WHERE id=n.id) history
    FROM new_builds n JOIN (SELECT id,max(day) AS day FROM new_builds GROUP BY id) USING(id,day)
    JOIN new_build_pages p ON p.project=n.id
    ORDER BY n.day DESC,n.ward,n.type,n.id`,
    )
    .all()
    .map((r) => ({
      ...JSON.parse(String(r.details)),
      pageId: formatPageId(Number(r.number), 'NB'),
      ward: r.ward,
      type: r.type,
      history: JSON.parse(String(r.history)),
    }))
}
