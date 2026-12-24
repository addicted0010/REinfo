import { createContext, useContext, useRef } from 'react'
import { Copy } from 'lucide-react'
import { useI18n } from './i18n'
import './listing-id.css'

export const CopyNotice = createContext<(text: string) => void>(() => {})

// LAN and Tailscale HTTP origins may not expose navigator.clipboard. Select the
// visible ID itself so manual copying still works when browser policy blocks both paths.
async function copyValue(code: HTMLElement, value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      /* Fall through to copying the visible selection. */
    }
  }
  if (!code.isConnected || code.textContent !== value) return false
  const selection = window.getSelection()
  if (!selection) return false
  const range = document.createRange()
  range.selectNodeContents(code)
  selection.removeAllRanges()
  selection.addRange(range)
  try {
    if (selection.toString() === value && document.execCommand('copy')) {
      selection.removeAllRanges()
      return true
    }
  } catch {
    /* Leave the selection available for a manual copy. */
  }
  return false
}

export function ListingId({ value, compact = false }: { value: string; compact?: boolean }) {
  const { t } = useI18n()
  const notify = useContext(CopyNotice)
  const ref = useRef<HTMLElement>(null)
  const label = t('复制 ID', 'IDをコピー')
  return (
    <button
      type="button"
      className={'listing-id' + (compact ? ' listing-id-compact' : '')}
      aria-label={label + ' ' + value}
      title={label}
      onClick={async (event) => {
        event.stopPropagation()
        if (!ref.current) return
        const copied = await copyValue(ref.current, value)
        notify(
          copied
            ? t('已复制 ID ', 'コピーしたID ') + value
            : t('请长按或选中 ID 手动复制', 'IDを長押しするか、選択してコピーしてください'),
        )
      }}
    >
      <span aria-hidden="true">ID</span>
      <code ref={ref} dir="ltr">
        {value}
      </code>
      <Copy aria-hidden="true" size={compact ? 13 : 14} />
    </button>
  )
}
