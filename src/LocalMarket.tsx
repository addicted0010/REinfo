import { availableStations } from './transit'
import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { useI18n } from './i18n'
import { PropertyFilterBar } from './PropertyFilterBar'
import { emptyFilters, matchesProperty, type PropertyFilters } from './property-filters'
import type { Listing } from './types'
import { perUnit } from './units'
import { api, fmt, last } from './utils'

type Report = {
  day: string
  running: boolean
  groups: { source: string; asOf: string | null }[]
}
const sources = new Set(['SUUMO', 'TOWERS.SELECT', '三井のリハウス'])
const wards = ['品川区', '港区']
const district = (row: Listing) => row.address.match(/^(?:東京都)?(品川区|港区)/)?.[1]

async function readMarket() {
  const [report, summary] = await Promise.all([api<Report>('collection'), api<Listing[]>('summary')])
  const { day, running } = report
  const rows = summary.filter(
    (row) => day && sources.has(row.source) && row.history.at(-1)?.date === day && district(row),
  )
  const dates = (report.groups ?? []).flatMap((g) => (g.source === 'TOWERS.SELECT' && g.asOf ? [g.asOf] : []))
  return {
    rows,
    stations: availableStations(rows),
    day,
    running,
    asOf: [...new Set(dates)].sort().join('、'),
  }
}

function median(prices: number[], rent: boolean) {
  if (!prices.length) return '—'
  prices.sort((a, b) => a - b)
  const midpoint = (prices.length - 1) / 2
  const yen = (prices[Math.floor(midpoint)] + prices[Math.ceil(midpoint)]) / 2
  return rent ? fmt(yen, 0) : fmt(yen / 10000, 2)
}

function MarketTable({ units, rent }: { units: Listing[]; rent: boolean }) {
  const { t } = useI18n()
  const currency = rent ? t('日元/月', '円/月') : t('万日元', '万円')
  return (
    <section className="an-panel">
      <div className="an-row">
        <h2>{rent ? t('出租', '賃貸') : t('二手房出售', '中古物件の売出し')}</h2>
        <span className="an-tag">
          {fmt(units.length, 0)} {t('户', '戸')}
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">{t('区域', 'エリア')}</th>
            <th scope="col">{t('匹配户数', '該当戸数')}</th>
            <th scope="col">
              {rent ? t('月租中位数', '賃料中央値') : t('总价中位数', '価格中央値')}
              <small>{currency}</small>
            </th>
            <th scope="col">
              {t('单价中位数', '単価中央値')}
              <small>{currency}/㎡</small>
            </th>
          </tr>
        </thead>
        <tbody>
          {wards.map((ward) => {
            const rows = units.filter((r) => district(r) === ward)
            const prices = rows.map((r) => last(r.history).yen)
            const rates = rows.flatMap((r) => (r.area && r.area > 0 ? [last(r.history).yen / r.area] : []))
            return (
              <tr key={ward}>
                <th scope="row">{ward}</th>
                <td>{fmt(rows.length, 0)}</td>
                <td>{median(prices, rent)}</td>
                <td>
                  {median(rates, rent)}
                  {rates.length < rows.length && (
                    <small>
                      {fmt(rates.length, 0)} {t('户', '戸')}
                    </small>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

export default function LocalMarket({ tabs }: { tabs: ReactNode }) {
  const { t } = useI18n()
  const [filters, setFilters] = useState<PropertyFilters>(emptyFilters)
  const [data, setData] = useState<Awaited<ReturnType<typeof readMarket>>>()
  const [failed, setFailed] = useState(false)
  const [revision, reload] = useState(0)
  useEffect(() => {
    let active = true
    readMarket().then(
      (result) => {
        if (active) setData(result)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [revision])

  // Keep every matching offer until we can select the lowest offer per unit and kind.
  const select = (next: PropertyFilters) =>
    perUnit((data?.rows ?? []).filter((r) => matchesProperty(r, next)))
  const units = select(filters)
  return (
    <>
      <div className="an-toolbar">
        {tabs}
        <div className="an-row an-local-date">
          {data?.day && (
            <span>
              {t('采集日', '収集日')} <time dateTime={data.day}>{data.day}</time> JST
              {data.running && t(' · 采集中', ' · 収集中')}
            </span>
          )}
          <button
            type="button"
            className="an-reset"
            disabled={!failed && !data}
            onClick={() => {
              setData(undefined)
              setFailed(false)
              reload((n) => n + 1)
            }}
          >
            <RefreshCw size={14} /> {t('刷新', '更新')}
          </button>
        </div>
      </div>
      {failed ? (
        <p className="danger" role="alert">
          {t('无法读取本地挂牌，请刷新重试。', '収集物件を取得できません。更新してください。')}
        </p>
      ) : !data ? (
        <p className="no-hit" role="status">
          {t('读取中…', '読み込み中…')}
        </p>
      ) : !data.rows.length ? (
        <p className="no-hit">{t('暂无该采集日的本地挂牌。', '対象日の収集物件はありません。')}</p>
      ) : (
        <>
          <PropertyFilterBar
            value={filters}
            availableStations={data.stations}
            onChange={setFilters}
            resultCount={(next) => select(next).length}
            note={t(
              '预览合计品川区和港区，租售分别去重。',
              '品川区・港区の合計です。賃貸と売買で別々に重複を除きます。',
            )}
          />
          <div className="an-panels an-local" aria-live="polite">
            <MarketTable rent units={units.filter((r) => r.kind === 'rent')} />
            <MarketTable rent={false} units={units.filter((r) => r.kind === 'sale')} />
          </div>
          <p className="an-note">
            {t(
              '仅统计本地采集的挂牌价，不含成交数据。先筛选，再按户分别取当日最低月租或售价。单价按每户报价除以面积计算，缺少面积的房源不计入单价中位数。',
              '収集した募集賃料・売出価格の集計です。成約価格は含みません。条件に合う掲載のうち、住戸ごとに当日の最安値を賃貸・売買別に採用。単価は各戸の価格を面積で割り、面積不明の物件を除いて集計します。',
            )}
            <br />
            SUUMO · 三井のリハウス · TOWERS.SELECT
            {data.asOf
              ? t('（原站基准日 ', '（情報基準日 ') + data.asOf + '）'
              : t('（原站资料日期可能早于采集日）', '（情報基準日が収集日より前の場合があります）')}
          </p>
        </>
      )}
    </>
  )
}
