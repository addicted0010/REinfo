import { useId, useState } from 'react'
import { ArrowUpRight, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { useI18n } from './i18n'
import LocalMarket from './LocalMarket'
import { delta } from './utils'
import './analysis.css'

const num = (value: number, digits = 0) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })

const modes = ['monthly', 'annual', 'rental', 'local'] as const
type Mode = (typeof modes)[number]
type Report = { source: string; pdfPage: number }
type Series = { periods: string[]; data: Record<string, number[][]> }
type Reins = {
  asOfJST: string
  reports: Record<string, Report> & { tokyo: { areaPriceDetails: Record<string, Report> } }
  monthly: Series & { reportKeys: string[] }
  annual: Series
  rental: Series
}
// A local report can be supplied at build time. A clean checkout has none.
const reins = Object.values(
  import.meta.glob<Reins>('../design/reins-sample.json', { eager: true, import: 'default' }),
).at(0)

type SeriesProps = {
  rows: number[][]
  dates: string[]
  selected: number
  onSelect: (index: number) => void
}

// SVG draws only geometry. HTML labels retain their font size on narrow screens.
function HistoryPlot({ rows, dates, selected, onSelect }: SeriesProps) {
  const { t } = useI18n()
  const id = useId()
  const values = rows.map((row) => row[0])
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const step = Math.max((hi - lo) / 4, 0.1)
  const order = 10 ** Math.floor(Math.log10(step))
  const interval = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * order >= step)! * order
  const bottom = Math.floor(lo / interval) * interval
  const n = Math.max(1, Math.ceil((hi - bottom) / interval))
  const x = (i: number) => (100 * i) / (rows.length - 1)
  const y = (value: number) => 100 * (1 - (value - bottom) / (n * interval))
  const d = values.map((v, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(v)).join(' ')
  const tickStep = Math.ceil((dates.length - 1) / 6)

  return (
    <div className="an-plot">
      {Array.from({ length: n + 1 }, (_, i) => {
        const value = bottom + i * interval
        return (
          <span key={i} className="an-gridline" style={{ top: y(value) + '%' }}>
            <span>{num(value, Number.isInteger(value) ? 0 : 1)}</span>
          </span>
        )
      })}
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".14" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
          </linearGradient>
        </defs>
        <path d={d + ' V100 H0 Z'} fill={'url(#' + id + ')'} />
        <path
          d={d}
          stroke="currentColor"
          strokeWidth="2.5"
          vectorEffect="non-scaling-stroke"
          fill="none"
          strokeLinejoin="round"
        />
      </svg>
      <span className="an-guide" style={{ left: x(selected) + '%' }} />
      {values.map((v, i) => (
        <span
          key={i}
          className={'an-point' + (selected === i ? ' picked' : '')}
          style={{ left: x(i) + '%', top: y(v) + '%' }}
        />
      ))}
      {dates.map((date, i) => {
        if (i % tickStep) return null
        const label = date.startsWith('FY') ? date.slice(2) : date.slice(2).replace('-', '/')
        return (
          <span
            key={date}
            className={'an-tick' + (i % (tickStep * 2) ? ' minor' : '')}
            style={{ left: x(i) + '%' }}
          >
            {label}
          </span>
        )
      })}
      <input
        className="an-scrub"
        type="range"
        min="0"
        max={dates.length - 1}
        value={selected}
        aria-label={t('选择统计期', '対象期間を選ぶ')}
        aria-valuetext={dates[selected]}
        onChange={(e) => onSelect(e.target.valueAsNumber)}
      />
    </div>
  )
}

