import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ExternalLink, History, RefreshCw, Search } from 'lucide-react'
import { errors, useI18n, type Text } from './i18n'
import { ListingId } from './ListingId'
import { normalizeIdQuery } from './listing-id'
import { api, last, money, same } from './utils'
import { PropertyFilterBar } from './PropertyFilterBar'
import { emptyFilters, type PropertyFilters } from './property-filters.ts'
import { matchesProject, projectRoutes } from './project-filter.ts'
import { selectedRoute } from './transit.ts'
import './new-condos.css'

type Price = { priceText: string; low: number | null; high: number | null }
type Project = Price & {
  pageId: string
  type: 'condo' | 'house'
  ward: 'shinagawa' | 'minato'
  building: string
  address: string
  url: string
  phase: string
  layout: string
  areaText: string
  delivery: string
  access: string
  history: (Price & { date: string })[]
}
const wards = { shinagawa: '品川区', minato: '港区' }
const category = (p: Project) => p.ward + '-' + p.type
const lastSeen = (project: Project) => last(project.history)?.date || ''

function displayPrice({ priceText, low, high }: Price, t: Text) {
  const original = priceText.trim()
  if (/^(?:価格|販売価格)?未定$/.test(original)) return t('价格未定', '価格未定')
  // Preserve the publisher's wording for estimated prices, open bounds and bands.
  if (
    original &&
    (low === null || high === null || /予定|万円台|億円台|未定|最多|程度|以上|以下|・/.test(original))
  )
    return original
  const yen = t(' 万日元', ' 万円')
  if (low !== null && high !== null)
    return (low === high ? money(low) : money(low) + ' – ' + money(high)) + yen
  if (low !== null) return money(low) + yen + t('起', '〜')
  if (high !== null) return t('最高 ', '上限 ') + money(high) + yen
  return original || t('价格未公布', '価格未公表')
}

