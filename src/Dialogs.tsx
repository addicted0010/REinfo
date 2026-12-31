import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, FileUp, Images, Trash2, X } from 'lucide-react'
import { direction, errors, useI18n } from './i18n'
import type { Candidate, Listing, MediaKind } from './types'
import { api, exterior, last, now, money } from './utils'

export type Modal = 'about' | 'add' | 'price' | 'import' | 'media' | null
interface Props {
  modal: Modal
  close: () => void
  listing?: Listing
  update: (l: Listing) => void
  reload: () => Promise<Listing[]>
  visit: (l: Listing) => void
  toast: (s: string) => void
}
const accepts = 'image/jpeg,image/png,image/webp'
interface Attachment {
  file: File
  kind: MediaKind
  picked: boolean
}

function LocalImage({ file }: { file: File }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  return url ? <img src={url} alt={file.name} /> : null
}
export function Dialogs({ modal, close, listing: l, update, visit, toast, reload }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const { lang, t } = useI18n()
  const [busy, wait] = useState(false)
  const [problem, issue] = useState('')
  const [type, setType] = useState<'rent' | 'sale'>(modal === 'price' && l ? l.kind : 'sale')
  const [precision, setPrecision] = useState('date')
  const [images, setImages] = useState<Attachment[]>([])
  const [rows, stage] = useState<Candidate[]>([])
  const [fileUrl, focus] = useState('')
  const [category, tab] = useState<MediaKind>(() =>
    l?.media.length && !l.media.some((m) => m.kind === 'photo') ? 'plan' : 'photo',
  )
  const [html, fromHTML] = useState(false)
  const [target, setTarget] = useState(0)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  async function run(fn: () => Promise<void>) {
    if (busy) return
    issue('')
    wait(true)
    try {
      await fn()
    } catch (e) {
      const row = (e as { row?: number }).row
      issue((row ? '#' + row + ' · ' : '') + errors(e, t))
    } finally {
      wait(false)
    }
  }
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    const fd = new FormData(ev.currentTarget)
    const read = (key: string) => String(fd.get(key) || '').trim()
    const num = (key: string) => (read(key) ? Number(read(key)) : null)
    const amount = { date: read('date'), yen: Math.round(Number(read('yen')) * 10000) }
    run(async () => {
      if (modal === 'price' && l) {
        const rec = await api('listings/' + l.id + '/history', 'POST', amount)
        update(rec)
        toast(
          rec.history.length > l.history.length
            ? t('已保存报价', '価格を記録しました')
            : t('已存在相同报价', '同じ記録が既にあります'),
        )
      } else {
        const data: Candidate = {
          building: read('building'),
          room: read('room'),
          kind: type,
          area: num('area'),
          layout: read('layout'),
          floor: num('floor'),
          floors: num('floors'),
          station: read('station').replace(/駅$/, ''),
          walk: num('walk'),
          source: 'Manual',
          url: read('url'),
          address: read('address'),
          direction: read('direction') || null,
          built: read('built') || null,
          history: [amount],
          ...(read('lat') || read('lng') ? { lat: num('lat')!, lng: num('lng')! } : {}),
        }
        const result = await api('listings', 'POST', data)
        update(result)
        visit(result)
        toast(t('房源已保存', '物件を保存しました'))
      }
      close()
    })
  }
  const mediaPost = (id: string, kind: MediaKind, file: File) =>
    api('listings/' + id + '/media?kind=' + kind, 'POST', file)
  function upload(files: File[]) {
    if (!l || !files.length) return
    run(async () => {
      for (const file of files) {
        const next = await mediaPost(l.id, category, file)
        update(next)
        focus(last(next.media.filter((m) => m.kind === category)).url)
      }
      toast(t('图片已保存到 Mac mini', 'Mac mini に画像を保存しました'))
    })
  }
  function parse(files: File[]) {
    if (!files.length) return
    stage([])
    setImages([])
    setTarget(0)
    run(async () => {
      const docs = files.filter((f) => /\.(json|html?)$/i.test(f.name))
      if (!docs.length) throw Error('invalid_archive')
      if (docs.some((f) => f.size > 10 * 1024 * 1024)) throw Error('too_large')
      if (docs.length > 1) {
        if (files.length !== docs.length || docs.some((f) => /\.json$/i.test(f.name)))
          throw Error('invalid_batch')
        const { parseHomes } = await import('./importHomes')
        const batch: Candidate[] = []
        for (const [i, file] of docs.entries()) {
          try {
            batch.push(...parseHomes(await file.text()))
          } catch {
            throw Object.assign(Error('invalid_archive'), { row: i + 1 })
          }
        }
        fromHTML(true)
        stage(batch)
        return
      }
      const doc = docs[0]
      const text = await doc.text()
      if (/\.json$/i.test(doc.name)) {
        if (files.length !== 1) throw Error('invalid_batch')
        fromHTML(false)
        let items
        try {
          items = JSON.parse(text)
        } catch {
          throw Error('invalid_json')
        }
        if (
          !Array.isArray(items) ||
          !items.length ||
          items.some(
            (o) =>
              typeof o?.building !== 'string' ||
              !Array.isArray(o.history) ||
              o.history.length < 1 ||
              !['rent', 'sale'].includes(o.kind) ||
              o.history.some(
                (h: unknown) =>
                  !(
                    h &&
                    typeof h === 'object' &&
                    'date' in h &&
                    typeof h.date === 'string' &&
                    'yen' in h &&
                    Number.isSafeInteger(h.yen)
                  ),
              ),
          )
        )
          throw Error('invalid_json')
        stage(items)
      } else {
        const { parseHomes, findImages } = await import('./importHomes')
        const items = parseHomes(text)
        const media = findImages(text).flatMap(({ name, kind }) => {
          const same = files.filter((f) => f.name === name && accepts.split(',').includes(f.type))
          return same.length === 1 ? [{ file: same[0], kind, picked: false }] : []
        })
        setImages(media)
        fromHTML(true)
        stage(items)
      }
    })
  }
  function save() {
    run(async () => {
      const { added, updated, skipped } = await api<{ added: number; updated: number; skipped: number }>(
        'import',
        'POST',
        rows,
      )
      const stored = await reload()
      const r = rows[target]
      let result =
        stored.find((k) => k.id === r.id) || stored.find((k) => k.url === r.url && k.kind === r.kind)
      if (html && result)
        for (const file of images.filter((f) => f.picked)) {
          result = await mediaPost(result.id, file.kind, file.file)
          update(result)
        }
      if (result) visit(result)
      close()
      toast(
        t(
          '新增 ' + added + ' · 更新 ' + updated + ' · 跳过 ' + skipped,
          '追加 ' + added + ' · 更新 ' + updated + ' · 変更なし ' + skipped,
        ),
      )
    })
  }
  function gallery(item: Listing) {
    const refPhoto = exterior(item)
    const reference = t('楼栋外观参考图', '建物外観の参考写真')
    const media = {
      photo: item.media.filter((m) => m.kind === 'photo'),
      plan: item.media.filter((m) => m.kind === 'plan'),
    }
    const options = media[category].map((m) => ({ url: m.url, id: m.id }))
    if (category === 'photo' && refPhoto) options.push({ url: refPhoto.url, id: '' })
    const selected = options.find((m) => m.url === fileUrl) || options[0]
    return (
      <div className="gallery">
        <div className="between">
          <div className="switch">
            {(['photo', 'plan'] as const).map((k) => (
              <button
                key={k}
                aria-pressed={category === k}
                onClick={() => {
                  tab(k)
                  focus('')
                }}
              >
                {k === 'photo' ? t('照片', '写真') : t('户型图', '間取り図')} {media[k].length}
              </button>
            ))}
          </div>
          {item.url && (
            <a className="link" target="_blank" rel="noreferrer" href={item.mediaUrl || item.url}>
              {item.mediaUrl ? t('原页图库', '掲載元の写真') : t('原始页面', '掲載元')}
              <ExternalLink size={15} />
            </a>
          )}
        </div>
        {selected ? (
          <>
            {!selected.id && !media.photo.length && (
              <div className="muted">
                {t(
                  '暂无房源照片，下图为楼栋外观参考图。',
                  '物件写真は未登録です。建物外観の参考写真を表示しています。',
                )}
              </div>
            )}
            <a className="photo-large" target="_blank" rel="noreferrer" href={selected.url}>
              <img src={selected.url} alt={selected.id ? item.building : reference} />
            </a>
            {options.length > 1 && (
              <div className="thumbs">
                {options.map((o, index) => (
                  <button key={o.url} aria-pressed={o.url === selected.url} onClick={() => focus(o.url)}>
                    <img alt={o.id ? item.building + ' ' + (index + 1) : reference} src={o.url} />
                    {!o.id && <span aria-hidden="true">{t('参考图', '参考写真')}</span>}
                  </button>
                ))}
              </div>
            )}
            {selected.id ? (
              <button
                className="link danger"
                onClick={() => {
                  if (confirm(t('从本地档案删除这张图片？', 'この画像を削除しますか？')))
                    run(async () => {
                      update(await api('listings/' + item.id + '/media/' + selected.id, 'DELETE'))
                      focus('')
                    })
                }}
              >
                <Trash2 size={14} />
                {t('删除图片', '削除')}
              </button>
            ) : (
              refPhoto && (
                <p className="muted">
                  {reference} ·{' '}
                  <a href={refPhoto.source} target="_blank" rel="noreferrer">
                    {refPhoto.author} / Wikimedia Commons
                  </a>{' '}
                  ·{' '}
                  <a
                    href={'https://creativecommons.org/licenses/by-sa/' + refPhoto.licence + '/'}
                    target="_blank"
                    rel="noreferrer"
                  >
                    CC BY-SA {refPhoto.licence}
                  </a>
                </p>
              )
            )}
          </>
        ) : (
          <div className="photo-large empty-photo">
            <Images size={32} />
            {category === 'plan'
              ? t('此档案还没有本地户型图', '間取り図は未登録です')
              : t('此档案还没有本地照片', '写真は未登録です')}
          </div>
        )}
        <label className="pick">
          <FileUp size={17} />
          {category === 'plan' ? t('上传户型图', '間取り図を追加') : t('上传照片', '写真を追加')}
          <input
            type="file"
            accept={accepts}
            multiple
            disabled={busy}
            onChange={(e) => {
              upload(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
        </label>
        <p className="muted">
          {t('仅添加可保存的图片，每张不超过 10 MB。', '保存可能な画像のみ。1枚10MBまで。')} JPEG / PNG / WebP
        </p>
      </div>
    )
  }
  const names = {
    add: t('添加房源', '物件を追加'),
    price: t('记录挂牌价', '掲載価格を記録'),
    import: t('导入资料', 'データ取込'),
    media: t('照片与户型图', '写真・間取り図'),
    about: t('数据说明', 'データについて'),
  }
  const quote = (
    <>
      <label>
        {t('挂牌价', '掲載価格')} ({t('万日元', '万円')}
        {type === 'rent' ? '/月' : ''}) *
        <input
          name="yen"
          type="number"
          min="0.0001"
          step="0.0001"
          placeholder={type === 'rent' ? '23.5' : '9800'}
          required
        />
      </label>
      <label>
        <span className="between">
          {t('记录时间', '記録日')} *{' '}
          <button
            className="link"
            type="button"
            onClick={() => setPrecision(precision === 'date' ? 'month' : 'date')}
          >
            {precision === 'date' ? t('只记月份', '月単位に変更') : t('精确到日', '日単位に変更')}
          </button>
        </span>
        <input
          required
          type={precision}
          name="date"
          key={precision}
          max={now().slice(0, precision === 'date' ? 10 : 7)}
          defaultValue={now().slice(0, precision === 'date' ? 10 : 7)}
        />
      </label>
    </>
  )
  return (
    <dialog
      ref={ref}
      className={'dialog ' + modal}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div className="dialog-content">
        <div className="between">
          <h2>{modal && names[modal]}</h2>
          <button className="icon" disabled={busy} onClick={close} title={t('关闭', '閉じる')}>
            <X size={18} />
          </button>
        </div>
        {(modal === 'media' || modal === 'price') && l && (
          <div className="muted">
            {l.building} {l.room && '#' + l.room} · {l.floor && l.floor + t(' 楼', '階')} {l.layout}
          </div>
        )}
        {(modal === 'add' || modal === 'price') && (
          <form onSubmit={submit}>
            {modal === 'add' && (
              <>
                <div className="switch full">
                  {(['sale', 'rent'] as const).map((k) => (
                    <button type="button" key={k} onClick={() => setType(k)} aria-pressed={type === k}>
                      {k === 'sale' ? t('出售', '売買') : t('出租', '賃貸')}
                    </button>
                  ))}
                </div>
                <label>
                  {t('楼名 / 栋号', '建物名・棟名')} *<input name="building" required maxLength={160} />
                </label>
                <label>
                  {t('房号（选填）', '部屋番号（任意）')}
                  <input name="room" maxLength={32} />
                </label>
              </>
            )}
            {quote}
            {modal === 'add' && (
              <>
                <label className="full">
                  {t('地址', '所在地')}
                  <input name="address" />
                </label>
                <label>
                  {t('面积', '専有面積')} (㎡)
                  <input type="number" step="0.01" min="0.01" name="area" />
                </label>
                <label>
                  {t('户型', '間取り')}
                  <input name="layout" placeholder="2LDK" />
                </label>
                <label>
                  {t('楼层', '所在階')}
                  <input name="floor" type="number" />
                </label>
                <label>
                  {t('总楼层', '総階数')}
                  <input name="floors" type="number" min={1} />
                </label>
                <label>
                  {t('朝向', '方角')}
                  <select name="direction">
                    <option value="">—</option>
                    {['東', '南東', '南', '南西', '西', '北西', '北', '北東'].map((x) => (
                      <option key={x} value={x}>
                        {direction(x, lang)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('建成月份', '築年月')}
                  <input type="month" name="built" />
                </label>
                <label>
                  {t('最近车站', '最寄駅')}
                  <input name="station" />
                </label>
                <label>
                  {t('步行分钟', '徒歩分数')}
                  <input type="number" name="walk" min={0} />
                </label>
                <label className="full">
                  {t('原始链接', '掲載元URL')}
                  <input type="url" name="url" placeholder="https://" />
                </label>
                <label>
                  {t('地图纬度', '緯度')}
                  <input type="number" name="lat" min={-90} max={90} step="any" />
                </label>
                <label>
                  {t('地图经度', '経度')}
                  <input type="number" name="lng" min={-180} max={180} step="any" />
                </label>
                <div className="muted full">
                  {t(
                    '已知楼栋自动匹配位置。新楼栋可填经纬度显示在地图上。',
                    '登録済みの建物は自動で照合されます。新しい建物は座標を入力すると地図に表示できます。',
                  )}
                </div>
              </>
            )}
            <button disabled={busy} className="primary full">
              {t('保存到 Mac mini', 'Mac mini に保存')}
            </button>
          </form>
        )}
        {modal === 'media' && l && gallery(l)}
        {modal === 'import' && (
          <>
            <p>
              {t(
                '可批量选择已保存的 HOME’S 单户网页，或选择一个 RE Info JSON 文件。只解析本地文件。',
                '保存した HOME’S 住戸ページ（複数可）か、RE Info JSON ファイル1件を選択します。端末上だけで処理します。',
              )}
            </p>
            <label className="pick">
              <FileUp size={20} />
              {t('选择 HTML / JSON 和可选的图片', 'HTML / JSON と任意の画像を選択')}
              <input
                disabled={busy}
                type="file"
                multiple
                accept={'.html,.htm,.json,' + accepts}
                onChange={(e) => {
                  parse(Array.from(e.target.files || []))
                  e.target.value = ''
                }}
              />
            </label>
            <p className="muted">
              {t(
                '网页需含房间档案原链接与历史表。导入单个网页时可一并选择获准保存的图片，按文件名匹配后预览。',
                '元の住戸URLと履歴表を含むHTMLが必要です。HTML が1件の場合は利用可能な添付画像を同時に選び、ファイル名で照合できます。',
              )}
            </p>
            {rows.length > 0 && (
              <>
                <div className="preview-list">
                  {rows.map((item, i) => (
                    <div key={i} className="preview-row">
                      <b>{item.building}</b> {typeof item.room === 'string' && item.room && '#' + item.room} ·{' '}
                      {item.kind === 'rent' ? t('出租', '賃貸') : t('出售', '売買')} · {item.history.length}
                      {t(' 条', ' 件')}
                      <div className="muted">
                        {item.history[0].date} – {last(item.history).end || last(item.history).date} ·{' '}
                        {money(last(item.history).yen)} {t('万日元', '万円')}
                      </div>
                    </div>
                  ))}
                </div>
                {images.length > 0 && (
                  <>
                    {rows.length > 1 && (
                      <select
                        aria-label={t('图片归属', '画像の保存先')}
                        value={target}
                        onChange={(e) => setTarget(Number(e.target.value))}
                      >
                        {rows.map((r, i) => (
                          <option key={i} value={i}>
                            {r.kind === 'sale'
                              ? t('图片归入出售档案', '売買に画像を追加')
                              : t('图片归入出租档案', '賃貸に画像を追加')}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="thumbs">
                      {images.map((img, i) => (
                        <label key={i}>
                          <LocalImage file={img.file} />
                          <input
                            type="checkbox"
                            checked={img.picked}
                            onChange={() =>
                              setImages(images.map((f, j) => (i === j ? { ...f, picked: !f.picked } : f)))
                            }
                          />
                          {img.kind === 'plan' ? t('户型图', '間取り') : t('照片', '写真')}
                        </label>
                      ))}
                    </div>
                  </>
                )}
                <button disabled={busy} className="primary" onClick={save}>
                  {t('确认导入', '取り込む')}
                </button>
              </>
            )}
            <button
              className="link"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const records = await api<Listing[]>('listings')
                  const blob = new Blob(
                    [
                      JSON.stringify(
                        records.map(({ media, watch, ...fields }) => fields),
                        null,
                        2,
                      ),
                    ],
                    { type: 'application/json' },
                  )
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(blob)
                  a.download = 're-info-' + now() + '.json'
                  a.click()
                  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
                })
              }
            >
              {t(
                '导出全部房源和历史 JSON（不含图片和关注状态）',
                '全物件と価格履歴をJSONで書き出す（画像と保存状態は除外）',
              )}
            </button>
          </>
        )}
        {modal === 'about' && (
          <div className="help">
            <p>
              {t(
                '个人本地版 · 初始资料核验于 2026 年 12 月 24 日。价格来自公开挂牌档案，不代表当前在售、在租或最终成交。',
                '個人用ローカル版 · 初期データは2026年12月24日に確認。掲載価格は現在の募集状況や成約価格を示しません。',
              )}
            </p>
            <strong>TOWERS.SELECT · SUUMO · 三井のリハウス</strong>
            <p>
              {t(
                '支持按日采集品川区和港区的公开挂牌样本。各来源覆盖不同，可能重复。TOWERS.SELECT 记录同规格广告的最低报价。请在「采集状态」查看最近一次结果。',
                '品川区と港区の公開募集情報を毎日収集できます。掲載元により対象が異なり、重複する場合があります。TOWERS.SELECT は同条件の最安値です。直近の結果は「収集状況」をご覧ください。',
              )}
            </p>
            <strong>{t('同户识别', '同一住戸の確認')}</strong>
            <p>
              {t(
                '系统核对楼栋、房号、户型图、照片与租赁条件，自动合并把握高的挂牌。可在「房源去重」中查看依据、撤销合并或处理待确认项。同一户的租售分开计数，详情保留各平台独立的报价记录。',
                '建物、部屋番号、間取り図、写真、賃貸条件を照合し、確度の高い組を自動統合します。「重複の確認」で候補の統合・除外・取り消しができます。賃貸と売買は別々に集計し、掲載元ごとの価格履歴は残ります。',
              )}
            </p>
            <strong>LIFULL HOME’S</strong>
            <p>
              {t(
                'HOME’S 未开启自动采集。可从「导入资料」补充按月或连续月段记录的历史，或在详情页手动补录价格。',
                'HOME’S の自動収集は行っていません。月単位の掲載履歴は「データ取込」から追加できます。詳細画面で価格を手入力することもできます。',
              )}
            </p>
            <strong>{t('地图与媒体', '地図と画像')}</strong>
            <p>
              <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">
                国土地理院（淡色地図）
              </a>{' '}
              ·{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                © OpenStreetMap contributors
              </a>
              <br />
              <a href="https://www.e-stat.go.jp/gis" target="_blank" rel="noreferrer">
                総務省統計局 令和2年国勢調査 町丁・字等別境界
              </a>{' '}
              ·{' '}
              <a href="https://nlftp.mlit.go.jp/isj/" target="_blank" rel="noreferrer">
                国土交通省 街区レベル位置参照情報 2025
              </a>{' '}
              ·{' '}
              <a href="https://dataset.address-br.digital.go.jp/" target="_blank" rel="noreferrer">
                デジタル庁 アドレス・ベース・レジストリ
              </a>{' '}
              ·{' '}
              <a href="https://www.houjin-bangou.nta.go.jp/download/zenken/" target="_blank" rel="noreferrer">
                国税庁法人番号公表サイト
              </a>{' '}
              ·{' '}
              <a href="https://front.geospatial.jp/plateau_portal_site/" target="_blank" rel="noreferrer">
                東京都 PLATEAU 2025
              </a>{' '}
              ·{' '}
              <a
                href="https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html"
                target="_blank"
                rel="noreferrer"
              >
                厚生労働省 医療情報ネット
              </a>{' '}
              · 国土地理院「住居表示住所」（RE Info 加工）
            </p>
            <p>
              {t(
                '底图在线加载，楼名和地址在本机匹配。3D 默认只显示楼栋匹配、核对过楼名与位置的公寓地图点和手动定位。取消“只看楼栋”可显示近似位置，3D 用灰紫色柱、2D 用虚线标记。多栋楼可能共用门牌参考点。法人登记地址仅供推测。楼栋照片不代表室内情况，版权与来源可在图库查看。',
                '背景地図はオンラインで取得し、建物名と住所は端末内で照合します。3D の初期表示は建物の照合結果、建物名と位置を照合した物件の地図ピン、手入力地点に限ります。「建物のみ」を解除すると概算位置を 3D では灰紫色の棒、2D では破線で示します。住居番号の代表点は複数棟で共通の場合があります。法人の所在地は推定のみに使用します。外観写真は住戸内の写真ではありません。画像の出典はギャラリーに表示します。',
              )}
            </p>
            <p>
              {t(
                'PLATEAU 楼栋位置按门牌、总层数和建筑轮廓匹配。设施地址只作近似参考。点 Google Maps 或 Yahoo!マップ 时，会将楼名和区町丁目发给所选网站。搜索结果不会自动保存。',
                'PLATEAU の建物は住所、総階数と建物の輪郭を照合します。施設の所在地は概算位置の参考に使います。Google Maps または Yahoo!マップ を選ぶと、建物名と区・町丁目を選択したサイトに送ります。検索結果は自動保存されません。',
              )}
            </p>
          </div>
        )}
        {busy && <p role="status">{t('处理中…', '処理中…')}</p>}
        {problem && (
          <div role="alert" className="danger">
            {problem}
          </div>
        )}
      </div>
    </dialog>
  )
}
