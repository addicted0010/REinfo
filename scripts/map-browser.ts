import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type BrowserContext, type Page, type Response } from 'playwright-core'
import { parsePlaceURL, placeParts, type GooglePlace } from './map-confirm.ts'
import type { searchRate } from './map_search_rate.ts'

type Entry = { url: string; title: string }
type Failure = { status: 'error' | 'limited' | 'blocked' | 'paused'; reason: string }
export type BrowserResult =
  | { status: 'place'; place: GooglePlace }
  | { status: 'list'; entries: Entry[] }
  | { status: 'none' }
  | Failure

type Rate = ReturnType<typeof searchRate>
const origin = 'https://www.google.com'
const blocked: Failure = { status: 'blocked', reason: 'Google 地图需要验证或同意，已停止' }
const unreadable: Failure = { status: 'error', reason: '未能读取 Google 地图结果，保留重试' }

function placeLink(value: string) {
  if (!value.startsWith(origin + '/maps/place/') || /[\p{C}\\]/u.test(value)) return false
  const u = URL.parse(value)
  return !!u && u.origin === origin && /^\/maps\/place\/[^/]+/.test(u.pathname)
}

function destination(query: string) {
  if (placeLink(query)) return query
  if (!query.trim() || /[\p{C}:/\\?#]/u.test(query) || !/\p{L}/u.test(query)) return
  // Public search UI, with only the sanitized name and optional district.
  return origin + '/maps/search/' + encodeURIComponent(query) + '?hl=ja'
}

function retryAfter(value: string | undefined) {
  if (!value) return 0
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000)
  return seconds > 0 && Number.isSafeInteger(Date.now() + seconds * 1000) ? seconds : 0
}

// Read a single rendered panel in one turn. Google Maps can replace both the
// URL and its title/address while resolving even an apparently direct result.
function readPanel() {
  const text = (selector: string) => document.querySelector<HTMLElement>(selector)?.innerText?.trim() ?? ''
  const body = document.body?.innerText ?? ''
  const denied = !!document.querySelector('#captcha-form, iframe[src*="recaptcha"], form[action*="consent.google"]') ||
    /異常なトラフィック|unusual traffic|ロボットではないこと|Before you continue to Google/i.test(body)
  const links = document.querySelectorAll<HTMLAnchorElement>('[role=feed] a[aria-label][href*="/maps/place/"]')
  return {
    url: location.href,
    denied,
    title: text('h1'),
    address: text('button[data-item-id="address"]'),
    category: text('button[jsaction*="category"]'),
    entries: Array.from(links, (a) => ({ url: a.href, title: a.getAttribute('aria-label')!.trim() })),
    empty: /見つかりませんでした|一致する結果がありません|could(?: not|n.t) find|no results found/i.test(body),
  }
}

function classify(panel: ReturnType<typeof readPanel>): BrowserResult | undefined {
  const { url, title, address, category, entries } = panel
  const page = new URL(url)
  if (panel.denied || /\/sorry\/|captcha/.test(page.pathname) || page.hostname.startsWith('consent.')) return blocked
  if (page.origin !== origin) return unreadable
  if (placeLink(url)) {
    // Numbered Japanese building links often put the whole postal address
    // before the place name in the URL, with no separate address button.
    const hasAddress = address || placeParts(title).addr || placeParts(parsePlaceURL(url)?.label ?? '').addr
    if (hasAddress && title && title !== 'Google Maps' && title !== 'Google マップ')
      return { status: 'place', place: { url, title, address, category } }
    return
  }
  if (!page.pathname.startsWith('/maps/search/')) return
  if (entries.length) {
    // Never turn an incomplete list into an apparent unique hit.
    if (entries.some((e) => !e.title || !placeLink(e.url))) return
    return { status: 'list', entries }
  }
  if (panel.empty) return { status: 'none' }
}

async function readResult(page: Page, url: string): Promise<BrowserResult> {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 })
  if (!response?.ok()) return unreadable
  const start = Date.now()
  let previous = ''
  let stableSince = start
  while (Date.now() - start < 12_000) {
    await sleep(250)
    const panel = await page.evaluate(readPanel)
    const result = classify(panel)
    if (result?.status === 'blocked' || result?.status === 'error') return result
    const signature = JSON.stringify(result) ?? ''
    if (signature !== previous) {
      previous = signature
      stableSince = Date.now()
    }
    if (result && page.url() === panel.url && Date.now() - start >= 1500 && Date.now() - stableSince >= 650)
      return result
  }
  return unreadable
}

// Both search and opening an entry from a list need their own shared permit.
export async function searchMaps(context: BrowserContext, rate: Rate, query: string): Promise<BrowserResult> {
  const url = destination(query)
  if (!url) return { status: 'error', reason: '地图检索词或地点链接不符合要求' }
  // Never read a previous query's DOM or marker when a navigation fails.
  const page = await context.newPage().catch(() => undefined)
  if (!page) return unreadable
  try {
    let permit = rate.take()
    while (permit.state === 'wait') {
      if (permit.waitMs > 10_000)
        return { status: 'limited', reason: `检索冷却中，至少等待 ${Math.ceil(permit.waitMs / 1000)} 秒` }
      await sleep(permit.waitMs)
      permit = rate.take()
    }
    if (permit.state === 'paused') return { status: 'paused', reason: '今日已达限流暂停条件' }

    let result: BrowserResult = unreadable
    let retry = 0
    try {
      const stop = new Promise<Failure>((resolve) => {
        page.on('response', (r: Response) => {
          if (r.status() === 429) {
            retry = retryAfter(r.headers()['retry-after'])
            resolve({ status: 'limited', reason: 'Google 地图返回 HTTP 429，已停止' })
          } else if (r.status() === 403 && (r.request().isNavigationRequest() || r.url().startsWith(origin + '/maps/'))) {
            resolve(blocked)
          }
        })
      })
      result = await Promise.race([stop, readResult(page, url)])
    } catch {
      result = unreadable
    } finally {
      const ok = result.status === 'place' || result.status === 'list' || result.status === 'none'
      rate.finish(permit.id, result.status === 'limited' ? 'limited' : ok ? 'ok' : 'error', retry)
    }
    return result
  } finally {
    await page.close().catch(() => {})
  }
}

export async function openMapBrowser(rate: Rate) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ locale: 'ja-JP' })
    return {
      search: (query: string) => searchMaps(context, rate, query),
      close: () => browser.close(),
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}
