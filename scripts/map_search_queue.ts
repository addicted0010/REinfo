// No external searches. Run --daily --next 80 to export a manual batch.
import { randomBytes } from 'node:crypto'
import { locationLabel } from '../src/locations.ts'
import { mkdir, readFile } from 'node:fs/promises'
import { batchOptions, batchWindow, dailyBatch, recordChecks, reviewKey, tokyoDay } from './map-batch.ts'
import {
  checksFile, csvCell, days, historyFile, listingRows, loadReferences, localDir as dir,
  mapCatalog, openCatalog, save, verified as done,
} from './map-catalog.ts'

const now = new Date()
const day = tokyoDay(now)
const { daily, limit, next, checkedFile, assignedDay } = batchOptions(process.argv.slice(2), day)
await mkdir(dir, { recursive: true, mode: 0o700 })
const { db } = openCatalog()
const catalog = await loadReferences().then((refs) => mapCatalog(listingRows(db), refs)).finally(() => db.close())
const { matched, groups, leads, total, queue } = catalog
let assigned = await days(dir, historyFile)
let checked = await days(dir, checksFile)
// Validate against the previous assignment before selecting or reassigning any names.
if (checkedFile !== undefined) {
  const keys: unknown = JSON.parse(await readFile(checkedFile, 'utf8'))
  checked = recordChecks(assigned, checked, day, keys, assignedDay)
  await save(dir, checksFile, JSON.stringify(checked, null, 2) + '\n')
}
const pending = queue.filter((r) => !done.has(reviewKey(r)) && !checked[reviewKey(r)])
if (daily) {
  assigned = dailyBatch(pending, leads, assigned, day, limit, checked)
  await save(dir, historyFile, JSON.stringify(assigned, null, 2) + '\n')
}
const { today, checkedToday, eligible, batch } = batchWindow(pending, assigned, checked, day, limit, next)
const status = queue.map((r) => {
  const key = reviewKey(r)
  return done.has(key) ? 'verified' : checked[key] ? 'searched' : 'new'
})
if (next !== undefined) {
  const output = batch.map(({ name, district, count, precision }) => {
    const key = reviewKey({ district, name })
    return { key, name, district, count, floors: [...groups.get(key)!.floors], precision, assignedDay: day }
  })
  await save(dir, 'map-next.json', JSON.stringify(output, null, 2) + '\n')
}
if (daily)
  console.table(batch.map(({ name, district, count, precision }) => ({ name, district, count, precision })))
