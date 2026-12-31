// Shared by the local daily review workers. No search terms, URLs or listing data.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

export const spacingMs = 1125
const maxActive = 4
const leaseMs = 180_000
const tokyoDay = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })

export function searchRate(db: DatabaseSync) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY, day TEXT NOT NULL, started INTEGER NOT NULL,
      result TEXT, finished INTEGER, resume INTEGER
    );
    CREATE INDEX IF NOT EXISTS by_day ON requests(day);
    CREATE INDEX IF NOT EXISTS pending ON requests(started) WHERE result IS NULL;
    CREATE INDEX IF NOT EXISTS paused ON requests(resume) WHERE resume IS NOT NULL;
  `)
  function atomic<T>(execute: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = execute()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function status(now = Date.now()) {
    const row = db
      .prepare(
        `SELECT count(*) AS attempts,
        count(*) FILTER (WHERE result = 'ok') AS ok,
        count(*) FILTER (WHERE result = 'limited') AS limited,
        count(*) FILTER (WHERE result = 'error') AS errors
        FROM requests WHERE day = ?`,
      )
      .get(tokyoDay(now))!
    return {
      attempts: Number(row.attempts),
      ok: Number(row.ok),
      limited: Number(row.limited),
      errors: Number(row.errors),
    }
  }
  function take(time?: number) {
    return atomic(() => {
      const now = time ?? Date.now()
      db.prepare("UPDATE requests SET result='error', finished=? WHERE result IS NULL AND started<=?").run(
        now,
        now - leaseMs,
      )
      if (status(now).limited >= 3) return { state: 'paused' } as const
      const latest = db.prepare('SELECT started FROM requests ORDER BY id DESC LIMIT 1').get()
      const pause = db.prepare('SELECT max(resume) AS until FROM requests WHERE resume IS NOT NULL').get()!
      const start = latest ? Number(latest.started) + spacingMs : 0
      const waitMs = Math.max(Number(pause.until), start) - now
      if (waitMs > 0) return { state: 'wait', waitMs } as const
      if (Number(db.prepare('SELECT count(*) AS n FROM requests WHERE result IS NULL').get()!.n) >= maxActive)
        return { state: 'wait', waitMs: spacingMs } as const
      const id = db
        .prepare('INSERT INTO requests(day,started) VALUES(?,?)')
        .run(tokyoDay(now), now).lastInsertRowid
      return { state: 'granted', id: Number(id) } as const
    })
  }
  function finish(id: number, result: 'ok' | 'limited' | 'error', retrySeconds = 0, time?: number) {
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !['ok', 'limited', 'error'].includes(result) ||
      !Number.isSafeInteger(retrySeconds) ||
      retrySeconds < 0
    )
      throw Error('请求编号、结果或重试时间无效')
    return atomic(() => {
      const now = time ?? Date.now()
      const pauseSeconds =
        result === 'limited' ? Math.max(retrySeconds, 60 * 2 ** Math.min(status(now).limited, 2)) : 0
      const resume = pauseSeconds ? now + pauseSeconds * 1000 : null
      if (resume !== null && !Number.isSafeInteger(resume)) throw Error('重试时间无效')
      const changed = db
        .prepare('UPDATE requests SET day=?,result=?,finished=?,resume=? WHERE id=? AND result IS NULL')
        .run(tokyoDay(now), result, now, resume, id).changes
      if (!changed) throw Error('请求不存在、已过期或已记录')
      return { ...status(now), pauseSeconds }
    })
  }
  return { take, finish, status }
}

if (import.meta.main) {
  const dir = join(import.meta.dirname, '../.local')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'map-search-rate.sqlite'))
  try {
    const rate = searchRate(db)
    const [action, id, seconds] = process.argv.slice(2)
    if (action === 'take') {
      let result = rate.take()
      // Absorb short waits locally. Return long cooldowns to the scheduler.
      const end = Date.now() + 10_000
      while (result.state === 'wait' && Date.now() + result.waitMs <= end) {
        await sleep(result.waitMs)
        result = rate.take()
      }
      console.log(JSON.stringify(result))
    } else if (action === 'ok' || action === 'limited' || action === 'error') {
      console.log(JSON.stringify(rate.finish(Number(id), action, Number(seconds ?? 0))))
    } else if (action === 'status') console.log(JSON.stringify(rate.status()))
    else throw Error('Use take, status, ok ID, error ID, or limited ID [retrySeconds]')
  } finally {
    db.close()
  }
}
