import { useEffect, useState } from 'react'
import { AlertCircle, ChevronRight, Clock3, Images, RefreshCw } from 'lucide-react'
import { useI18n } from './i18n'
import { api, fmt, now } from './utils'
import CollectionSettings from './CollectionSettings'
import { activeSources, type CollectionSettings as Settings } from './collection-settings'
import { dailyStart, reachedDailyStart } from './collection-schedule'
import './collection.css'

type Segment = { source: string; ward: string; kind: 'sale' | 'rent' | 'condo' | 'house' }
type Group = Segment & {
  asOf: string | null
  pages: number
  total: number
  seen: number
  added: number
  changed: number
  ignored: number
  at: string
}
type DailyMedia = {
  day: string
  limit: number
  attempted: number
  retired?: number
  added: number
  saved: number
  failed: number
  delta: number
  initial: boolean
}
type DetailQueue = {
  day: string
  limit: number
  tried: number
  total: number
  unseen: number
  unresolved: number
  complete: number
  shinagawa: number
  minato: number
  sampleDays: number
  avgNew: number | null
  estimateDays: number | null
}
type Report = {
  day: string
  running: boolean
  settings: Settings
  runningSettings?: Settings
  dbBytes: number
  units: { ward: string; kind: string; ads: number; units: number; median: number }[]
  groups: Group[]
  errors: { source: string; ward: string; kind: string; message: string }[]
  detailUsage: { day: string; limit: number; tried: number; rentTried: number; rentLimit: number }
  detail?: DetailQueue
  media: {
    links: number
    plans: number | null
    uniqueImages: number
    pending: number
    failed: number
    daily?: DailyMedia
  }
  pauses: { host: string; reason: string; until?: number }[]
}

const district = (ward: string) => (ward === 'minato' ? '港区' : ward === 'shinagawa' ? '品川区' : ward)
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
function tokyo(value: string) {
  const instant = new Date(value.replace(' ', 'T') + 'Z')
  return Number.isFinite(instant.getTime()) ? clock.format(instant) : '—'
}

function DetailUsage({ usage }: { usage: Report['detailUsage'] }) {
  const { t } = useI18n()
  const { day, limit, tried, rentLimit, rentTried } = usage
  const quota = (used: number, max: number) => (
    <strong>
      {fmt(used, 0)}
      {max > 0 && ' / ' + fmt(max, 0)} {t('页', '件')}
      {max === 0 && t(' · 已暂停', '・休止中')}
    </strong>
  )
  return (
    <div className="between capture-quota">
      <span>
        {day && day !== now() ? <time dateTime={day}>{day}</time> : t('今日', '本日')} · SUUMO{' '}
        {t('详情共用额度', '詳細の共通枠')} {quota(tried, limit)}
      </span>
      <span>
        {t('其中出租', 'うち賃貸')} {quota(rentTried, rentLimit)}
      </span>
    </div>
  )
}

