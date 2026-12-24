// 运行：node --test design/observation.test.ts（Node 24，无网络或持久化）
// 一个来源、固定检索范围、同一种挂牌价（日元）。按时间顺序输入已校验的轮次。
// 行键是广告 ID，不是房号。null 表示看见广告但价格未定，缺行才表示未看见。
import assert from 'node:assert/strict'
import test from 'node:test'

type Quote = { day: string, yen: number }
type Ad = { seen: string, misses: number, quote?: Quote }
type Event =
  | { id: string, type: '改价', from: Quote, to: Quote }
  | { id: string, type: '疑似下架' | '重现', day: string }
type Result = '完整' | '部分' | '失败' | '未排入'
const tokyo = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' })
const threshold = 3

function watch() {
  const ads = new Map<string, Ad>()
  const events: Event[] = []
  let closedDay: string | undefined

  function observe(instant: string, result: Result, rows: Record<string, number | null> = {}) {
    const day = tokyo.format(new Date(instant))
    if (day === closedDay || result === '失败' || result === '未排入') return

    // 部分轮次中确实见到的广告也算观测。同一天同一广告只认第一次成功结果。
    for (const [id, yen] of Object.entries(rows)) {
      const prev = ads.get(id)
      if (prev?.seen === day) continue
      const ad: Ad = { seen: day, misses: 0 }
      if (prev?.misses === threshold) {
        events.push({ id, type: '重现', day })
      } else if (prev?.quote) {
        ad.quote = prev.quote
      }
      if (yen !== null) {
        const to = { day, yen }
        if (ad.quote && ad.quote.yen !== yen) {
          events.push({ id, type: '改价', from: ad.quote, to })
        }
        ad.quote = to
      }
      ads.set(id, ad)
    }

    // 只按完整轮次计缺席。到达阈值后冻结，直到重现，不从消失推断成交。
    if (result !== '完整') return
    closedDay = day
    for (const [id, ad] of ads) {
      if (ad.seen === day || ad.misses === threshold) continue
      ad.misses += 1
      if (ad.misses === threshold) events.push({ id, type: '疑似下架', day })
    }
  }
  return { ads, events, observe }
}

const noon = (day: number) => `2027-01-${String(day).padStart(2, '0')}T12:00:00+09:00`

test('东京零点换日，失败允许重试，重复的成功轮次不重复记账', () => {
  const { events, observe } = watch()
  observe('2027-01-01T14:59:00Z', '完整', { A: 200_000 })
  observe('2027-01-01T15:00:00Z', '失败')
  observe('2027-01-01T15:01:00Z', '完整', { A: 190_000 })
  observe(noon(2), '完整', { A: 180_000 })
  assert.deepEqual(events, [{
    id: 'A', type: '改价',
    from: { day: '2027-01-01', yen: 200_000 },
    to: { day: '2027-01-02', yen: 190_000 },
  }])
})

test('未知价不当作零，同价刷新最近已知日，改价只给出前后观测日', () => {
  const { events, observe } = watch()
  observe(noon(1), '完整', { A: null })
  observe(noon(2), '完整', { A: 190_000 })
  observe(noon(3), '完整', { A: 190_000 })
  observe(noon(4), '完整', { A: null })
  observe(noon(5), '完整', { A: 195_000 })
  assert.deepEqual(events, [{
    id: 'A', type: '改价',
    from: { day: '2027-01-03', yen: 190_000 },
    to: { day: '2027-01-05', yen: 195_000 },
  }])
})

test('连续三次完整轮次未见才疑似下架，重现时另起刊登期', () => {
  const { ads, events, observe } = watch()
  observe(noon(1), '完整', { A: 200_000 })
  observe(noon(2), '完整')
  observe(noon(2), '完整')
  observe(noon(3), '失败')
  observe(noon(4), '部分')
  observe(noon(5), '未排入')
  observe(noon(6), '完整')
  assert.equal(ads.get('A')?.misses, 2)
  assert.deepEqual(events, [])
  observe(noon(7), '完整')
  observe(noon(8), '完整')
  observe(noon(9), '完整', { A: 180_000 })
  observe(noon(10), '完整', { A: 175_000 })
  assert.deepEqual(events, [
    { id: 'A', type: '疑似下架', day: '2027-01-07' },
    { id: 'A', type: '重现', day: '2027-01-09' },
    { id: 'A', type: '改价',
      from: { day: '2027-01-09', yen: 180_000 },
      to: { day: '2027-01-10', yen: 175_000 } },
  ])
})

test('部分轮次见到即清零缺席，换广告 ID 不自动拼接或认定降价', () => {
  const { ads, events, observe } = watch()
  observe(noon(1), '完整', { A: 200_000 })
  observe(noon(2), '完整')
  observe(noon(3), '完整')
  observe(noon(4), '部分', { A: null })
  observe(noon(4), '完整', { B: 180_000 })
  observe(noon(5), '完整', { B: 180_000 })
  assert.equal(ads.get('A')?.misses, 1)
  assert.equal(ads.get('B')?.misses, 0)
  assert.deepEqual(events, [])
})
