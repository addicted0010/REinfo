import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import timers from 'node:timers/promises'
import robots from 'robots-parser'
import type { Store } from './store.ts'
import { networkCode, parseIssue, requestResource, type RequestResult } from './request-log.ts'
import { pageProblem, redirectKind } from './suumo-response.ts'
import { validImage } from './suumo.ts'
import { mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
import type { Batch } from './collection-schema.ts'
import { activeSources } from '../src/collection-settings.ts'

const agent = 'REInfo/0.3 (personal property monitor)'
export const imageMaintenanceWaits = [60 * 60_000, 120 * 60_000] as const
class TransientError extends Error {}

export const tokyoDay = (at = new Date()) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(at)
export function expire(root: string, day: string) {
  const dir = join(root, 'raw')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      /^\d{4}-\d\d-\d\d$/.test(entry.name) &&
      Date.parse(day) - Date.parse(entry.name) >= 30 * 86400000
    )
      rmSync(join(dir, entry.name), { recursive: true })
  }
}
export function archive(root: string, b: Batch, html: string) {
  if (!['SUUMO', 'TOWERS.SELECT'].includes(b.source)) return
  const dir = join(root, 'raw', b.day)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, [b.source, b.ward, b.kind, b.page].join('-') + '.html.gz')
  writeFileSync(file + '.part', gzipSync(html, { level: 5 }), { mode: 0o600 })
  renameSync(file + '.part', file)
}

export class PublicReader {
  private store: Store
  private day?: string
  private gaps = new Map<string, number>()
  private rules = new Map<string, ReturnType<typeof robots>>()
  private next = new Map<string, number>()
  constructor(store: Store, settings = store.settings(), day?: string) {
    this.store = store
    this.day = day
    const active = activeSources(settings)
    // The map is also the host allowlist, checked before loading robots.txt.
    if (active.rent || active.sale || active.condo || active.house)
      this.gaps.set('suumo.jp', settings.pageSeconds * 1000)
    if (active.imageLimit) this.gaps.set('img01.suumo.com', settings.imageSeconds * 1000)
    if (active.towersRent || active.towersSale) this.gaps.set('towers.select', settings.towersSeconds * 1000)
    if (active.rehouse) this.gaps.set('www.rehouse.co.jp', settings.rehouseSeconds * 1000)
    setDefaultAutoSelectFamilyAttemptTimeout(4000)
  }

  private async bytes(
    u: URL,
    resource: 'robots' | 'page' | 'image',
    attempt: number,
    consume?: (html: string) => void,
  ) {
    const host = u.hostname
    const refusal = this.store.paused(host)
    if (refusal) throw Error(host + ' paused: ' + refusal)
    const ms = this.next.get(host) ?? 0
    if (ms > Date.now()) await timers.setTimeout(ms - Date.now())
    const gap = Math.max(this.gaps.get(host)!, 1000 * (this.rules.get(host)?.getCrawlDelay('REInfo') || 0))
    const started = Date.now()
    // A host delay or a sleeping Mac can take us past Tokyo midnight.
    const day = tokyoDay(new Date(started))
    if (this.day && this.day !== day) throw Error('Tokyo calendar day changed')
    const kind = requestResource(u, resource)
    const id =
      kind &&
      this.store.startRequest(
        day,
        started,
        kind,
        attempt,
        kind === 'detail' && u.pathname.startsWith('/chintai/'),
      )
    const result: RequestResult = {
      status: null,
      elapsedMs: 0,
      bytes: 0,
      outcome: 'network',
      code: null,
      retryAfterMs: null,
      parseIssue: null,
    }
    this.next.set(host, Date.now() + gap)
    try {
      const body = await this.download(u, resource, result, day)
      result.elapsedMs = Math.max(0, Date.now() - started)
      result.outcome = 'ok'
      // Keep the response and the validation of that very page together.
      // A concurrent image download cannot take ownership of this request.
      try {
        consume?.(body.toString('utf8'))
      } catch (error) {
        result.parseIssue = parseIssue(error)
        throw error
      }
      return body
    } catch (error) {
      if (result.outcome !== 'network') throw error
      result.code = networkCode(error)
      const Failure = /^(CERT_|ERR_TLS|AbortError)/.test(result.code) ? Error : TransientError
      throw new Failure(host + ' network ' + result.code, { cause: error })
    } finally {
      if (result.outcome !== 'ok') result.elapsedMs = Math.max(0, Date.now() - started)
      if (id != null) this.store.finishRequest(id, result)
    }
  }

