// Accept short labelled identifiers such as N2. A lone floor, a masked
// suffix (10X) or a broker's unlabelled number is not a room identifier.
export function roomNumber(value?: string) {
  const s = (value ?? '')
    .normalize('NFKC')
    .replace(/[\s\u200b]/g, '')
    .replace(/[‐‑‒–—−]/g, '-')
    .toUpperCase()
    .replace(/^#/, '')
    .replace(/(?:号室|号)$/, '')
  if (/^\d{1,3}F$/.test(s) || !/[1-9]/.test(s) || s.includes('X')) return null
  if (!/^(?:[A-Z]-?\d|(?:[A-Z]-?)?\d{2,5}[A-Z]?)$/.test(s)) return null
  return s.replace(/^([A-Z])-/, '$1')
}
