import { useState, type FormEvent } from 'react'
import { Check, ChevronDown, RotateCcw, SlidersHorizontal } from 'lucide-react'
import {
  activeSources,
  defaultSettings,
  settingBounds,
  type CollectionSettings as Settings,
} from './collection-settings'
import { useI18n } from './i18n'
import { api, fmt } from './utils'
import './collection-settings.css'

type Amount = keyof typeof settingBounds
type Source = 'suumo' | 'towers' | 'rehouse'
type Category = Exclude<keyof Settings, Amount | Source | 'revision'>
type Draft = Omit<Settings, Amount> & Record<Amount, number | ''>
const amounts = Object.keys(settingBounds) as Amount[]
const fields = Object.keys(defaultSettings) as (keyof Settings)[]

function invalid(key: Amount, value: Draft[Amount]) {
  const [min, max] = settingBounds[key]
  return value === '' || !Number.isInteger(value) || value < min || value > max
}

export default function CollectionSettings({
  settings,
  runningSettings,
  salePages,
  onSaved,
  refresh,
}: {
  settings: Settings
  runningSettings?: Settings
  salePages: number
  onSaved: (settings: Settings) => void
  refresh: () => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [feedback, setFeedback] = useState<'saved' | 'error' | 'conflict' | 'saving'>()
  const values = draft ?? settings
  const dirty = fields.some((key) => key !== 'revision' && values[key] !== settings[key])
  const stale = values.revision !== settings.revision || feedback === 'conflict'
  const saving = feedback === 'saving'
  const invalidForm = amounts.some((k) => invalid(k, values[k]))
  const active = activeSources(invalidForm ? settings : (values as Settings))
  const pending = runningSettings && settings.revision !== runningSettings.revision
  const sources: { key: Source; name: string; categories: [Category, string][]; gap: Amount }[] = [
    {
      key: 'suumo',
      name: 'SUUMO',
      categories: [
        ['suumoRent', t('出租', '賃貸')],
        ['suumoSale', t('二手公寓', '中古マンション')],
        ['suumoCondo', t('新建公寓', '新築マンション')],
        ['suumoHouse', t('新建独栋', '新築戸建て')],
      ],
      gap: 'pageSeconds',
    },
    {
      key: 'towers',
      name: 'TOWERS.SELECT',
      categories: [
        ['towersRent', t('出租', '賃貸')],
        ['towersSale', t('出售', '売買')],
      ],
      gap: 'towersSeconds',
    },
    { key: 'rehouse', name: '三井のリハウス', categories: [], gap: 'rehouseSeconds' },
  ]
  function edit(update: Partial<Draft>) {
    setFeedback(undefined)
    const next = { ...values, ...update }
    setDraft(fields.every((k) => next[k] === settings[k]) ? undefined : next)
  }
  function discard() {
    setDraft(undefined)
    setFeedback(undefined)
    if (stale) refresh()
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (saving || invalidForm || !dirty || stale) return
    setFeedback('saving')
    try {
      const saved = await api<Settings>('collection/settings', 'PUT', values)
      onSaved(saved)
      setDraft(undefined)
      setFeedback('saved')
    } catch (error) {
      const conflict = error instanceof Error && error.message === 'settings_conflict'
      setFeedback(conflict ? 'conflict' : 'error')
      if (conflict) refresh()
    }
  }
  function numeric(key: Amount, label: string, unit: string, disabled = false, source?: string) {
    const [min, max] = settingBounds[key]
    const bad = invalid(key, values[key])
    const invalidId = 'pref-' + key + '-error'
    return (
      <label className={'pref-number' + (source ? ' pref-gap' : '')}>
        <span>{label}</span>
        <span className="pref-input">
          <input
            type="number"
            inputMode="numeric"
            aria-label={source ? source + ' ' + label : label}
            autoComplete="off"
            disabled={disabled && !bad}
            required
            min={min}
            max={max}
            step={1}
            aria-invalid={bad}
            aria-describedby={bad ? invalidId : undefined}
            value={values[key]}
            onChange={(e) => edit({ [key]: e.target.value === '' ? '' : Number(e.target.value) })}
          />
          <span>{unit}</span>
        </span>
        {bad && (
          <small id={invalidId}>
            {t('请填整数', '整数で入力')} {min}–{max}
          </small>
        )}
      </label>
    )
  }
  const paused = t('已暂停', '休止中')
  const seconds = t('秒', '秒')
  const summary = active.count
    ? [
        t(`${active.count} 个来源`, `掲載元 ${active.count} 件`),
        t('详情', '詳細') +
          ' ' +
          (active.detailLimit ? fmt(active.detailLimit, 0) + t(' 页/天', ' 件/日') : paused),
        t('图片', '画像') +
          ' ' +
          (active.imageLimit ? fmt(active.imageLimit, 0) + t(' 张/天', ' 枚/日') : paused),
      ].join(' · ')
    : t('已暂停全部来源', 'すべての掲載元が休止中です')
  const noOffers = !values.suumo || (!values.suumoSale && !values.suumoRent)
  return (
    <section className="panel capture-prefs">
      <h2>
        <button
          type="button"
          className="pref-toggle"
          aria-expanded={open}
          aria-controls="collection-options"
          onClick={() => setOpen(!open)}
        >
          <span className="pref-icon">
            <SlidersHorizontal size={18} />
          </span>
          <span className="pref-heading">
            <span>{t('采集设置', '収集設定')}</span>
            <span className="muted">{summary}</span>
          </span>
          <span className="pref-expand">
            {dirty
              ? t('未保存', '未保存')
              : pending
                ? t('下次生效', '次回から適用')
                : open
                  ? t('收起', '閉じる')
                  : t('调整', '変更')}
            <ChevronDown size={17} />
          </span>
        </button>
      </h2>
      <form id="collection-options" onSubmit={save} hidden={!open}>
        <fieldset disabled={saving}>
          <div className="pref-caption">
            <h3>{t('数据来源', '掲載元')}</h3>
            <span className="muted">
              {t(
                '关闭后保留历史记录，相关图片暂停下载。',
                '停止後も履歴は残り、該当する画像の取得は休止します。',
              )}
            </span>
          </div>
          {sources.map(({ key, name, categories, gap }) => {
            const enabled = values[key]
            const any = categories.some(([k]) => values[k])
            return (
              <div className="pref-source" key={key}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className="pref-source-name"
                  onClick={() => {
                    const update: Partial<Draft> = { [key]: !enabled }
                    if (!enabled && !any) for (const [k] of categories) update[k] = true
                    edit(update)
                  }}
                >
                  <span className="pref-track" aria-hidden="true" />
                  {name}
                </button>
                <div className="pref-options">
                  {categories.length ? (
                    categories.map(([k, title]) => (
                      <button
                        type="button"
                        key={k}
                        aria-label={name + ' ' + title}
                        disabled={!enabled}
                        aria-pressed={enabled && values[k]}
                        onClick={() => {
                          const last =
                            values[k] && !categories.some(([other]) => other !== k && values[other])
                          edit(last ? { [k]: false, [key]: false } : { [k]: !values[k] })
                        }}
                      >
                        {enabled && values[k] && <Check size={13} />} {title}
                      </button>
                    ))
                  ) : (
                    <span className="muted">{t('仅出租', '賃貸のみ')}</span>
                  )}
                </div>
                {numeric(gap, t('网页间隔', 'ページ間隔'), seconds, !enabled, name)}
              </div>
            )
          })}
          <div className="pref-limits">
            <div className="between pref-caption">
              <h3>{t('SUUMO 每日采集', 'SUUMO の1日あたりの収集')}</h3>
              {numeric(
                'listLimit',
                t('每区每类列表上限', '区・種別ごとの一覧上限'),
                t('页', 'ページ'),
                !values.suumo,
                'SUUMO',
              )}
            </div>
            <div className="pref-grid">
              {numeric('detailLimit', t('详情总上限', '詳細の合計上限'), t('页', '件'), noOffers)}
              {numeric(
                'rentDetailLimit',
                t('其中出租详情上限', 'うち賃貸の上限'),
                t('页', '件'),
                !values.suumo || !values.suumoRent || values.detailLimit === 0,
              )}
              {numeric('imageLimit', t('图片下载上限', '画像取得上限'), t('张', '枚'), noOffers)}
              {numeric(
                'imageSeconds',
                t('图片间隔', '画像間隔'),
                seconds,
                noOffers || values.imageLimit === 0,
              )}
            </div>
            <p className="muted">
              {t(
                '出租和二手公寓共用总额，按实际待核对数量为出租预留名额。先查已关注和只差一份楼层信息的二手公寓，再查出租，最后补其他二手公寓。',
                '合計枠のうち賃貸の確認に必要な件数を上限まで確保します。お気に入りと残り1件で所在階が揃う中古マンション、賃貸、その他の中古マンションの順に確認します。',
              )}
              {!invalidForm &&
                active.rent &&
                Number(values.rentDetailLimit) > active.rentDetailLimit &&
                t(
                  `当前每天最多核对 ${fmt(active.rentDetailLimit, 0)} 页出租详情。`,
                  `現在の設定では賃貸を1日最大${fmt(active.rentDetailLimit, 0)}件確認します。`,
                )}
              {t('详情或图片上限填 0 可暂停对应任务。', '詳細・画像は各上限を 0 にすると休止できます。')}
            </p>
          </div>
          {values.suumo &&
          values.suumoSale &&
          values.detailLimit &&
          values.listLimit &&
          values.listLimit < salePages ? (
            <p className="pref-warning">
              {t(
                `最近的二手公寓列表单区最多有 ${salePages} 页。两区列表未采完时会跳过二手公寓详情核对。`,
                `直近の中古マンション一覧は1区あたり最大${salePages}ページです。両区の一覧をすべて取得できない場合、中古マンションの詳細確認をスキップします。`,
              )}
            </p>
          ) : null}
          <p className="muted">
            {t(
              '缩短间隔可能触发访问限制。采集器会遵守网站要求的更长间隔和异常暂停规则。',
              '待ち時間を短くするとアクセス制限を受ける可能性があります。サイト側の待ち時間や異常時の休止を優先します。',
            )}
          </p>
          {!values.suumo && !values.towers && !values.rehouse && (
            <p className="pref-warning">
              {t(
                '所有来源已关闭，后续批次将跳过采集。',
                'すべての掲載元がオフのため、次回以降の収集をスキップします。',
              )}
            </p>
          )}
          {stale ? (
            <p role="alert" className="pref-warning">
              {t(
                '其他设备已修改设置。请重新载入后再编辑。',
                '別の端末で設定が変更されました。再読み込みしてから編集してください。',
              )}
            </p>
          ) : feedback === 'error' ? (
            <p role="alert" className="pref-warning">
              {t('未能保存，请检查连接后重试。', '保存できませんでした。接続を確認して再度お試しください。')}
            </p>
          ) : null}
          <div className="pref-actions">
            <button
              type="button"
              className="link"
              disabled={stale}
              onClick={() => edit({ ...defaultSettings, revision: settings.revision })}
            >
              <RotateCcw size={14} />
              {t('恢复默认', '初期値に戻す')}
            </button>
            <span role="status" className="muted">
              {feedback === 'saved' && <b>{t('已保存。', '保存しました。')}</b>}
              {runningSettings
                ? t('本轮继续使用原设置，下次采集生效。', '実行中の収集には影響せず、次回から適用されます。')
                : t('更改从下次采集生效。', '変更は次回の収集から適用されます。')}
            </span>
            <div className="row">
              <button type="button" className="icon-text" disabled={!draft && !stale} onClick={discard}>
                {stale ? t('重新载入', '再読み込み') : t('撤销更改', '変更を取り消す')}
              </button>
              <button type="submit" className="primary" disabled={saving || !dirty || invalidForm || stale}>
                {saving ? t('保存中…', '保存中…') : t('保存设置', '設定を保存')}
              </button>
            </div>
          </div>
        </fieldset>
      </form>
    </section>
  )
}