  private async download(u: URL, resource: 'robots' | 'page' | 'image', result: RequestResult, day: string) {
    const host = u.hostname
    const response = await fetch(u, {
      headers: {
        'User-Agent': agent,
        Accept:
          resource === 'image'
            ? 'image/jpeg,image/webp,image/png'
            : resource === 'robots'
              ? 'text/plain,*/*'
              : 'text/html',
      },
      // A removed listing can redirect to the building or search page.
      // Never follow it or retry it as if it were a network outage.
      redirect: 'manual',
      signal: AbortSignal.timeout(45000),
    })
    result.status = response.status
    const retry = response.headers.get('retry-after')
    if (retry) {
      const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      if (Number.isSafeInteger(ms)) result.retryAfterMs = Math.max(0, ms)
    }
    const retryAt = Math.min(Number.MAX_SAFE_INTEGER, Date.now() + (result.retryAfterMs ?? 0))
    const reject = (problem: string): never => {
      result.outcome = problem
      if (problem === 'maintenance') {
        // The current request is still pending in the journal until finally.
        const wait =
          host === 'img01.suumo.com'
            ? (imageMaintenanceWaits[this.store.imageMaintenanceCount(day)] ?? 3600000)
            : 3600000
        this.store.pause(host, 'maintenance', Math.max(Date.now() + wait, retryAt))
      }
      if (problem === 'verification') this.store.pause(host, 'verification required', Number.MAX_SAFE_INTEGER)
      throw Error(
        host +
          ' ' +
          (problem === 'verification'
            ? 'verification required'
            : problem === 'listing-redirect'
              ? 'redirected to building'
              : problem),
      )
    }
    if (
      [401, 403, 429].includes(response.status) ||
      (response.status === 503 && response.headers.has('retry-after'))
    ) {
      this.store.pause(
        host,
        'HTTP ' + response.status,
        response.status === 429
          ? Math.max(Date.now() + 86400000, retryAt)
          : response.status === 503
            ? Math.max(Date.now() + 60_000, retryAt)
            : Number.MAX_SAFE_INTEGER,
      )
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      if (resource === 'robots' && response.status === 404) return Buffer.alloc(0)
      if (response.status >= 300 && response.status < 400)
        reject(redirectKind(u, response.headers.get('location')))
      if (response.ok) reject('invalid-content')
      result.outcome = 'http'
      const Failure = [500, 502, 503, 504].includes(response.status) ? TransientError : Error
      throw new Failure(host + ' HTTP ' + response.status)
    }
    const size = resource === 'image' ? 8e6 : resource === 'robots' ? 1e6 : 14e6
    const chunks: Buffer[] = []
    for await (const chunk of response.body) {
      result.bytes += chunk.length
      if (result.bytes > size) reject('too-large')
      chunks.push(Buffer.from(chunk))
    }
    const buffer = Buffer.concat(chunks)
    const mime = response.headers.get('content-type')
    if (resource === 'page' && host === 'suumo.jp') {
      const problem = pageProblem(u, mime, buffer)
      if (problem) reject(problem)
    } else if (resource === 'image') {
      if (
        /^text\/html/i.test(mime || '') ||
        /^\s*<(?:!doctype\s+html|html\b)/i.test(buffer.toString('utf8', 0, 160))
      )
        reject('verification')
    } else if (
      /captcha-delivery\.com|<title[^>]*>\s*(Access Denied|Just a moment|Forbidden)|ロボットではないことを確認/i.test(
        buffer.toString('utf8', 0, 8000),
      )
    ) {
      reject('verification')
    }
    if (resource === 'robots' && /<html|<!doctype/i.test(buffer.toString('utf8'))) reject('invalid-content')
    return buffer
  }

  read(raw: string, image = false) {
    return this.request(raw, image, { robots: 0, page: 0 })
  }

  private async request(
    raw: string,
    image: boolean,
    attempts: { robots: number; page: number },
    consume?: (html: string) => void,
  ) {
    const u = new URL(raw)
    const host = u.hostname
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      !this.gaps.has(host) ||
      (image ? !validImage(raw) : host === 'img01.suumo.com')
    )
      throw Error('unsupported source')
    if (!this.rules.has(host)) {
      const url = new URL('/robots.txt', u)
      const bytes = await this.bytes(url, 'robots', ++attempts.robots)
      const body = bytes.toString('utf8')
      const policy = robots(url.href, body)
      this.rules.set(host, policy)
      this.next.set(
        host,
        Math.max(this.next.get(host)!, Date.now() + (policy.getCrawlDelay('REInfo') || 0) * 1000),
      )
    }
    if (!this.rules.get(host)?.isAllowed(u.href, 'REInfo')) throw Error(host + ' path disallowed')
    return this.bytes(u, image ? 'image' : 'page', ++attempts.page, consume)
  }
  async text(url: string, consume?: (html: string) => void) {
    const attempts = { robots: 0, page: 0 }
    const detail = requestResource(new URL(url), 'page') === 'detail'
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.request(url, false, attempts, consume)).toString('utf8')
      } catch (error) {
        if (
          detail ||
          !(error instanceof TransientError) ||
          attempt >= 2 ||
          this.store.paused(new URL(url).hostname)
        )
          throw error
        await timers.setTimeout(30_000 * (attempt + 1))
      }
    }
  }
}
