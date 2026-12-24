import assert from 'node:assert/strict'
import test from 'node:test'
import rent from '../data/rent-samples.json' with { type: 'json' }
import {
  matchesProject,
  projectAreas,
  projectLayouts,
  projectRoutes,
  projectWalk,
} from '../src/project-filter.ts'
import { emptyFilters, matchesProperty } from '../src/property-filters.ts'

const condo = {
  type: 'condo' as const,
  layout: '１ＬＤＫ＋Ｓ（納戸）～４ＬＤＫ',
  areaText: '41.13m²～86.47㎡（壁芯）',
  access: 'ＪＲ山手線/目黒 徒歩９分',
}
const house = {
  type: 'house' as const,
  layout: '2LDK+S（納戸）・2LDK+2S（納戸）',
  areaText: '建物 132.47m2（実測）、うち１階車庫13.88m2 / 土地 74.44m2（実測）',
  access: '東急目黒線「武蔵小山」徒歩4分',
}

test('advertised ranges overlap inclusive limits without inventing intermediate sizes for lists', () => {
  assert.deepEqual(projectAreas(condo), [[41.13, 86.47]])
  for (const target of ['41.13', '64.5', '86.47']) {
    assert.ok(matchesProject(condo, { ...emptyFilters, minArea: target, maxArea: target }))
  }
  assert.ok(!matchesProject(condo, { ...emptyFilters, minArea: '86.48' }))
  assert.ok(!matchesProject(condo, { ...emptyFilters, maxArea: '41.12' }))
  assert.ok(!matchesProject(condo, { ...emptyFilters, minArea: '65', maxArea: '64' }))
  const separate = {
    ...house,
    areaText: '建物 112.57m2・121.85m2（34.05坪・36.85坪） / 土地 80.75m2・81.64m2',
  }
  assert.deepEqual(projectAreas(separate), [
    [112.57, 112.57],
    [121.85, 121.85],
  ])
  assert.ok(!matchesProject(separate, { ...emptyFilters, minArea: '114', maxArea: '120' }))
})

test('house building area excludes land, garage annotations and tsubo conversions', () => {
  assert.deepEqual(projectAreas(house), [[132.47, 132.47]])
  assert.deepEqual(projectAreas({ ...house, areaText: '建物面積 91㎡（車庫10㎡を含む）' }), [[91, 91]])
  assert.ok(!matchesProject(house, { ...emptyFilters, maxArea: '75' }))
  assert.deepEqual(
    projectAreas({ ...house, areaText: '建物 ８７．５～９８．７３㎡（26.46坪～29.86坪） / 土地 50㎡' }),
    [[87.5, 98.73]],
  )
  assert.deepEqual(
    projectAreas({
      ...house,
      areaText: '建物 158.1㎡（47.82坪）（実測）、うち１階車庫13.13... / 土地 85.96m2',
    }),
    [[158.1, 158.1]],
  )
  assert.deepEqual(projectAreas({ ...house, areaText: '土地 108.8m2' }), [])
})

test('layout ranges differ from explicit choices and retain storage variants', () => {
  assert.deepEqual(projectLayouts(condo.layout), new Set(['1LDK', '2LDK', '3LDK', '4LDK']))
  assert.deepEqual(projectLayouts('1SLDK・3LDK+2S（納戸）'), new Set(['1LDK', '3LDK']))
  assert.deepEqual(projectLayouts(house.layout), new Set(['2LDK']))
  assert.equal(projectLayouts('N/A').size, 0)
  assert.deepEqual(projectLayouts('４Ｋ・４ＤＫ'), new Set(['4K', '4DK']))
  assert.ok(!projectLayouts('２ＬＤＫ～５ＬＤＫ').has('4DK'))
  assert.ok(projectLayouts('1K～3LDK').has('2LDK'))
  assert.ok(projectLayouts('５LDK＋S（納戸）').has('5LDK+'))
  assert.ok(!matchesProject(condo, { ...emptyFilters, layouts: ['2DK', '3K'] }))
  assert.ok(!matchesProject({ ...condo, layout: '1LDK・3LDK' }, { ...emptyFilters, layouts: ['2LDK'] }))
})

