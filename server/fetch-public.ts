import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import robots from 'robots-parser'
import type { Store } from './store.ts'
import { validImage } from './suumo.ts'
import { mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
import type { Batch } from './collection-schema.ts'

const agent = 'REInfo/0.3 (personal property monitor)'
const gaps = new Map([
  ['suumo.jp', 20000],
  ['towers.select', 6000],
  ['www.rehouse.co.jp', 6000],
  ['img01.suumo.com', 7000],
])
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
  private rules = new Map<string, ReturnType<typeof robots>>()
  private next = new Map<string, number>()
  constructor(store: Store) {
    this.store = store
    setDefaultAutoSelectFamilyAttemptTimeout(4000)
  }

  private async bytes(u: URL, resource: 'robots' | 'page' | 'image') {
    const host = u.hostname
    const refusal = this.store.paused(host)
    if (refusal) throw Error(host + ' paused: ' + refusal)
    const ms = this.next.get(host) ?? 0
    if (ms > Date.now()) await delay(ms - Date.now())
    const gap = Math.max(gaps.get(host)!, 1000 * (this.rules.get(host)?.getCrawlDelay('REInfo') || 0))
    this.next.set(host, Date.now() + gap)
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
    if (
      [401, 403, 429].includes(response.status) ||
      (response.status === 503 && response.headers.has('retry-after'))
    ) {
      const retry = response.headers.get('retry-after') || '0'
      const retryAt = Number.isFinite(+retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry) || 0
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
      await response.body?.cancel()
      if (resource === 'robots' && response.status === 404) return Buffer.alloc(0)
      if (response.status >= 300 && response.status < 400) throw Error(host + ' redirected')
      throw Error(host + ' HTTP ' + response.status)
    }
    const size = resource === 'image' ? 8e6 : resource === 'robots' ? 1e6 : 14e6
    const chunks: Buffer[] = []
    let n = 0
    for await (const chunk of response.body) {
      n += chunk.length
      if (n > size) throw Error('response too large')
      chunks.push(Buffer.from(chunk))
    }
    const buffer = Buffer.concat(chunks)
    const htmlInsteadOfImage =
      resource === 'image' &&
      (/^text\/html/i.test(response.headers.get('content-type') || '') ||
        /^\s*<(?:!doctype\s+html|html\b)/i.test(buffer.toString('utf8', 0, 160)))
    if (
      htmlInsteadOfImage ||
      (resource !== 'image' &&
        /captcha-delivery\.com|<title[^>]*>\s*(Access Denied|Just a moment|Forbidden)|ロボットではないことを確認/i.test(
          buffer.toString('utf8', 0, 8000),
        ))
    ) {
      this.store.pause(host, 'verification required', Number.MAX_SAFE_INTEGER)
      throw Error(host + ' verification required')
    }
    return buffer
  }
  async read(raw: string, image = false) {
    const u = new URL(raw)
    const host = u.hostname
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      !gaps.has(host) ||
      (image ? !validImage(raw) : host === 'img01.suumo.com')
    )
      throw Error('unsupported source')
    if (!this.rules.has(host)) {
      const url = new URL('/robots.txt', u)
      const bytes = await this.bytes(url, 'robots')
      const body = bytes.toString('utf8')
      if (/<html|<!doctype/i.test(body)) throw Error('unexpected robots response')
      const policy = robots(url.href, body)
      this.rules.set(host, policy)
      this.next.set(
        host,
        Math.max(this.next.get(host)!, Date.now() + (policy.getCrawlDelay('REInfo') || 0) * 1000),
      )
    }
    if (!this.rules.get(host)?.isAllowed(u.href, 'REInfo')) throw Error(host + ' path disallowed')
    return this.bytes(u, image ? 'image' : 'page')
  }
  async text(url: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.read(url)).toString('utf8')
      } catch (error) {
        const transient =
          error instanceof Error &&
          (/^fetch failed$| HTTP 50[0234]$|terminated/.test(error.message) || error.name === 'TimeoutError')
        if (!transient || attempt >= 2 || this.store.paused(new URL(url).hostname)) throw error
        await delay(30_000 * (attempt + 1))
      }
    }
  }
}
