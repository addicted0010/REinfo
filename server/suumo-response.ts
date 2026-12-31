import { load, HtmlLimitError } from '../src/html.ts'

// Classify the destination without following it or saving its query string.
export function redirectKind(url: URL, location: string | null) {
  const target = location?.trim() && URL.parse(location, url)
  if (!target || !/^https?:$/.test(target.protocol)) return 'redirect'
  if (/\/(?:maintenance|maintenance_page)(?:[./]|$)/i.test(target.pathname)) return 'maintenance'
  if (
    /(?:^|\.)captcha-delivery\.com$/i.test(target.hostname) ||
    /\/(?:captcha|challenge|verify|verification|login|sign[-_]?in)(?:[./]|$)/i.test(target.pathname)
  )
    return 'verification'
  if (
    target.origin === url.origin &&
    !target.username &&
    !target.password &&
    /^\/library(?:\/|$)/.test(target.pathname)
  )
    return 'listing-redirect'
  return 'redirect'
}

// Check access interstitials before treating a 200 response as property data.
// Do not interpret words in ad copy or footer links as site-wide messages.
export function pageProblem(url: URL, contentType: string | null, body: Buffer) {
  const html = body.toString('utf8')
  let $
  try {
    $ = load(html)
  } catch (error) {
    if (error instanceof HtmlLimitError) return 'invalid-content'
    throw error
  }
  const title = $('title').first().text().trim()
  const headings = [title, $('h1').first().text()]
  if (!$('tr > th, .property_unit, .cassetteitem').length) {
    $('script, style').remove()
    headings.push($.text().slice(0, 500))
  }
  const notice = headings.join(' ').normalize('NFKC').replace(/\s+/g, ' ')
  if (
    /captcha-delivery\.com|ロボットではないことを確認/i.test(html.slice(0, 8000)) ||
    /access denied|just a moment|forbidden|captcha|verify you are human|本人確認|ログインが必要/i.test(notice)
  )
    return 'verification'
  if (/メンテナンス(?!済)|アクセスが集中|maintenance|temporarily unavailable/i.test(notice)) return 'maintenance'
  if (
    (contentType && !/^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(contentType)) ||
    !$('html, head, title, body, link[rel="canonical"]').length
  )
    return 'invalid-content'

  if (!/^\/ms\/chuko\/.*\/nc_\d+\/$/.test(url.pathname)) {
    // Each list parser verifies its own page layout, including valid empty searches.
    return title ? undefined : 'invalid-content'
  }
  if (!$('link[rel="canonical"]').attr('href')?.trim()) return 'missing-canonical'
  // Only check the identity fields required by saleDetail. Floor, direction
  // and photos can legitimately be missing from a published listing.
  const keys = new Set<string>()
  for (const cell of $('tr > th').toArray()) {
    const value = $(cell).next('td').text().trim()
    if (value && !/^[-―ー]+$/.test(value)) {
      keys.add($(cell).text().normalize('NFKC').replace(/[\s\u200b]/g, '').replace(/ヒント$/, ''))
    }
  }
  if (
    !keys.has('物件名') ||
    !keys.has('間取り') ||
    !keys.has('専有面積') ||
    !(keys.has('住所') || keys.has('所在地'))
  )
    return 'incomplete-detail'
}
