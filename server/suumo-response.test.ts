import assert from 'node:assert/strict'
import test from 'node:test'
import { pageProblem, redirectKind } from './suumo-response.ts'

const list = new URL('https://suumo.jp/ms/chuko/tokyo/sc_minato/')
const detail = new URL('nc_1234/', list)
const check = (html: string, url = detail, type: string | null = 'text/html; charset=utf-8') =>
  pageProblem(url, type, Buffer.from(html))

test('redirects distinguish maintenance and verification from a same-origin building page', () => {
  assert.equal(redirectKind(detail, '/maintenance.html?ref=listing'), 'maintenance')
  assert.equal(redirectKind(detail, 'https://suumo.jp/error/MAINTENANCE.html'), 'maintenance')
  assert.equal(redirectKind(detail, '/login/?next=/library/'), 'verification')
  assert.equal(redirectKind(detail, 'https://geo.captcha-delivery.com/'), 'verification')
  assert.equal(redirectKind(detail, '/library/tokyo/sc_minato/'), 'listing-redirect')
  for (const destination of [
    null,
    'https://',
    '//example.org/library/',
    'https://user@suumo.jp/library/',
    '/library_other/',
    '/?next=/maintenance.html',
  ])
    assert.equal(redirectKind(detail, destination), 'redirect')
})

test('maintenance, challenge and unexpected content are distinct even with HTTP 200', () => {
  for (const url of [list, detail]) {
    assert.equal(check('<title>システムメンテナンスのお知らせ</title>', url), 'maintenance')
    assert.equal(check('<title>SUUMO</title><body>アクセスが集中しています</body>', url), 'maintenance')
    assert.equal(check('<title>Just a moment...</title>', url), 'verification')
    assert.equal(check('<h1>ロボットではないことを確認してください</h1>', url), 'verification')
    assert.equal(check('<title>SUUMO</title>', url, 'application/json'), 'invalid-content')
    assert.equal(check('', url), 'invalid-content')
    assert.equal(check('unexpected', url, null), 'invalid-content')
  }
})

test('a listing description and footer links do not signal an interstitial', () => {
  const html = `<title>港区 中古マンション</title>
    <div class="property_unit">メンテナンス費用込み</div>
    <a href="/maintenance.html">メンテナンス中のご案内</a><a href="/login/">ログイン</a>`
  assert.equal(check(html, list), undefined)
  assert.equal(check(html, list, null), undefined)
})

test('detail-only structure checks require a canonical and identity fields, not optional attributes', () => {
  const canonical = `<link href="${detail.href}" rel="canonical">`
  const specs = `<table><tr><th>物件名</th><td>テスト</td><th>間取り</th><td>1LDK</td></tr>
    <tr><th>専有面積<a>ヒント</a></th><td>50㎡</td><th>所 在 地</th><td>東京都港区</td></tr></table>`
  const html = '<title>中古マンション</title>' + canonical + specs
  assert.equal(check(html), undefined)
  assert.equal(check(html.replace('所 在 地', '住所'), detail, 'application/xhtml+xml'), undefined)
  assert.equal(check(html.replace(canonical, '<!--' + canonical + '-->')), 'missing-canonical')
  assert.equal(check(html.replace(detail.href, '')), 'missing-canonical')
  assert.equal(check(html.replace('50㎡', '')), 'incomplete-detail')
  assert.equal(check(html.replace(specs, '<div>物件名 間取り 専有面積 所在地</div>')), 'incomplete-detail')
})
