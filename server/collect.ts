import { newCondoPage, newCondoUrl } from './new-condo.ts'
import { newHousePage, newHouseUrl } from './new-house.ts'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { statfsSync, statSync } from 'node:fs'
import sharp from 'sharp'
import { Store } from './store.ts'
import { defaultDataDir, storage } from './storage.ts'
import { PublicReader, archive, expire, tokyoDay } from './fetch-public.ts'
import { suumoPage, suumoUrl } from './suumo.ts'
import { collectRent } from './rental-source.ts'
import { collectSale, collectTowerRent, towerAsOf } from './sale-source.ts'
import { imageBatchSize, type Batch } from './collection-schema.ts'
import { activeSources } from '../src/collection-settings.ts'
const dir = process.env.REINFO_DATA_DIR || defaultDataDir
const wards = ['shinagawa', 'minato'] as const
const kinds = ['rent', 'sale'] as const
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'unavailable')
export async function compress(bytes: Buffer, plan: boolean) {
  const picture = sharp(bytes, { limitInputPixels: 25_000_000, failOn: 'error' })
  const m = await picture.metadata()
  if (!['jpeg', 'webp', 'png'].includes(m.format) || m.width < 60 || m.height < 45)
    throw Error('invalid image')
  return picture
    .rotate()
    .resize({
      width: plan ? 1600 : 1200,
      height: plan ? 1600 : 1200,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: plan ? 90 : 78 })
    .toBuffer()
}

