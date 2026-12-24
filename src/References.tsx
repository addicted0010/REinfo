import { availableStations } from './transit'
import { stationKey } from './rail'
import { useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import rent from '../data/rent-samples.json'
import { useI18n } from './i18n'
import { fmt } from './utils'
import { PropertyFilterBar } from './PropertyFilterBar'
import { emptyFilters, matchesProperty, type PropertyFilters } from './property-filters.ts'
import './analysis.css'
import './references.css'

const stations = availableStations(rent.rows)
const wards = ['品川区', '港区'] as const
type Ward = (typeof wards)[number]
type Rent = (typeof rent.rows)[number]
const pageSize = 10
const unit = (row: Rent) => row.rent / row.area
const median = (list: number[]) => {
  if (!list.length) return '—'
  list.sort((a, b) => a - b)
  return fmt((list[Math.floor(list.length / 2)] + list[Math.floor((list.length - 1) / 2)]) / 2, 0)
}

function RentSamples() {
  const { t } = useI18n()
  const [ward, choose] = useState<Ward>(wards[0])
  const [filters, setFilters] = useState<PropertyFilters>(emptyFilters)
  const [sort, setSort] = useState('unit')
  const [page, setPage] = useState(0)
  const filteredSamples = (next: PropertyFilters) => rent.rows.filter((row) => matchesProperty(row, next))
  const rows = filteredSamples(filters)
  const selected = rows
    .filter((row) => row.ward === ward)
    .sort((a, b) =>
      sort === 'area' ? b.area - a.area : sort === 'rent' ? a.rent - b.rent : unit(a) - unit(b),
    )
  const pages = Math.ceil(selected.length / pageSize)
  const reset = () => {
    setPage(0)
    setSort('unit')
  }
  return (
    <>
      <div className="an-row ref-intro">
        <h2>
          {t('挂牌月租', '募集賃料')} <small>GaijinPot · {rent.month}</small>
        </h2>
        <button type="button" className="an-reset" disabled={sort === 'unit' && page === 0} onClick={reset}>
          <RotateCcw size={14} />
          {t('重置排序', '並び順をリセット')}
        </button>
      </div>
      <div className="ref-filters">
        <PropertyFilterBar
          value={filters}
          availableStations={stations}
          onChange={(next) => {
            setFilters(next)
            setPage(0)
          }}
          resultCount={(next) => filteredSamples(next).length}
          hideAge
          note={t(
            '预览显示两区合计。应用后两区的样本数、中位数和明细会同步更新。样本未提供楼龄。',
            'プレビューは2区の合計です。適用すると両区の件数、中央値、明細が更新されます。築年数の情報はありません。',
          )}
        />
      </div>
      <div className="ref-pair" role="group" aria-label={t('选择要查看明细的区', '明細を見る区を選択')}>
        {wards.map((w) => {
          const hits = rows.filter((r) => r.ward === w)
          return (
            <button
              type="button"
              className="an-panel ref-stat"
              key={w}
              aria-pressed={w === ward}
              onClick={() => {
                choose(w)
                setPage(0)
              }}
            >
              <span className="an-row">
                <b>{w}</b>
                <span className="an-tag">
                  {hits.length} {t('条', '件')}
                </span>
              </span>
              <span className="ref-label">{t('月租单价中位数', '月額㎡単価の中央値')}</span>
              <span className="an-value">
                <strong>{median(hits.map(unit))}</strong>
                {t('日元 / ㎡', '円 / ㎡')}
              </span>
              <span className="ref-label">
                {t('月租中位数', '賃料中央値')}　{median(hits.map((r) => r.rent))} {t('日元', '円')}
              </span>
            </button>
          )
        })}
      </div>
      <p className="an-note">
        {t(
          '点选区域卡片查看明细。单价按每条月租除以面积后取中位数。包含普通公寓、服务式公寓等，管理费口径未知。',
          '区のカードで明細を切り替えます。各物件の月額賃料を面積で割った値の中央値です。サービスアパート等も含み、管理費の扱いは不明です。',
        )}
      </p>
      <section className="an-panel ref-details">
        <div className="an-row">
          <h2>
            {ward} · {t('租金明细', '募集明細')}
          </h2>
          <label className="an-select">
            <select
              aria-label={t('明细排序', '並び順')}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value)
                setPage(0)
              }}
            >
              <option value="unit">{t('每平米租金从低到高', '㎡単価が安い順')}</option>
              <option value="rent">{t('月租从低到高', '賃料が安い順')}</option>
              <option value="area">{t('面积从大到小', '面積が広い順')}</option>
            </select>
            <ChevronDown size={16} />
          </label>
        </div>
        {selected.length > 0 ? (
          <>
            <div className="an-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      t('町名 · 车站', '町名・駅'),
                      t('户型 · 面积', '間取り・面積'),
                      t('月租（日元）', '賃料（円）'),
                      t('日元 / ㎡', '円 / ㎡'),
                      t('楼层', '階数'),
                      t('押金', '敷金'),
                      t('礼金', '礼金'),
                      t('原表行号', '元の行番号'),
                    ].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {selected.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
                    <tr key={row.line}>
                      <td>
                        {row.neighborhood}
                        <small>
                          {stationKey(row.station) || '—'}{' '}
                          {row.walk != null && '· ' + t('步行 ', '徒歩') + row.walk + t(' 分钟', '分')}
                        </small>
                      </td>
                      <td>
                        {row.layout} · {row.area} ㎡<small>{row.kind}</small>
                      </td>
                      <td>{fmt(row.rent)}</td>
                      <td>{fmt(unit(row), 0)}</td>
                      <td>
                        {row.floor ?? '—'} / {row.floors ?? '—'}
                      </td>
                      <td>{row.deposit == null ? '—' : fmt(row.deposit)}</td>
                      <td>{row.keyMoney == null ? '—' : fmt(row.keyMoney)}</td>
                      <td>{row.line}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="an-period">
              <button
                type="button"
                aria-label={t('上一页', '前のページ')}
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <span>
                {page + 1} / {pages}　·　{selected.length} {t('条', '件')}
              </span>
              <button
                type="button"
                aria-label={t('下一页', '次のページ')}
                disabled={page + 1 >= pages}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </>
        ) : (
          <p className="an-note">
            {t(
              '此区无匹配记录，请调整筛选条件或切换区域。',
              '該当する物件がありません。条件または区を変更してください。',
            )}
          </p>
        )}
      </section>
      <p className="an-note">
        <a
          target="_blank"
          rel="noreferrer"
          href="https://www.kaggle.com/datasets/anindyo237/tokyo-apartment-rental-prices-2026"
        >
          Kaggle · anindyo237 · v{rent.version} <ArrowUpRight size={13} />
        </a>
        {' · '}
        {t('作者标注 CC0。两区合计', '作者の表記はCC0。2区合計')} {rent.rows.length}{' '}
        {t(
          '条。样本来自面向外国人的租房平台，仅代表该月收录的挂牌信息。缺少房号和逐条日期，不能确认每一行都是独立住户。',
          '件。外国人向け賃貸サイトの当月の募集例です。部屋番号と個別の掲載日がなく、重複の可能性があります。',
        )}
      </p>
    </>
  )
}

export default function References() {
  return (
    <div className="analysis ref-page">
      <RentSamples />
    </div>
  )
}