const assignedToday = Object.values(assigned).filter((date) => date === day).length
const progress = `今日已检索 ${checkedToday} 组，已分配 ${assignedToday} 组（其中待查 ${today.length} 组），今日可导出 ${eligible.length} 组，共待首次检索 ${pending.length} 组`
console.log(progress)
const picks = new Set(today)
const indices = queue.flatMap((row, i) => (picks.has(row) ? [i] : []))
const nonce = randomBytes(18).toString('base64url')
const date = now.toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo', hour12: false })
const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>待核对楼名 · RE Info</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:auto;padding:24px 16px;max-width:1120px;color:#183731;background:#f6f8f7;font:15px/1.5 system-ui,sans-serif}
h1{font-size:24px;margin:0}p,small{color:#516660}p{margin:12px 0 18px}
nav,header{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:12px 0}
header{justify-content:space-between}output{margin-right:auto}
button,input,select{border:1px solid #bfcfc8;background:white;border-radius:7px;padding:7px 10px;font:inherit;color:inherit}
input{flex:auto;min-width:8em;width:30%}
button{cursor:pointer;color:#006253;font-weight:550}
button:disabled{opacity:.5;cursor:default}button:enabled:hover{background:#def3ed}
table{width:100%;background:white;border-collapse:collapse;text-align:left;font-size:14px}
th,td{padding:10px;border-bottom:1px solid #dce6e1;overflow-wrap:anywhere}
th{background:#e6eeea;font-weight:500;white-space:nowrap;position:sticky;top:0}
td:first-child{font-weight:600;width:28%}
td button{padding:5px 8px;margin:2px 4px 2px 0}
@media(max-width:760px){
body{padding:12px}thead{display:none}table,tbody,tr,td{display:block}
tr{border-bottom:1px solid #dce6e1;padding:10px}
td,td:first-child{padding:2px 0;border:0;width:auto}td:first-child{font-size:16px}
td:nth-child(3)::before{content:"覆盖挂牌 " }td:nth-child(4){color:#516660}
td:last-child{margin-top:6px}output{width:100%}
}
</style></head><body>
<header><h1>待核对楼名</h1><small>本机清单 · 东京时间 ${date}</small></header>
<p>同一町丁目内按楼名合并，按覆盖的挂牌条数排序。参考点只能表示大致位置，清单不含浏览器里单独保存的校正。<br>
${progress}。<br>每日任务按楼名核对 Google 地点，歧义项单列审核。下方手动搜索按钮只打开网页。</p>
<nav aria-label="查找楼名">
  <select id="batch" aria-label="核对批次">
    <option value="">全部楼名（${queue.length}）</option>
    <option value="eligible">今日可导出（${eligible.length}）</option>
    <option value="today">今日已分配待查 · ${day}（${today.length}）</option>
    <option value="new">待首次检索（${pending.length}）</option>
    <option value="searched">已检索，待补证（${status.filter((s) => s === 'searched').length}）</option>
    <option value="verified">已核对门牌，待定位楼栋（${status.filter((s) => s === 'verified').length}）</option>
  </select>
  <input id="term" type="search" placeholder="查楼名或町丁目" aria-label="查楼名或町丁目" autocomplete="off">
  <select id="ward" aria-label="区"><option value="">全部区</option></select>
  <button id="clear">重置</button>
</nav>
<nav aria-label="翻页">
  <output id="summary" aria-live="polite"></output>
  <button id="prev">上一页</button><span id="page"></span><button id="next">下一页</button>
</nav>
<table><thead><tr><th>楼名</th><th>区町丁目</th><th>覆盖挂牌</th><th>现有定位</th><th>查楼名 ↗</th></tr></thead>
<tbody id="results"></tbody></table>
<script nonce="${nonce}">
'use strict'
const rows = ${JSON.stringify(queue).replaceAll('<', '\\u003c')}
const get = id => document.getElementById(id)
const indices = ${JSON.stringify(indices)}
const picks = new Set(indices)
const eligible = new Set(indices.slice(0, ${eligible.length}))
const batch = get('batch')
const stages = ${JSON.stringify(status)}
if (${daily}) batch.value = 'eligible'
const term = get('term'), ward = get('ward'), pageSize = 40
const districtWard = row => row.district.split('区')[0] + '区'
for (const w of new Set(rows.map(districtWard))) ward.add(new Option(w, w))
const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[\\s・]/g, '')
  .replace(/[一二三四五六七八九](?=丁目)/g, c => '〇一二三四五六七八九'.indexOf(c))
for (const row of rows) row.match = normalize(row.name + row.district)
let page = 1, filtered
function filter() {
  const words = term.value.trim().split(/\\s+/).map(normalize)
  const selected = batch.value === 'eligible' ? eligible : batch.value === 'today' ? picks : null
  filtered = rows.filter((row, i) => (!batch.value || (selected ? selected.has(i) : stages[i] === batch.value)) && (!ward.value || ward.value === districtWard(row))
    && words.every(word => row.match.includes(word)))
  get('summary').textContent = filtered.length + ' 个楼名 · 覆盖 ' + filtered.reduce((n, r) => n + r.count, 0) + ' 条挂牌'
  page = 1
  render()
}
function render() {
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  get('prev').disabled = page === 1
  get('next').disabled = page >= pages
  get('page').textContent = page + ' / ' + pages
  const body = get('results')
  body.replaceChildren()
  for (const row of filtered.slice((page - 1) * pageSize, page * pageSize)) {
    const tr = body.insertRow()
    for (const text of [row.name, row.district, row.count, row.precision]) tr.insertCell().textContent = text
    const actions = tr.insertCell()
    for (const [label, url] of [['查门牌', row.web], ['Google Maps', row.google], ['Yahoo!マップ', row.yahoo]]) {
      const button = document.createElement('button')
      button.textContent = label
      button.title = row.name + ' 東京都' + row.district
      button.onclick = () => window.open(url, '_blank', 'noopener,noreferrer')
      actions.append(button)
    }
  }
}
term.oninput = ward.onchange = batch.onchange = filter
get('clear').onclick = () => { term.value = ward.value = batch.value = ''; filter() }
get('prev').onclick = () => { page--; render() }
get('next').onclick = () => { page++; render() }
filter()
</script></body></html>`

const coordinates = Array.from(matched.values()).sort(
  (a, b) =>
    Number(!!b.point.modelId) - Number(!!a.point.modelId) || b.count - a.count || a.point.lat - b.point.lat,
)
const csv = [
  [
    '楼名与别名',
    '区町丁目',
    '参考地址',
    '纬度',
    '经度',
    '覆盖挂牌',
    '定位依据',
    'PLATEAU 建筑编号',
    '坐标来源',
    '门牌来源',
  ],
  ...coordinates.map(({ names, district, point, count }) => [
    Array.from(names).sort().join(' / '),
    district,
    point.reference ?? '',
    point.lat,
    point.lng,
    count,
    point.markerSource || point.via === 'pin' || point.via === 'listing'
      ? locationLabel(point, (zh) => zh)
      : point.modelId
        ? 'PLATEAU 门牌及层数匹配'
        : point.via === 'operator'
          ? '楼盘公布点'
          : 'OpenStreetMap 建筑轮廓',
    point.modelId ?? '',
    point.markerSource ?? point.source,
    point.addressSource ?? '',
  ]),
]
  .map((cells) => cells.map(csvCell).join(','))
  .join('\r\n')
await save(dir, 'building-coordinates.csv', '\uFEFF' + csv + '\r\n')
await save(dir, 'map-search.html', html)
console.log(matched.size, '处楼栋坐标，尚未定位到楼栋', queue.length, '组楼名，覆盖', total, '条挂牌，已写入', dir)
