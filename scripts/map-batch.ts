import { parseArgs } from 'node:util'
import { buildingName } from '../src/building-name.ts'

type Search = { district: string; name: string }
type Days = Record<string, string>
// Local daily budget with 20% headroom. Request throttling is handled separately.
export const DEFAULT_DAILY_LIMIT = 1800
export const tokyoDay = (date: Date) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
export const reviewKey = (item: Search) => item.district + '/' + buildingName(item.name)

export function positiveCount(input: string) {
  const n = Number(input)
  if (!/^[1-9]\d*$/.test(input) || !Number.isSafeInteger(n)) throw Error('请输入正整数')
  return n
}

function validateDay(value: string, today: string) {
  const date = new Date(value + 'T00:00:00Z')
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value ||
    value > today
  )
    throw Error('请选择有效的东京分配日期 YYYY-MM-DD，不能晚于今天')
}

export function batchOptions(args: string[], today: string) {
  const { values } = parseArgs({
    args,
    options: {
      daily: { type: 'boolean' },
      'all-pending': { type: 'boolean' },
      limit: { type: 'string' },
      next: { type: 'string' },
      checked: { type: 'string' },
      'assigned-day': { type: 'string' },
    },
  })
  if (values['all-pending'] && values.limit !== undefined) throw Error('--all-pending 不能与 --limit 同用')
  if (values['assigned-day'] !== undefined && values.checked === undefined)
    throw Error('--assigned-day 仅用于 --checked')
  const assignedDay = values['assigned-day'] ?? today
  validateDay(assignedDay, today)
  const limit = values.limit === undefined ? DEFAULT_DAILY_LIMIT : positiveCount(values.limit)
  return {
    daily: !!values.daily || !!values['all-pending'] || values.limit !== undefined || values.next !== undefined,
    limit: values['all-pending'] ? Infinity : limit,
    next: values.next === undefined ? undefined : positiveCount(values.next),
    checkedFile: values.checked,
    assignedDay,
  }
}

// Assignments are a local work list. Only explicit check-ins count as searches.
// Keep slots for resolved names and count checks carried in from yesterday once.
export function dailyBatch(
  queue: Search[],
  leads: Set<string>,
  assigned: Days,
  day: string,
  limit = DEFAULT_DAILY_LIMIT,
  checked: Days = {},
) {
  const fresh = [...new Set(queue.map(reviewKey))].filter((key) => assigned[key] !== day && !checked[key])
  if (limit === Infinity) return { ...assigned, ...Object.fromEntries(fresh.map((key) => [key, day])) }
  const today = new Set(Object.keys(assigned).filter((key) => assigned[key] === day))
  for (const key of Object.keys(checked)) if (checked[key] === day) today.add(key)
  const available = limit - today.size
  if (available <= 0) return assigned
  const reserved = Math.max(0, Math.floor(limit / 2) - [...today].filter((k) => leads.has(k)).length)
  const selected = new Set(fresh.filter((key) => leads.has(key)).slice(0, Math.min(available, reserved)))
  for (const key of fresh) {
    if (selected.size >= available) break
    selected.add(key)
  }
  return { ...assigned, ...Object.fromEntries(Array.from(selected, (key) => [key, day])) }
}

// Always expose the entire work list, including assignments above a reduced cap.
export function pendingToday<T extends Search>(queue: T[], assigned: Days, checked: Days, day: string) {
  return queue.filter((r) => {
    const key = reviewKey(r)
    return assigned[key] === day && !checked[key]
  })
}

export function batchWindow<T extends Search>(
  queue: T[],
  assigned: Days,
  checked: Days,
  day: string,
  limit = DEFAULT_DAILY_LIMIT,
  next?: number,
) {
  const today = pendingToday(queue, assigned, checked, day)
  const checkedToday = Object.values(checked).filter((date) => date === day).length
  const eligible = today.slice(0, Math.max(0, limit - checkedToday))
  return { today, checkedToday, eligible, batch: eligible.slice(0, next) }
}

export function recordChecks(assigned: Days, checked: Days, day: string, keys: unknown, assignedDay = day) {
  validateDay(assignedDay, day)
  if (
    !Array.isArray(keys) ||
    keys.some((key) => typeof key !== 'string' || !Object.hasOwn(assigned, key) || assigned[key] !== assignedDay)
  )
    throw Error('请只提交指定分配日已分配且实际检索过的楼名键数组')
  // Retrying a batch after midnight must not change an existing search date.
  return { ...Object.fromEntries(keys.map((key) => [key, day])), ...checked }
}