function DetailProgress({ detail, shortList }: { detail: DetailQueue; shortList: boolean }) {
  const { t } = useI18n()
  const { day, tried, limit, unseen, shinagawa, minato, sampleDays, avgNew, estimateDays } = detail
  function forecast() {
    if (!unseen) return t('本轮挂牌已全部核对。', '掲載物件の初回確認が完了しました。')
    if (limit <= 0)
      return t(
        '二手公寓暂无预计额度，暂不估算完成时间。',
        '中古マンションの見込み枠がないため、完了予測は表示しません。',
      )
    if (shortList)
      return t(
        '当前列表上限低于最近所需的页数，列表采集不完整时会跳过详情核对。',
        '一覧の上限が直近の必要ページ数を下回っています。一覧をすべて取得できない場合は詳細の確認をスキップします。',
      )
    if (avgNew == null) {
      const days = fmt(Math.ceil(unseen / limit), 0)
      return t(
        `按预计额度，不计新增和重试，首轮核对还需约 ${days} 天。估算日均新增尚需下一次完整采集。`,
        `見込み枠を使うと、新着と再試行を除き初回確認にはあと約${days}日かかります。新着の集計には次回の全件収集が必要です。`,
      )
    }
    const rate = t(
      `根据最近 ${sampleDays} 天的完整记录，平均每天新增 ${fmt(avgNew, 1)} 条。`,
      `集計対象の${sampleDays}日間の新着は1日平均${fmt(avgNew, 1)}件です。`,
    )
    if (avgNew >= limit) return rate + t('按预计额度，积压不会减少。', '見込み枠では未確認件数は減りません。')
    if (estimateDays == null) return rate
    return (
      rate +
      t(
        `按每日预计额度核对、扣除新增且不计重试，首轮还需约 ${fmt(estimateDays, 0)} 天。`,
        `毎日の見込み枠を使うと、初回確認はあと約${fmt(estimateDays, 0)}日で完了する見込みです（新着を含み、再試行を除く）。`,
      )
    )
  }
  return (
    <section className="panel">
      <div className="between capture-heading">
        <h2>SUUMO · {t('二手公寓详情', '中古マンション詳細')}</h2>
        <span className="muted">
          {limit
            ? t('本批次已用 / 每日预计额度', '今回の使用数 / 1日の見込み枠')
            : t('本批次已用', '今回の使用数')}{' '}
          <strong>
            {fmt(tried, 0)}
            {limit > 0 && ' / ' + fmt(limit, 0)}
          </strong>{' '}
          {t('页', 'ページ')}
        </span>
      </div>
      <dl className="capture-stats">
        <div>
          <dt>{t('待首次核对', '初回確認待ち')}</dt>
          <dd>{fmt(unseen, 0)}</dd>
        </div>
        <div>
          <dt>{t('核对后缺项或失效', '情報不足・掲載終了')}</dt>
          <dd>{fmt(detail.unresolved, 0)}</dd>
        </div>
        <div>
          <dt>{t('已核对且三项齐全', '3項目確認済み')}</dt>
          <dd>{fmt(detail.complete, 0)}</dd>
        </div>
        <div>
          <dt>{t('挂牌总数', '掲載総数')}</dt>
          <dd>{fmt(detail.total, 0)}</dd>
        </div>
      </dl>
      <p className="muted">
        {day} {t('挂牌中待首次核对', '掲載分の初回確認待ち')} · 品川区 {fmt(shinagawa, 0)} · 港区{' '}
        {fmt(minato, 0)} ·{' '}
        {t(
          '核对楼层、总层数和朝向。已关注房源优先，其次是只差一份楼层信息的疑似重复组。出租未用完的额度可用于二手公寓。',
          '所在階・建物階数・向きを確認します。お気に入りに続き、残り1件で所在階が揃う重複候補を優先します。賃貸の未使用分は中古マンションに使えます。',
        )}
      </p>
      <p className="muted">{forecast()}</p>
    </section>
  )
}

function ImageQueueDay({ daily }: { daily: DailyMedia }) {
  const { t } = useI18n()
  const { day, attempted, limit, added, saved, failed, delta, initial } = daily
  const movement =
    delta < 0
      ? t('待处理净减少', '処理待ちの純減')
      : delta > 0
        ? t('待处理净增加', '処理待ちの純増')
        : t('待处理无变化', '処理待ちの増減なし')
  return (
    <div className="capture-day">
      <div className="between capture-quota">
        <span>
          <time dateTime={day}>{day}</time> · {t('图片任务', '画像処理')}
        </span>
        <span>
          {limit ? t('已用 / 每日配额', '使用数 / 1日の上限') : t('已暂停 · 已用', '休止中・使用数')}{' '}
          <strong>
            {fmt(attempted, 0)}
            {limit > 0 && ' / ' + fmt(limit, 0)}
          </strong>
        </span>
      </div>
      {limit > 0 && (
        <progress
          aria-label={t('图片任务配额使用量', '画像処理の上限に対する使用数')}
          max={limit}
          value={Math.min(attempted, limit)}
        />
      )}
      <dl className="capture-stats">
        <div>
          <dt>{t('新入队', '新規追加')}</dt>
          <dd>{fmt(added, 0)}</dd>
        </div>
        <div>
          <dt>{t('成功', '保存成功')}</dt>
          <dd>{fmt(saved, 0)}</dd>
        </div>
        <div>
          <dt>{t('失败且不再重试', '失敗（再試行なし）')}</dt>
          <dd>{fmt(failed, 0)}</dd>
        </div>
        <div>
          <dt>{movement}</dt>
          <dd className={delta < 0 ? 'capture-ok' : delta > 0 ? 'capture-partial' : undefined}>
            {delta < 0 ? '−' : delta > 0 ? '+' : ''}
            {fmt(Math.abs(delta), 0)}
          </dd>
        </div>
      </dl>
      {!!daily.retired && (
        <p className="muted">
          {t('已从待处理数量中扣除多余的缩略图任务', '不要なサムネイルの処理を待ち件数から除外')} ·{' '}
          {fmt(daily.retired, 0)}
        </p>
      )}
      {initial && (
        <p className="capture-initial">
          <AlertCircle size={14} />
          {t(
            '首次批量入库，当日任务量不能用来估算日常增量。',
            '初回の一括登録日です。この日の追加数から通常の1日分の増加量は推定できません。',
          )}
        </p>
      )}
    </div>
  )
}

