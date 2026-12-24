export function formatPageId(number: number, prefix: 'RE' | 'NB' = 'RE') {
  return prefix + '-' + String(number).padStart(6, '0')
}

// Require a prefix so an ordinary room number never becomes a page lookup.
export function normalizeIdQuery(raw: string) {
  const match = raw
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .match(/^(?:ID\s*[:#]?\s*)?(RE|NB)\s*[-‐‑–]?\s*(\d+)$/)
  if (!match) return ''
  const number = Number(match[2])
  return Number.isSafeInteger(number) && number > 0
    ? formatPageId(number, match[1] === 'NB' ? 'NB' : 'RE')
    : ''
}