function PhaseCard({
  project: p,
  older,
  filters,
}: {
  project: Project
  older: boolean
  filters: PropertyFilters
}) {
  const { t } = useI18n()
  const [open, expand] = useState(false)
  const house = p.type === 'house'
  const route =
    filters.stations.length || filters.maxWalk
      ? selectedRoute({ routes: projectRoutes(p.access) }, filters)
      : undefined
  const timingLabel = house
    ? /引渡|引き渡/.test(p.delivery)
      ? t('交房', '引渡し')
      : /完成|竣工|築年/.test(p.delivery)
        ? t('竣工', '完成')
        : t('竣工或交房', '完成・引渡し')
    : t('交房', '引渡し')
  const historyId = 'phase-history-' + p.pageId
  return (
    <article className="panel condo-item">
      <div className="condo-main">
        <div>
          <div className="condo-tags">
            <span>{wards[p.ward]}</span>
            <span>{house ? t('独栋', '一戸建て') : t('公寓', 'マンション')}</span>
            {p.phase && <b>{p.phase}</b>}
            {older && <i>{t('旧档案', '過去の記録')}</i>}
          </div>
          <h2>{p.building}</h2>
          <ListingId value={p.pageId} compact />
          <div className="condo-spec">{[p.layout, p.areaText].filter(Boolean).join(' · ') || '—'}</div>
          {route && route.walk != null && (
            <div className="condo-spec">
              {route.station}
              {t('站 · 步行 ' + route.walk + ' 分钟', '駅 · 徒歩' + route.walk + '分')}
            </div>
          )}
        </div>
        <div className="condo-price">
          <strong>{displayPrice(p, t)}</strong>
          <small>
            {t('最近见到', '最終確認')} {lastSeen(p) || '—'}
          </small>
        </div>
      </div>
      <div className="between condo-more">
        <span>
          {timingLabel}　{p.delivery || '—'}
        </span>
        <div className="row">
          {p.url && (
            <a href={p.url} target="_blank" rel="noopener noreferrer">
              SUUMO <ExternalLink size={13} />
            </a>
          )}
          <button
            type="button"
            className="link"
            aria-expanded={open}
            aria-controls={historyId}
            onClick={() => expand(!open)}
          >
            {open ? t('收起', '閉じる') : t('详情与历史', '詳細・履歴')} <ChevronDown size={16} />
          </button>
        </div>
      </div>
      <div id={historyId} hidden={!open}>
        {open && (
          <div className="condo-fold">
            <dl>
              <dt>{t('地址', '所在地')}</dt>
              <dd>{p.address || '—'}</dd>
              <dt>{t('交通', '交通')}</dt>
              <dd>{p.access || '—'}</dd>
              <dt>{t('销售期次', '販売期')}</dt>
              <dd>{p.phase || '—'}</dd>
              <dt>{t('户型', '間取り')}</dt>
              <dd>{p.layout || '—'}</dd>
              <dt>{house ? t('面积', '面積') : t('专有面积', '専有面積')}</dt>
              <dd>{p.areaText || '—'}</dd>
              <dt>{t('原站报价', '掲載価格')}</dt>
              <dd>{p.priceText || displayPrice(p, t)}</dd>
            </dl>
            <div>
              <h3 className="row">
                <History size={16} />
                {t('挂牌记录', '掲載履歴')} <span>{p.history.length}</span>
              </h3>
              <div
                className="condo-history"
                tabIndex={0}
                role="region"
                aria-label={t('按日期倒序排列的报价', '新しい順の掲載価格')}
              >
                {p.history.length ? (
                  p.history
                    .slice()
                    .reverse()
                    .map((h, i) => (
                      <div key={h.date + '-' + i}>
                        <time dateTime={h.date}>{h.date}</time>
                        <span title={h.priceText}>{displayPrice(h, t)}</span>
                      </div>
                    ))
                ) : (
                  <p>{t('暂无观察记录', '確認履歴はありません')}</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </article>
  )
}

export default function NewCondos({ initial }: { initial?: Pick<Project, 'ward' | 'type'> }) {
  const { t } = useI18n()
  const [projects, load] = useState<Project[]>([])
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, fail] = useState<Error>()
  const [ward, choose] = useState<Project['ward'] | 'all'>(initial?.ward || 'all')
  const [kind, setKind] = useState<string>(initial?.type || 'all')
  const [period, setPeriod] = useState('all')
  const [query, search] = useState('')
  const [filters, setFilters] = useState<PropertyFilters>(emptyFilters)
  const availableStations = useMemo(
    () => [...new Set(projects.flatMap((p) => projectRoutes(p.access).map((r) => r.station)))],
    [projects],
  )
  useEffect(() => {
    let active = true
    setBusy(true)
    fail(undefined)
    api<Project[]>('new-condos')
      .then((data) => {
        if (active)
          load(
            data.sort(
              (a, b) =>
                lastSeen(b).localeCompare(lastSeen(a)) ||
                a.building.localeCompare(b.building, 'ja') ||
                a.phase.localeCompare(b.phase, 'ja'),
            ),
          )
      })
      .catch((e) => {
        if (active) fail(e)
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [revision])
  // A partial run in one district or category must not date the others.
  const latest = new Map<string, string>()
  for (const p of projects)
    if (lastSeen(p) > (latest.get(category(p)) || '')) latest.set(category(p), lastSeen(p))
  const older = (p: Project) => lastSeen(p) < (latest.get(category(p)) || '')
  const idQuery = normalizeIdQuery(query)
  const exact = idQuery && projects.some((p) => p.pageId === idQuery)
  const filteredProjects = (next: PropertyFilters) =>
    projects.filter(
      (p) =>
        (ward === 'all' || p.ward === ward) &&
        (kind === 'all' || p.type === kind) &&
        (period === 'all' || older(p) === (period === 'older')) &&
        (idQuery ? p.pageId === idQuery : same([p.building, p.address, p.phase].join(' '), query)) &&
        matchesProject(p, next),
    )
  const rows = filteredProjects(filters)
  const placeholder = t('搜索编号、楼名、地址或期次', '番号・物件名・住所・販売期で検索')
  return (
    <div className="condo-view">
      <div className="between condo-note">
        <p>
          {t(
            '直接记录 SUUMO 新建公寓与独栋的广告和销售期次。区间会随在售户型变化，不能据此判断某一户调价。',
            'SUUMO の物件・販売期ごとの掲載価格です。販売住戸の入れ替わりでも価格帯は変動するため、個別住戸の値動きは判断できません。',
          )}
        </p>
        <button className="icon-text" disabled={busy} onClick={() => refresh((v) => v + 1)}>
          <RefreshCw size={15} />
          {t('刷新', '更新')}
        </button>
      </div>
      <div className="condo-tools">
        <div className="switch" role="group" aria-label={t('行政区', 'エリア')}>
          {(['all', 'shinagawa', 'minato'] as const).map((v) => (
            <button key={v} aria-pressed={ward === v} onClick={() => choose(v)}>
              {v === 'all' ? t('全部', 'すべて') : wards[v]}
            </button>
          ))}
        </div>
        <select value={kind} aria-label={t('住宅类型', '物件種別')} onChange={(e) => setKind(e.target.value)}>
          <option value="all">{t('全部类型', '全種別')}</option>
          <option value="condo">{t('新建公寓', '新築マンション')}</option>
          <option value="house">{t('新建独栋', '新築一戸建て')}</option>
        </select>
        <select
          value={period}
          aria-label={t('记录范围', '記録の範囲')}
          onChange={(e) => setPeriod(e.target.value)}
        >
          <option value="all">{t('全部档案', 'すべての記録')}</option>
          <option value="latest">{t('最近一次', '最新の記録')}</option>
          <option value="older">{t('仅旧档案', '過去の記録のみ')}</option>
        </select>
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            aria-label={placeholder}
            value={query}
            placeholder={placeholder}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      </div>
      <div className="condo-filters">
        <PropertyFilterBar
          value={filters}
          onChange={setFilters}
          availableStations={availableStations}
          resultCount={(next) => filteredProjects(next).length}
          hideAge
          note={t(
            '按项目或期次筛选，面积和户型范围有交集即可，未必对应同一户。独栋只看建筑面积。步行时间取挂牌范围下限，不含公交接驳。未提供楼龄。',
            '物件・販売期の面積と間取りの範囲で絞り込みます。両方を満たす住戸があるとは限りません。戸建ては建物面積のみ、駅徒歩は掲載された所要時間の下限を使用し、バス利用を除きます。築年数の情報はありません。',
          )}
        />
      </div>
      {error && (
        <p role="alert" className="danger">
          {errors(error, t)}
        </p>
      )}
      {!projects.length ? (
        !error && (
          <div className="panel no-hit">
            {busy
              ? t('读取中…', '読み込み中…')
              : t('还没有采集到新房资料。', '新築物件の記録はまだありません。')}
          </div>
        )
      ) : (
        <>
          <div className="between condo-summary">
            <strong aria-live="polite">
              {rows.length} {t('份档案', '件')}
            </strong>
            {rows.length > 0 && (
              <span>
                {t('最近见到', '最終確認')} {lastSeen(rows[0]) || '—'}
              </span>
            )}
          </div>
          <p className="muted condo-caveat">
            {t(
              '旧档案指同区同类型最近一次记录中未见的项目或期次，可能漏采，无法据此判断售罄。',
              '過去の記録は同じ区・同種別の最新確認日に見つからなかった物件・販売期です。収集漏れの可能性もあり、完売を示すものではありません。',
            )}
          </p>
          {rows.length ? (
            <div className="condo-list">
              {rows.map((p) => (
                <PhaseCard key={p.pageId} project={p} older={older(p)} filters={filters} />
              ))}
            </div>
          ) : (
            <div className="panel no-hit">
              <span>
                {exact
                  ? t(
                      '该编号的档案被当前筛选条件隐藏。',
                      '指定した番号の記録は現在の絞り込み条件に合いません。',
                    )
                  : t('没有符合条件的档案', '該当する記録はありません')}
              </span>
              <button
                className="link"
                onClick={() => {
                  choose('all')
                  setKind('all')
                  setPeriod('all')
                  if (!exact) search('')
                  setFilters(emptyFilters)
                }}
              >
                {exact ? t('清除其他条件并查看', '他の条件を解除して表示') : t('清空筛选', '条件をリセット')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