export function Market() {
  const { t } = useI18n()
  const [mode, setMode] = useState<Mode>(reins ? 'monthly' : 'local')
  const [zone, setZone] = useState('東京23区・成約')
  const [ward, setWard] = useState('品川区')
  const [position, setPosition] = useState<number | null>(null)
  const labels = {
    monthly: t('买卖月报', '売買月報'),
    annual: t('分区年度', '区別年報'),
    rental: t('租赁季度', '賃貸四半期'),
    local: t('本地挂牌', '収集物件'),
  }
  const tabs = (
    <div role="group" aria-label={t('报告类型', 'レポート区分')} className="an-modes an-market-modes">
      {modes.map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => {
            setMode(m)
            setPosition(null)
          }}
        >
          {labels[m]}
        </button>
      ))}
    </div>
  )
  if (!reins || mode === 'local') {
    return (
      <div className="analysis">
        <LocalMarket tabs={reins ? tabs : <h2>{labels.local}</h2>} />
        {!reins && (
          <p className="an-note">
            {t(
              '当前显示本地挂牌。添加可选的 REINS 统计文件并重新构建后，即可查看成交和签约统计。',
              '収集した物件を表示しています。任意の REINS 統計ファイルを追加して再ビルドすると、売買・賃貸の成約統計も表示できます。',
            )}
          </p>
        )}
      </div>
    )
  }
  const { reports } = reins
  const monthly = mode === 'monthly'
  const rent = mode === 'rental'
  const { periods, data } = reins[mode]
  const key = monthly ? zone : ward
  const rows = data[key]
  const index = position ?? rows.length - 1
  const [unit, count, area, amount] = rows[index]
  const date = periods[index]
  const isStock = monthly && key.includes('在庫')
  const isNew = monthly && key.includes('新規登録')
  const money = t('万日元', '万円')
  const annual = mode === 'annual'
  const description = rent
    ? t('公寓签约月租单价', 'マンションの成約賃料単価')
    : isStock
      ? t('二手公寓月末库存单价', '中古マンションの月末在庫単価')
      : isNew
        ? t('二手公寓新登记单价', '中古マンションの新規登録単価')
        : t('二手公寓成交单价', '中古マンションの成約単価')
  const region = (name: string) =>
    t(
      name
        .replace('東京', '东京')
        .replace('成約', '成交')
        .replace('新規登録', '新登记')
        .replace('在庫', '库存'),
      name,
    )
  const periodLabel = (value: string) => {
    if (annual) return value.slice(2) + t(' 财年', '年度')
    if (monthly) return value.slice(0, 4) + '年' + Number(value.slice(5)) + '月'
    const end = Number(value.slice(-1)) * 3
    return value.slice(0, 4) + '年' + (end - 2) + '–' + end + '月'
  }
  const source = monthly
    ? key.startsWith('東京')
      ? reports.tokyo.areaPriceDetails[date]
      : reports[reins.monthly.reportKeys[Object.keys(data).indexOf(key)]]
    : reports[date]
  const change = (offset: number) =>
    index < offset ? '—' : delta((unit / rows[index - offset][0] - 1) * 100)
  const note = monthly
    ? key.startsWith('東京')
      ? t(
          '东京 23 区汇总。单个区的成交数据见分区年度。',
          '東京23区の集計です。各区の成約データは区別年報で確認できます。',
        )
      : t(
          '城南四区含品川、大田、目黒、世田谷。成交、新登记和库存各自统计。',
          '城南4区は品川・大田・目黒・世田谷です。成約、新規登録、在庫は別々に集計しています。',
        )
    : annual
      ? t(
          '财年从 4 月到次年 3 月。2025 年 1 月起登记系统调整可能影响成交件数。',
          '年度は4月から翌年3月まで。2025年1月以降のシステム改修が成約件数に影響している可能性があります。',
        )
      : t(
          '仅统计マンション的租赁签约。平均面积的变化也会影响平均月租。',
          '賃貸マンションの成約のみを集計しています。平均面積の変化も平均賃料に影響します。',
        )
  const priceUnit = rent ? t('日元 / ㎡·月', '円 / ㎡・月') : money + ' / ㎡'

  return (
    <div className="analysis">
      <div className="an-toolbar">
        {tabs}
        <label className="an-select">
          <select
            value={key}
            aria-label={t('地区与统计范围', '地域・集計区分')}
            onChange={(e) => {
              ;(monthly ? setZone : setWard)(e.target.value)
              setPosition(null)
            }}
          >
            {Object.keys(data).map((k) => (
              <option value={k} key={k}>
                {region(k)}
              </option>
            ))}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </label>
      </div>
      <div className="an-panels">
        <section className="an-panel">
          <div className="an-row">
            <h2>{description}</h2>
            <span className="an-tag">{region(key.split('・')[0])}</span>
          </div>
          <div className="an-value">
            <strong>{num(unit, rent ? 0 : 2)}</strong> {priceUnit}
          </div>
          <div className="an-change">
            <span>
              {annual ? t('较上财年', '前年度比') : rent ? t('环比', '前期比') : t('环比', '前月比')}{' '}
              <b>{change(1)}</b>
            </span>
            {!annual && (
              <span>
                {t('同比', rent ? '前年同期比' : '前年同月比')} <b>{change(monthly ? 12 : 4)}</b>
              </span>
            )}
          </div>
          <HistoryPlot rows={rows} dates={periods} selected={index} onSelect={setPosition} />
          <div className="an-period">
            <button
              type="button"
              aria-label={t('上一期', '前の期間')}
              disabled={!index}
              onClick={() => setPosition(index - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span aria-live="polite">
              <CalendarDays size={15} aria-hidden="true" />
              {periodLabel(date)}
            </span>
            <button
              type="button"
              aria-label={t('下一期', '次の期間')}
              disabled={index === rows.length - 1}
              onClick={() => setPosition(index + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </section>
        <section className="an-panel an-side">
          <h2>{t('样本详情', '集計の内訳')}</h2>
          <dl>
            <dt>
              {isStock
                ? t('月末库存', '月末在庫')
                : isNew
                  ? t('新登记数', '新規登録件数')
                  : t('签约件数', '成約件数')}
            </dt>
            <dd>
              {num(count)} <small>件</small>
            </dd>
            <dt>{t('平均面积', '平均面積')}</dt>
            <dd>
              {num(area, 2)} <small>㎡</small>
            </dd>
            <dt>{rent ? t('平均月租', '平均月額賃料') : t('每户平均总价', '平均物件価格')}</dt>
            <dd>
              {num(amount, rent ? 1 : 0)} <small>{money}</small>
            </dd>
          </dl>
          <p className="an-note">{note}</p>
          <a href={source.source + '#page=' + source.pdfPage} target="_blank" rel="noreferrer">
            {t('查看 REINS 原报告', 'REINSの原資料を見る')} <ArrowUpRight size={15} />
          </a>
        </section>
      </div>
      <details className="an-panel an-table">
        <summary>
          {t('各期数据', '期間別データ')} · {periodLabel(periods[0])} – {periodLabel(periods.at(-1)!)}{' '}
          <ChevronDown size={17} />
        </summary>
        <div className="an-scroll">
          <table>
            <thead>
              <tr>
                <th>{t('统计期', '集計期間')}</th>
                <th>{priceUnit}</th>
                <th>{t('件数', '件数')}</th>
                <th>{t('面积', '面積')} (㎡)</th>
                <th>
                  {rent ? t('月租', '賃料') : t('总价', '価格')} ({money})
                </th>
              </tr>
            </thead>
            <tbody>
              {rows
                .map(([p, c, a, v], i) => (
                  <tr key={periods[i]} className={index === i ? 'an-current' : ''}>
                    <td>
                      <button type="button" onClick={() => setPosition(i)}>
                        {periodLabel(periods[i])}
                      </button>
                    </td>
                    <td>{num(p, rent ? 0 : 2)}</td>
                    <td>{num(c)}</td>
                    <td>{num(a, 2)}</td>
                    <td>{num(v, rent ? 1 : 0)}</td>
                  </tr>
                ))
                .reverse()}
            </tbody>
          </table>
        </div>
      </details>
      <p className="an-note">
        {t(
          'RE Info 根据东日本不動産流通機構（REINS）公开统计整理',
          '公益財団法人東日本不動産流通機構（REINS）の公表資料をもとにRE Infoが作成',
        )}{' '}
        · {reins.asOfJST}。
        {t(
          'REINS 提供汇总数据。按房源条件筛选，请切换到「本地挂牌」。',
          'REINSは集計済みのデータです。物件条件で絞り込むには「収集物件」を選んでください。',
        )}
      </p>
    </div>
  )
}

const defaults = { price: 9000, rent: 26, years: 5, apr: 1.5, change: 0 }

function costs({ price, rent, years, apr, change }: typeof defaults) {
  const months = years * 12
  const principal = price * 0.8
  const rate = apr / 1200
  const term = 35 * 12
  const payment = rate ? (principal * rate) / (1 - (1 + rate) ** -term) : principal / term
  const balance = rate ? (payment * (1 - (1 + rate) ** (months - term))) / rate : principal - payment * months
  const sale = price * (1 + change / 100)
  const net = sale * 0.965 - balance
  const upfront = price * (0.2 + 0.06)
  const monthly = payment + 5
  const purchase = upfront + monthly * months - net
  const leasing = rent * (months + 3)
  return { balance, sale, net, upfront, monthly, purchase, leasing }
}

export function Compare() {
  const { t } = useI18n()
  const [scenario, setScenario] = useState(defaults)
  const money = t('万日元', '万円')
  const controls: [keyof typeof defaults, string, number, number, number, string][] = [
    ['price', t('购入总价', '購入価格'), 3000, 30000, 100, money],
    ['rent', t('月租含管理费', '管理費込みの月額賃料'), 10, 80, 0.5, money],
    ['years', t('持有年限', '保有期間'), 1, 15, 1, '年'],
    ['apr', t('固定年利率', '固定金利（年率）'), 0, 5, 0.1, '%'],
    ['change', t('卖出时累计房价变化', '売却時の価格変動率（累計）'), -40, 40, 1, '%'],
  ]
  const result = costs(scenario)
  const diff = result.purchase - result.leasing
  const lines: [string, number][] = [
    [t('租房', '賃貸'), result.leasing],
    [t('买入再卖出', '購入後に売却'), result.purchase],
  ]
  // A negative purchase cost represents a gain. Place its bar to the left of zero.
  const min = Math.min(0, result.purchase)
  const span = Math.max(result.leasing, result.purchase) - min

  return (
    <div className="analysis">
      <div className="an-panels an-compare">
        <section className="an-panel">
          <div className="an-row">
            <h2>{t('租买条件', '試算条件')}</h2>
            <button type="button" className="an-reset" onClick={() => setScenario(defaults)}>
              <RotateCcw size={14} />
              {t('重置示例', '初期値に戻す')}
            </button>
          </div>
          <div className="an-fields">
            {controls.map(([key, label, min, max, step, unit]) => {
              const v = scenario[key]
              const text = (key === 'change' && v > 0 ? '+' : '') + num(v, step < 1 ? 1 : 0) + ' ' + unit
              return (
                <label key={key}>
                  <span className="an-row">
                    {label}
                    <strong>{text}</strong>
                  </span>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={v}
                    aria-label={label}
                    aria-valuetext={text}
                    onChange={(e) => setScenario({ ...scenario, [key]: e.target.valueAsNumber })}
                  />
                </label>
              )
            })}
          </div>
        </section>
        <section className="an-panel">
          <h2>
            {scenario.years}
            {t(' 年居住净成本', '年間の実質住居費')}
          </h2>
          <div className="an-value" aria-live="polite">
            {Math.abs(diff) < 0.05 ? (
              t('两者成本接近', 'ほぼ同額')
            ) : (
              <>
                {diff > 0 ? t('租房省', '賃貸が安い') : t('买房省', '購入が安い')}
                <strong>{num(Math.abs(diff), 1)}</strong> {money}
              </>
            )}
          </div>
          {lines.map(([label, v]) => (
            <div className="an-comparison" key={label}>
              <div className="an-row">
                <span>{label}</span>
                <b>
                  {num(v, 1)} {money}
                </b>
              </div>
              <div className="an-track" aria-hidden="true">
                <div
                  style={{
                    marginLeft: ((Math.min(v, 0) - min) / span) * 100 + '%',
                    width: (Math.abs(v) / span) * 100 + '%',
                  }}
                />
              </div>
            </div>
          ))}
          <table>
            <thead>
              <tr>
                <th>{money}</th>
                <th>{t('租房', '賃貸')}</th>
                <th>{t('买房', '購入')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{t('初期支出', '初期費用')}</td>
                <td>{num(scenario.rent * 3, 1)}</td>
                <td>{num(result.upfront, 1)}</td>
              </tr>
              <tr>
                <td>{t('每月支出', '毎月の支出')}</td>
                <td>{num(scenario.rent, 1)}</td>
                <td>{num(result.monthly, 1)}</td>
              </tr>
              <tr>
                <td>{t('期末贷款余额', '売却時のローン残高')}</td>
                <td>—</td>
                <td>{num(result.balance, 1)}</td>
              </tr>
            </tbody>
          </table>
          <p className="an-note">
            {t(
              '假设以 ' +
                num(result.sale, 1) +
                ' 万日元卖出，扣除卖出费用和剩余本金后净回款 ' +
                num(result.net, 1) +
                ' 万日元。',
              num(result.sale, 1) +
                ' 万円で売却すると、売却費用と残債を差し引いた手取りは ' +
                num(result.net, 1) +
                ' 万円です。',
            )}
            {result.purchase < 0 &&
              t('净成本为负，代表假设下有净收益。', '実質住居費のマイナスは売却による差し引き利益です。')}
          </p>
        </section>
      </div>
      <p className="an-note">
        {t(
          '示例假设首付 20%，35 年等额本息，购入费 6%，卖出费 3.5%，管理、修缮、持有税费合计每月 5 万日元。租房不可退费用按 3 个月租金计。未计租金调整、续约、卖出税费或资金机会成本。',
          '頭金20%、35年の元利均等返済、購入諸費用6%、売却費用3.5%、管理費・修繕費・保有税等は月5万円と仮定。賃貸の返金されない初期費用は家賃3か月分とし、家賃改定、更新料、譲渡税、資金の機会費用は含みません。',
        )}
      </p>
    </div>
  )
}