export default function Collection({
  view,
}: {
  view: (ward: string, source: string, kind: Segment['kind']) => void
}) {
  const { t } = useI18n()
  const [data, setData] = useState<Report>()
  const [error, fail] = useState(false)
  const [busy, wait] = useState(true)
  const [version, refresh] = useState(0)
  useEffect(() => {
    let active = true
    let running = false
    async function read() {
      if (running) return
      running = true
      wait(true)
      try {
        const next = await api<Report>('collection')
        if (active) {
          setData((previous) =>
            previous && previous.settings.revision > next.settings.revision ? previous : next,
          )
          fail(false)
        }
      } catch {
        if (active) fail(true)
      } finally {
        running = false
        if (active) wait(false)
      }
    }
    const update = () => {
      if (!document.hidden) void read()
    }
    void read()
    const timer = window.setInterval(update, 60_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [version])
  const groups = data?.groups ?? []
  const media = data?.media
  const sum = (field: 'seen' | 'added' | 'changed' | 'ignored') => groups.reduce((n, r) => n + r[field], 0)
  const last = groups
    .map((g) => g.at)
    .sort()
    .at(-1)
  const kind = (value: string) =>
    value === 'rent'
      ? t('出租', '賃貸')
      : value === 'sale'
        ? t('出售', '売買')
        : value === 'condo'
          ? t('新建公寓', '新築マンション')
          : value === 'house'
            ? t('新建独栋', '新築戸建て')
            : value === 'media'
              ? t('图片', '画像')
              : value === 'detail'
                ? t('二手公寓详情', '中古マンション詳細')
                : value === 'rent-detail'
                  ? t('出租详情', '賃貸詳細')
                  : value
  const today = now()
  const effective = data?.runningSettings ?? data?.settings
  const salePages = Math.max(
    0,
    ...(data?.groups ?? []).filter((g) => g.source === 'SUUMO' && g.kind === 'sale').map((g) => g.total),
  )
  const paused = effective && !activeSources(effective).count
  const stale =
    !paused &&
    data?.day &&
    (new Date(today).getTime() - new Date(data.day).getTime()) / 86400000 >
      (reachedDailyStart(new Date()) ? 0 : 1)
  return (
    <div className="capture-view">
      <div className="between capture-tools">
        <span className="row">
          <Clock3 size={16} />
          {paused
            ? t('自动采集已暂停 · 每分钟刷新', '自動収集を休止中・毎分更新')
            : t(
                `东京时间每天 ${dailyStart} 开始 · 每分钟刷新`,
                `毎日 ${dailyStart} 開始（日本時間）・毎分更新`,
              )}
        </span>
        <button className="icon-text" disabled={busy} onClick={() => refresh((v) => v + 1)}>
          <RefreshCw size={15} />
          {t('刷新', '更新')}
        </button>
      </div>
      {error && (
        <p role="alert" className="capture-alert">
          {t('刷新失败，暂时无法获取最新状态。', '最新の収集状況を取得できませんでした。')}
        </p>
      )}
      {!data && busy && <div className="no-hit">{t('读取中…', '読み込み中…')}</div>}
      {data && (
        <>
          <CollectionSettings
            settings={data.settings}
            runningSettings={data.runningSettings}
            salePages={salePages}
            onSaved={(settings) => {
              setData((current) =>
                current && current.settings.revision < settings.revision ? { ...current, settings } : current,
              )
              refresh((v) => v + 1)
            }}
            refresh={() => refresh((v) => v + 1)}
          />
          {data.detailUsage && <DetailUsage usage={data.detailUsage} />}
          {(stale || data.pauses.length > 0 || data.errors.length > 0) && (
            <div className="capture-alert">
              <strong className="row">
                <AlertCircle size={16} />
                {t('需要留意', '確認事項')}
              </strong>
              {stale && (
                <p>
                  {t(
                    '最近的计划时间之后还没有新批次记录，下面显示上次的结果。',
                    '直近の予定日分はまだ記録されていません。前回の結果を表示しています。',
                  )}
                </p>
              )}
              {data.pauses.map((p) => (
                <p key={p.host}>
                  {p.reason === 'maintenance' && p.until
                    ? t(
                        `${p.host} 返回维护提示，暂停访问至 ${clock.format(p.until)} JST。`,
                        `${p.host} からメンテナンスの応答があり、${clock.format(p.until)} JST までアクセスを休止します。`,
                      )
                    : [t('暂停访问', 'アクセス休止中'), p.host, p.reason].join(' · ')}
                </p>
              ))}
              {data.errors.map((e) => (
                <p key={[e.source, e.ward, e.kind].join('/')}>
                  {[e.source, district(e.ward), kind(e.kind), e.message].filter(Boolean).join(' · ')}
                </p>
              ))}
            </div>
          )}
          <section className="panel">
            <div className="between capture-heading">
              <h2>
                {data.running ? t('采集中', '収集中') : t('最近批次', '直近の収集')}{' '}
                <small>{data.day || '—'}</small>
              </h2>
              {last && (
                <span className="muted">
                  {t('最近成功', '最終成功')}　{tokyo(last)} JST
                </span>
              )}
            </div>
            {groups.length ? (
              <>
                <dl className="capture-stats">
                  {[
                    [t('已记录', '記録済み'), sum('seen')],
                    [t('新增档案', '新規登録'), sum('added')],
                    [t('价格变动', '価格変更'), sum('changed')],
                    [t('跳过', 'スキップ'), sum('ignored')],
                  ].map(([name, count]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{fmt(Number(count), 0)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="muted">
                  {t(
                    '统计按来源分开，同一套房可能重复出现。采集到的报价不代表仍在售、在租或已成交。',
                    '掲載元をまたいで同じ物件が含まれる場合があります。記録された価格は現在の募集状況や成約を示しません。',
                  )}
                </p>
              </>
            ) : (
              <p className="muted">
                {data.day
                  ? t('该批次还没有成功记录。', '今回の成功記録はまだありません。')
                  : t('尚无采集记录。', 'まだ記録がありません。')}
              </p>
            )}
          </section>
          {!!data.units?.length && (
            <section className="panel">
              <h2>{t('本批次按户统计', '今回の住戸別集計')}</h2>
              <table className="unit-summary">
                <thead>
                  <tr>
                    <th>{t('区域 · 类型', '地域・種別')}</th>
                    <th>{t('挂牌', '掲載')}</th>
                    <th>{t('合并后', '統合後')}</th>
                    <th>{t('报价中位数', '価格中央値')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.units.map((row) => (
                    <tr key={row.ward + row.kind}>
                      <td>
                        {row.ward} · {kind(row.kind)}
                      </td>
                      <td>{fmt(row.ads, 0)}</td>
                      <td>{fmt(row.units, 0)}</td>
                      <td>
                        {fmt(row.median / 10000, 4)} {t('万', '万円')}
                        {row.kind === 'rent' ? '/月' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">
                {t(
                  '本表不含新房。同一户在每个区的出租、二手出售分别计一次，取当天最低挂牌价。未确认的候选仍分开计算，批次未完成时只统计已采集部分。',
                  '新築を除き、区ごとに賃貸・中古売買を分け、同じ住戸は当日の最低掲載価格で1件と数えます。未確認の候補は別々に集計します。収集中は途中経過です。',
                )}
              </p>
            </section>
          )}
          {groups.length > 0 && (
            <section className="panel">
              <h2>{t('分区进度', 'エリア別の進捗')}</h2>
              <p className="muted">
                {t(
                  'SUUMO 按页记录，出售指二手公寓。新房按广告或销售期次单列，跳过纯土地广告。其他来源每区每类按整组记录。点选任一行可查看该组历史档案。',
                  'SUUMO の売買は中古マンションです。新築は掲載・販売期ごとに分け、土地広告は除きます。その他は区と種別ごとに記録します。各行から該当グループの全記録を確認できます。',
                )}
              </p>
              <div className="capture-row capture-labels" aria-hidden="true">
                <span>{t('来源', '掲載元')}</span>
                <span>{t('区域 · 类型', '地域・種別')}</span>
                <span>{t('进度', '進捗')}</span>
                <span>{t('记录', '記録')}</span>
                <span>{t('新增', '新規')}</span>
                <span>{t('改价', '変更')}</span>
                <span>{t('最近成功', '最終成功')}</span>
              </div>
              {groups.map((g) => (
                <button
                  key={[g.source, g.ward, g.kind].join('/')}
                  className="capture-row capture-item"
                  title={t('查看该组房源', 'グループの物件を見る')}
                  onClick={() => view(district(g.ward), g.source, g.kind)}
                >
                  <strong>
                    {g.source}
                    {g.asOf && g.asOf !== data.day && (
                      <small>
                        {t('来源日期', '基準日')} {g.asOf}
                      </small>
                    )}
                  </strong>
                  <span>
                    {district(g.ward)} · {kind(g.kind)}
                  </span>
                  <span className={g.pages < g.total ? 'capture-partial' : 'capture-ok'}>
                    {g.pages}/{g.total}
                    {g.source === 'SUUMO' ? t(' 页', '頁') : t(' 组', '組')}
                  </span>
                  <span>
                    <i>{t('记录', '記録')} </i>
                    {fmt(g.seen, 0)}
                  </span>
                  <span>
                    <i>{t('新增', '新規')} </i>
                    {fmt(g.added, 0)}
                  </span>
                  <span>
                    <i>{t('改价', '変更')} </i>
                    {fmt(g.changed, 0)}
                  </span>
                  <span title={tokyo(g.at) + ' JST'}>{tokyo(g.at).slice(-5)}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </section>
          )}
          {data.detail?.day && (
            <DetailProgress
              detail={data.detail}
              shortList={salePages > (data.runningSettings ?? data.settings).listLimit}
            />
          )}
          {media && (
            <section className="panel capture-media">
              <h2 className="row">
                <Images size={17} />
                {t('图片与户型图', '写真・間取り図')}
              </h2>
              {media.daily?.day && <ImageQueueDay daily={media.daily} />}
              <h3>{t('全库当前状态', 'データベース全体の状況')}</h3>
              <dl className="capture-stats media-stats">
                {[
                  [t('已关联', '登録画像'), media.links],
                  [t('其中户型图', 'うち間取り図'), media.plans ?? 0],
                  [t('去重后', '重複除外後'), media.uniqueImages],
                  [t('待处理', '処理待ち'), media.pending],
                  [t('失败', '失敗'), media.failed],
                ].map(([name, count]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{fmt(Number(count), 0)}</dd>
                  </div>
                ))}
              </dl>
              <p className="muted">
                {t(
                  `自动采集每条 SUUMO 档案最多保存 1 张户型图和 5 张照片，图片请求至少间隔 ${effective?.imageSeconds} 秒。`,
                  `SUUMO の自動収集では1件につき間取り図1枚と写真5枚までを${effective?.imageSeconds}秒以上の間隔で取得します。`,
                )}
              </p>
              <p className="muted">
                {t('数据库含图片', '画像を含むデータベース')}　
                {data.dbBytes >= 1e9 ? fmt(data.dbBytes / 1e9) + ' GB' : fmt(data.dbBytes / 1e6, 1) + ' MB'}
                {t(
                  ' · 达到 300 GB 暂停下载图片。原始网页另存 30 天。',
                  ' ・ 300 GB で画像の取得を停止します。元のページは別途 30 日間保存します。',
                )}
              </p>
            </section>
          )}
        </>
      )}
    </div>
  )
}