export async function run(root = dir, catalog = resolve(import.meta.dirname, '../data'), reviewOnly = false) {
  const guard = storage(root)
  const store = new Store(root, catalog)
  const day = tokyoDay()
  // A saved edit takes effect at the next run. Share one snapshot across
  // the source selection, request pacing, list pagination and media queues.
  const settings = store.settings()
  const active = activeSources(settings)
  if (!active.count || !store.claim('daily', settings)) {
    store.close()
    return
  }
  const reader = new PublicReader(store, settings)
  const check = () => {
    guard.check()
    if (day !== tokyoDay()) throw Error('Tokyo calendar day changed')
    const space = statfsSync(root)
    if (space.bsize * space.bavail < 10e9) throw Error('insufficient SSD headroom')
  }
  const log = (...v: unknown[]) => console.log(new Date().toISOString(), ...v)
  const fail = (b: Batch, e: unknown) => {
    log(b.source, b.ward, b.kind, b.page, errorText(e))
    store.noteError(b, errorText(e))
  }
  const scope = (source: string, ward: string, kind: string): Batch => ({
    day,
    source,
    ward,
    kind,
    page: 1,
    total: 1,
  })
  async function towers() {
    for (const ward of wards)
      for (const kind of kinds) {
        if (!(kind === 'sale' ? active.towersSale : active.towersRent)) continue
        const b = scope('TOWERS.SELECT', ward, kind)
        if (store.done(b)) continue
        try {
          check()
          const rows = await (kind === 'sale' ? collectSale : collectTowerRent)(
            async (url) => {
              const text = await reader.text(url)
              check()
              b.asOf = towerAsOf(text)
              archive(root, b, text)
              return text
            },
            day,
            ward,
          )
          log(b.source, ward, kind, store.capture(b, rows))
        } catch (e) {
          fail(b, e)
        }
      }
  }
  async function rehouse() {
    if (!active.rehouse) return
    for (const ward of wards) {
      const b = scope('三井のリハウス', ward, 'rent')
      if (store.done(b)) continue
      try {
        check()
        const rows = await collectRent((url) => reader.text(url), day, ward)
        check()
        log(b.source, ward, b.kind, store.capture(b, rows))
      } catch (e) {
        fail(b, e)
      }
    }
  }
  async function suumo() {
    const maxPages = settings.listLimit
    const selected = (['condo', 'house', ...kinds] as const).filter((kind) => active[kind])
    if (!selected.length) return
    const scopes = wards.flatMap((ward) =>
      selected.map((kind) => ({
        ward,
        kind,
        b: scope('SUUMO', ward, kind),
        stop: false,
      })),
    )
    // Round-robin so a slow or incomplete search doesn't starve the other wards.
    for (let page = 1; page <= maxPages; page++) {
      for (const s of scopes) {
        if (s.stop || page > s.b.total) continue
        const b = s.b
        b.page = page
        const done = store.done(b)
        if (done) {
          b.total = done
          continue
        }
        try {
          check()
          const url =
            s.kind === 'condo'
              ? newCondoUrl(s.ward, page)
              : s.kind === 'house'
                ? newHouseUrl(s.ward, page)
                : suumoUrl(s.ward, s.kind, page)
          await reader.text(url, (html) => {
            check()
            const snapshot = (result: { total: number; skipped: number }) => {
              b.total = result.total
              b.skipped = result.skipped
              archive(root, b, html)
            }
            if (s.kind === 'condo' || s.kind === 'house') {
              const result = (s.kind === 'condo' ? newCondoPage : newHousePage)(html, s.ward, page)
              snapshot(result)
              log(b.source, s.ward, s.kind, page, b.total, store.captureNew(b, result.rows))
            } else {
              const result = suumoPage(html, s.ward, s.kind, day, page)
              snapshot(result)
              log(b.source, s.ward, s.kind, page, b.total, store.capture(b, result.rows))
            }
          })
        } catch (e) {
          s.stop = true
          fail(b, e)
        }
      }
      if (scopes.every((s) => s.stop || page >= s.b.total)) break
    }
    // Finish price coverage first. Share the list reader (including its host
    // clock, robots policy and pauses) instead of starting a parallel crawler.
    const complete = (kind: 'rent' | 'sale') =>
      scopes.filter((s) => s.kind === kind).every((s) => !s.stop && s.b.total <= maxPages)
    if (active.rentDetailLimit && complete('rent') && !store.paused('suumo.jp')) {
      if (!(await detailPages('rent'))) return
    }
    // Re-read today's remaining shared quota after the rental checks.
    if (active.sale && active.detailLimit && complete('sale') && !store.paused('suumo.jp'))
      await detailPages('sale')
  }
  async function detailPages(kind: 'rent' | 'sale') {
    const rent = kind === 'rent'
    const batch = scope('SUUMO', 'all', rent ? 'rent-detail' : 'detail')
    let read = 0,
      missing = 0,
      failed = 0,
      consecutive = 0,
      stopped = false
    const targets = rent ? store.rentWork(day, settings) : store.detailWork(day, active.detailLimit)
    const miss = (id: string, state: 'missing' | 'failed') =>
      rent ? store.missRentDetail(id, day, state) : store.missSaleDetail(id, day, state)
    for (const target of targets) {
      check()
      try {
        await reader.text(target.url, (html) => {
          check()
          archive(root, { ...batch, kind: target.id, page: 1 }, html)
          if (rent) store.saveRentDetail(target, day, html)
          else store.saveSaleDetail(target, day, html)
        })
        if (!read) store.clearDetailNetworkError(batch)
        read++
        consecutive = 0
      } catch (e) {
        const message = errorText(e)
        if (/^suumo\.jp HTTP (404|410)$/.test(message)) {
          miss(target.id, 'missing')
          missing++
          consecutive = 0
          continue
        }
        if (message === 'suumo.jp redirected to building') {
          miss(target.id, 'missing')
          missing++
        } else if (message.startsWith('SUUMO ')) {
          miss(target.id, 'failed')
          failed++
        } else if (
          /^suumo\.jp (redirect|missing-canonical|incomplete-detail|invalid-content)$/.test(message)
        ) {
          // This may be an interstitial. Leave the ad eligible for tomorrow,
          // and never infer that it expired based on this response.
          failed++
        } else {
          fail(batch, e)
          stopped = true
          break
        }
        if (++consecutive >= 3) {
          fail(batch, e)
          stopped = true
          break
        }
      }
    }
    log('SUUMO ' + kind + ' details', { read, missing, failed })
    return !stopped
  }
  let browsing = true
  async function photos() {
    if (!active.imageLimit) return
    const b = scope('SUUMO', 'all', 'media')
    const host = 'img01.suumo.com'
    let consecutive = 0
    for (;;) {
      const batchSize = imageBatchSize(store.tried(day), active.imageLimit)
      if (!batchSize || day !== tokyoDay()) return
      if (store.paused(host)) return
      check()
      if (statSync(guard.file).size > 300e9) {
        fail(b, Error('300 GB media budget'))
        return
      }
      const next = store.imageWork(day, batchSize, settings)
      if (!next.length) {
        if (!browsing) return
        // Later pages can add jobs even after the first batch drains.
        await delay(30_000)
        continue
      }
      const urls = new Set()
      for (const job of next) {
        if (urls.has(job.url)) continue
        urls.add(job.url)
        if (tokyoDay() !== day) return
        check()
        try {
          const bytes = await reader.read(job.url, true)
          const webp = await compress(bytes, job.kind === 'plan')
          if (tokyoDay() !== day) return
          check()
          store.saveImage(job, day, webp)
          await store.indexPlans()
          consecutive = 0
        } catch (e) {
          const error = errorText(e)
          if (store.paused(host) || error.includes('disallowed')) {
            fail(b, e)
            return
          }
          const permanent = /404|410|invalid image/.test(error)
          store.failImage(job, day, permanent)
          if (!permanent && ++consecutive >= 3) {
            fail(b, e)
            return
          }
        }
        if (tokyoDay() !== day) return
      }
    }
  }
  try {
    check()
    // A targeted catch-up never starts another listing crawl or touches other
    // sources. Require complete lists and the same lease, pacing and budgets.
    if (reviewOnly) {
      if (active.rentDetailLimit && store.rentalListsComplete(day) && !store.paused('suumo.jp')) {
        if (!(await detailPages('rent'))) process.exitCode = 1
      }
      return
    }
    store.pruneRequests(day)
    expire(root, day)
    log('start', day)
    const listingTasks = Promise.allSettled([towers(), rehouse(), suumo()]).finally(() => {
      browsing = false
    })
    const imageTask = photos()
    const finished = await Promise.allSettled([listingTasks, imageTask])
    for (const result of finished) if (result.status === 'rejected') throw result.reason
    const lists = await listingTasks
    for (const result of lists) if (result.status === 'rejected') throw result.reason
    const status = store.status()
    log('end', JSON.stringify(status))
    if (status.errors.length) process.exitCode = 1
  } finally {
    store.release('daily')
    store.close()
  }
}
if (import.meta.main) await run(undefined, undefined, process.argv.includes('--review-rentals'))
