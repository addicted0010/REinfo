// macOS launchd triggers the daily job. The web service can start it from the
// login session that already has removable-drive access, without a network API.
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  mkdirSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { reachedDailyStart } from '../src/collection-schedule.ts'
import { tokyoDay } from './fetch-public.ts'
import type { Store } from './store.ts'
const project = resolve(import.meta.dirname, '..')
const local = join(project, '.local')
const signal = join(local, 'collect.request')
const marker = join(local, 'collect.enabled')
const log = join(local, 'collector.log')
export function due(now: Date, last?: string, interrupted = false) {
  return reachedDailyStart(now) && (tokyoDay(now) !== last || interrupted)
}
function start(day: string) {
  const fd = openSync(log, 'a', 0o600)
  try {
    const child = spawn(process.execPath, [join(project, 'server/collect.ts'), '--scheduled-day=' + day], {
      cwd: project,
      detached: true,
      stdio: ['ignore', fd, fd],
    })
    child.on('error', (error) => console.error('Could not start RE Info collector', error))
    child.unref()
    console.log(new Date().toISOString(), 'daily job submitted', child.pid)
  } finally {
    closeSync(fd)
  }
}
export function watchDaily(store: Store) {
  if (process.env.REINFO_DATA_DIR) return
  let attempted = ''
  let recovery = 0
  const check = () => {
    try {
      if (!existsSync(marker)) return
      const requested = existsSync(signal)
      const now = new Date()
      const day = tokyoDay(now)
      // A dead worker leaves its lease. Resume the same day's checkpoints,
      // throttled so an unavailable drive cannot cause a restart loop.
      if (reachedDailyStart(now) && (attempted !== day || now.getTime() >= recovery)) {
        const last = store.lastRun()
        const resume = last === day && store.interrupted()
        if (due(now, last, resume) && (attempted !== day || resume) && !store.running()) start(day)
        attempted = day
        recovery = now.getTime() + 10 * 60 * 1000
      }
      // Acknowledge launchd even if it woke late or twice. Its signal never
      // overrides the Tokyo clock or an already completed run.
      if (requested) unlinkSync(signal)
    } catch (error) {
      console.error('daily scheduler', error)
    }
  }
  check()
  return setInterval(check, 10000).unref()
}
async function signalDaily(now: Date) {
  if (!reachedDailyStart(now)) return
  mkdirSync(local, { recursive: true, mode: 0o700 })
  if (!existsSync(marker)) throw Error('daily collection disabled')
  const day = tokyoDay(now)
  writeFileSync(signal + '.part', day, { mode: 0o600 })
  renameSync(signal + '.part', signal)
  for (let i = 0; i < 20 && existsSync(signal); i++) await delay(1000)
  if (existsSync(signal)) {
    if (readFileSync(signal, 'utf8').trim() !== day) return
    unlinkSync(signal)
    if (!existsSync(marker) || tokyoDay() !== day) return
    console.log(new Date().toISOString(), 'web offline, starting standalone collector')
    const { run } = await import('./collect.ts')
    await run(undefined, undefined, false, day)
  } else console.log(new Date().toISOString(), 'schedule acknowledged', day)
}
if (import.meta.main) await signalDaily(new Date())
