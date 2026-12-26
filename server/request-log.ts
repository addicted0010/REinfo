// Only structured diagnostics are persisted. No URLs, header values, response
// bodies, arbitrary exception messages or credentials belong in this log.
export type RequestResource = 'list' | 'detail' | 'robots' | 'image' | 'image-robots'
export type RequestResult = {
  status: number | null
  elapsedMs: number
  bytes: number
  outcome: string
  code: string | null
  retryAfterMs: number | null
  parseIssue: string | null
}

export function requestResource(url: URL, type: 'robots' | 'page' | 'image'): RequestResource | undefined {
  if (url.hostname === 'img01.suumo.com') return type === 'robots' ? 'image-robots' : 'image'
  if (url.hostname !== 'suumo.jp') return
  if (type === 'robots') return 'robots'
  return /^\/(?:ms\/chuko\/.*\/nc_|chintai\/(?:jnc|bc)_)\d+\/$/.test(url.pathname) ? 'detail' : 'list'
}

// fetch() often only reports "fetch failed". Its cause (possibly an
// AggregateError) is where Node puts DNS, connection and timeout errors.
export function networkCode(error: unknown): string {
  const pending = [error]
  for (let i = 0; i < 8 && i < pending.length; i++) {
    const e = pending[i]
    if (!e || typeof e !== 'object') continue
    if (
      'code' in e &&
      typeof e.code === 'string' &&
      /^(?:E(?:AI_AGAIN|NOTFOUND|CONNREFUSED|CONNRESET|CONNABORTED|TIMEDOUT|PIPE|NETUNREACH|HOSTUNREACH|ADDRNOTAVAIL)|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|ABORTED)|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID)$/.test(
        e.code,
      )
    )
      return e.code
    if ('name' in e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return e.name
    if ('cause' in e) pending.push(e.cause)
    if (e instanceof AggregateError) pending.push(...e.errors.slice(0, 5))
  }
  return 'NETWORK_ERROR'
}

export function parseIssue(error: unknown) {
  const reason = error instanceof Error ? error.message : ''
  if (!reason.startsWith('SUUMO ')) return 'processing-failed'
  if (reason.includes('page number') || reason.includes('pagination') || reason.includes('page count'))
    return 'pagination'
  if (reason.includes('no reliable')) return 'unreliable-list'
  if (reason.includes('unexpected sale detail URL') || reason.includes('unexpected rental detail URL'))
    return 'canonical-mismatch'
  if (reason.includes('does not match listing')) return 'identity-mismatch'
  if (reason.includes('floor count')) return 'inconsistent-floor'
  if (reason.includes('conflicting')) return 'conflicting-fields'
  return 'invalid-page'
}
