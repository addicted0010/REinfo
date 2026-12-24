import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { Store } from './store.ts'
import { perUnit } from '../src/units.ts'

test('new-build offers retain unknown prices, price ranges and independent phase history', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'new-units-'))
  const db = new Store(root, root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const b = { source: 'SUUMO', kind: 'condo', ward: 'minato', page: 1, total: 2, day: '2026-01-01' }
  const row = {
    id: 'suumo-new-12345',
    building: '三田テスト',
    address: '東京都港区三田',
    url: 'https://suumo.jp/ms/shinchiku/tokyo/sc_minato/nc_12345/',
    phase: '第一期',
    priceText: '価格未定',
    low: null,
    high: null,
    layout: '1LDK～2LDK',
    areaText: '35～60㎡',
    delivery: '2028年',
    access: '三田駅',
  }
  assert.equal(db.captureNew(b, [row])?.added, 1)
  assert.equal(db.captureNew(b, [row]), undefined)
  const offer = { ...row, low: 65000000, high: 98000000, priceText: '6500万円～9800万円' }
  assert.equal(db.captureNew({ ...b, page: 2 }, [offer])?.ignored, 1)
  const day2 = { ...b, day: '2026-01-02' }
  assert.deepEqual(db.captureNew(day2, [offer, { ...row, id: row.id + '-2', phase: '第二期' }]), {
    added: 1,
    changed: 1,
    seen: 2,
    ignored: 0,
  })
  const list = db.projects()
  assert.equal(list.length, 2)
  assert.deepEqual(list.find((p) => p.id === row.id).history, [
    { date: b.day, low: null, high: null, priceText: row.priceText },
    { date: day2.day, low: offer.low, high: offer.high, priceText: offer.priceText },
  ])
  assert.deepEqual(db.list(), [])
  assert.deepEqual(db.status().units, [])
  assert.throws(
    () => db.captureNew({ ...b, day: '2026-01-03' }, [{ ...row, url: 'https://example.test/' }]),
    /invalid project/,
  )
  assert.equal(db.projects()[0].history.length, 2)
})

test('visually similar plans can suggest a match despite a missing floor but cannot auto-merge', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'plans-'))
  const db = new Store(root, root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const r = {
    building: '三田テスト',
    address: '東京都港区三田1丁目',
    area: 45.55,
    kind: 'sale',
    layout: '1LDK',
    history: [{ date: '2025-02-01', yen: 50000000 }],
  }
  db.import([
    { ...r, id: 'a', source: 'one' },
    { ...r, id: 'b', source: 'two' },
  ])
  const matches = () => db.matches(new URLSearchParams())
  assert.equal(matches().total, 0)
  for (const [id, background] of [
    ['a', '#eeeeee'],
    ['b', '#efefef'],
  ]) {
    const pattern = await sharp({ create: { width: 230, height: 230, channels: 3, background } })
      .composite([
        {
          input: Buffer.from(
            '<svg width="230" height="230"><path d="M10 10 H220 V220 H10 Z M110 10 V220" fill="none" stroke="black" stroke-width="6"/></svg>',
          ),
        },
      ])
      .png()
      .toBuffer()
    db.upload(id, 'plan', 'image/png', pattern)
  }
  await db.indexPlans()
  assert.equal(matches().counts.pending, 1)
  assert.ok(matches().items[0].reasons.includes('planSimilar'))
  assert.equal(perUnit(db.list()).length, 2)
  db.decide({ a: 'a', b: 'b', state: 'pending', action: 'confirm' })
  const rows = db.list()
  assert.equal(perUnit(rows).length, 1)
  assert.equal(perUnit(rows, 'b')[0].id, 'b')
  assert.equal(perUnit([rows[0], { ...rows[1], kind: 'rent' }]).length, 2)
  const media = db.get('a').media[0]
  db.removeMedia('a', media.id)
  assert.equal(matches().counts.confirmed, 1)
})