test('station access uses shortest direct walk, never the walk to a bus stop', () => {
  assert.equal(projectWalk('ＪＲ線「大井町」徒歩 １２ 分、京急線「青物横丁」徒歩7分'), 7)
  assert.equal(projectWalk('バス10分「八潮」停歩3分'), null)
  assert.equal(projectWalk('都営バス「八潮」徒歩2分'), null)
  assert.equal(projectWalk('りんかい線/品川シーサイド バス7分、徒歩2分'), null)
  assert.equal(projectWalk('ＪＲ山手線「品川」バス7分徒歩1分／京急線「北品川」徒歩13分'), 13)
  assert.equal(projectWalk('大崎駅 徒歩5～8分'), 5)
  assert.equal(projectWalk('自転車6分'), null)
})

test('project routes normalize both SUUMO formats and retain individual times', () => {
  assert.deepEqual(projectRoutes(condo.access), [{ line: 'JR山手線', station: '目黒', walk: 9 }])
  assert.deepEqual(projectRoutes(house.access), [{ line: '東急目黒線', station: '武蔵小山', walk: 4 }])
  assert.deepEqual(projectRoutes('大崎駅 徒歩約５～８分'), [{ line: '', station: '大崎', walk: 5 }])
  assert.deepEqual(projectRoutes('ＪＲ山手線「品川」バス7分徒歩1分／京急本線「北品川駅」徒歩13分'), [
    { line: '京急本線', station: '北品川', walk: 13 },
  ])
  assert.deepEqual(projectRoutes('都営バス「八潮」徒歩2分'), [])
})

test('new-build station and walking limit must match the same route', () => {
  const project = { ...condo, access: '東急目黒線/不動前 徒歩3分、ＪＲ山手線/目黒 徒歩９分' }
  const filters = { ...emptyFilters, stations: ['目黒'], maxWalk: '8' }
  assert.ok(!matchesProject(project, filters))
  assert.ok(matchesProject(project, { ...filters, maxWalk: '9' }))
  assert.ok(matchesProject(project, { ...filters, stations: ['不動前', '目黒'] }))
  assert.ok(!matchesProject(house, { ...filters, maxWalk: '' }))
  assert.ok(matchesProject(house, { ...filters, stations: ['武蔵小山'] }))
  assert.ok(!matchesProject({ ...project, access: '徒歩5分' }, filters))
  assert.ok(!matchesProject({ ...project, access: 'ＪＲ山手線「目黒」バス5分徒歩2分' }, filters))
})

test('project conditions are conjunctive, unknown fields are required only when filtered', () => {
  const filter = { ...emptyFilters, minArea: '60', maxArea: '150', layouts: ['2LDK', '3LDK'], maxWalk: '9' }
  assert.ok(matchesProject(condo, filter))
  assert.ok(matchesProject(house, filter))
  assert.ok(!matchesProject(condo, { ...filter, maxWalk: '8' }))
  assert.ok(!matchesProject(house, { ...filter, layouts: ['3LDK'] }))
  for (const missing of [{ layout: '未定' }, { areaText: '' }, { access: 'バス15分徒歩1分' }]) {
    assert.ok(!matchesProject({ ...condo, ...missing }, filter))
    assert.ok(matchesProject({ ...condo, ...missing }, emptyFilters))
  }
})

test('rent sample filters include +S layouts and filter both districts before summary and paging', () => {
  const rows = rent.rows.filter((row) => matchesProperty(row, { ...emptyFilters, layouts: ['1LDK'] }))
  assert.ok(rows.some((row) => row.layout === '1SLDK'))
  const criteria = { ...emptyFilters, minArea: '40', maxArea: '70', maxWalk: '5', layouts: ['1LDK', '2LDK'] }
  const eligible = rent.rows.filter((row) => matchesProperty(row, criteria))
  for (const ward of ['品川区', '港区']) {
    const expected = rent.rows.filter(
      (r) =>
        r.ward === ward &&
        r.area >= 40 &&
        r.area <= 70 &&
        r.walk != null &&
        r.walk <= 5 &&
        /^[12]S?LDK$/.test(r.layout),
    )
    assert.ok(expected.length > 0)
    assert.deepEqual(
      eligible.filter((r) => r.ward === ward),
      expected,
    )
  }
})
