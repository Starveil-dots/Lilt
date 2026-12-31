import { useState, useRef, useMemo } from 'react'
import {
  Download,
  FileImage,
  Film,
  Gamepad2,
  Images,
  Layers,
  Clapperboard,
  PenTool,
  Link2,
  Unlink2,
  MonitorPlay,
} from 'lucide-react'
import { useStudio, get, modal, notify, update } from '../studio'
import { Btn, Dialog, Num, Select, Color } from './parts'
import { materialSources } from '../core/production/media-state'
import { settings, outputNames, type Options, exportTo, rasterLayer } from '../core/export'
import { atlasSize } from '../core/game'
import { fmt } from '../core/model'
import { explain } from '../core/plan'
import { download } from '../io'
import { exportAudio } from '../core/audio'
import { productionView, viewOf } from '../core/production/cuts'
import { soundView, soundAvailable } from '../core/production/audio'
import { actions } from '../core/clips'
import { requireScale } from '../core/pixel'
import { languages, transcripts, versionNames } from '../core/ink/captions'
import { VideoOptions, useVideoOptions } from './VideoOptions'
import type { OutputKind } from '../desktop'
import { PlanView, type Estimate } from './RenderPlan'

const kinds = [
  ['png', FileImage],
  ['svg', PenTool],
  ['sequence', Images],
  ['gif', Film],
  ['mp4', Clapperboard],
  ['mov', Layers],
  ['game', Gamepad2],
  ['html', MonitorPlay],
] as const
const detail: Record<OutputKind, string> = {
  png: '当前帧 · 分块渲染，保留透明通道。',
  svg: '可在矢量软件中继续编辑各图层和曲线。',
  gif: '循环动图 · 256 色，透明部分为单级透明。',
  mp4: '8 位 H.264 · 空白区域填入底色，奇数尺寸向外补 1 像素。',
  mov: 'ProRes 4444 · 保留透明度，适合后期合成，文件较大。',
  sequence: '每帧一个 PNG，按连续编号写入新文件夹，适合剪辑合成。',
  game: 'ZIP 包含 PNG 图集、帧坐标 JSON、Godot 4 动画资源和可直接打开的预览页。',
  html: '单文件，双击离线播放。矢量随窗口重绘，点击暂停，可用 JavaScript 控制动作。文件包含可见图层使用的完整原图。',
}
function exportSummary(options: Options) {
  const m = options.audioReport
  const info = [
    options.warnings?.[0]?.label,
    options.wave && '含 WAV 与采样记录',
    m?.bitrate && 'AAC ' + m.bitrate,
    m && '音频峰值 ' + fmt(m.peak, 3) + ' · 增益 ' + fmt(m.gain * 100, 1) + '%',
  ].filter(Boolean)
  return info.length ? ' · ' + info.join(' · ') : ''
}
export function ExportDialog() {
  const root = useStudio((s) => s.p)
  const [scope, chooseScope] = useState(() => (get().desk ? get().renderScope : undefined))
  const p = useMemo(() => productionView(root, scope), [root, scope])
  const time = scope?.time ?? get().time,
    info = useStudio((s) => s.info),
    busy = useStudio((s) => s.busy)
  const [o, set] = useState(() => settings(p, 'png', time)),
    kind = o.kind
  const [link, setLink] = useState(true),
    [error, setError] = useState('')
  const [progress, setProgress] = useState({ ratio: 0, label: '' })
  const [includeAudio, soundOn] = useState(soundAvailable(p))
  const [wav, exportWave] = useState(false)
  const [fresh, skipCache] = useState(false)
  const pref = useVideoOptions()
  const [language, pickLang] = useState<'zh' | 'en' | 'none' | 'all'>(root.production?.flat?.language ?? 'none')
  const cancel = useRef(false)
  const [estimating, setEstimating] = useState(false)
  const [estimates, setEstimates] = useState<{ key: string; list: Estimate[] }>()
  const revision = useStudio((s) => s.revision)
  const range = scope?.shot ? 'shot:' + scope.shot : scope?.film ? 'film' : scope?.raw ? 'raw' : 'action'
  const planKey = JSON.stringify([o, range, fresh, language, pref.value, revision])
  const selectOutput = (key: string) => {
    const next = key.startsWith('shot:')
      ? { shot: key.slice(5), time: 0 }
      : { film: key === 'film', raw: key === 'raw', time: key === 'film' ? 0 : get().time }
    const scene = productionView(root, next)
    chooseScope(next)
    set(settings(scene, kind === 'game' && key !== 'action' ? 'png' : kind, next.time))
    setLink(true)
    setError('')
    soundOn(soundAvailable(scene))
  }
  const patch = (changes: Partial<Options>) => set((o) => ({ ...o, ...changes }))
  const still = kind === 'png' || kind === 'svg',
    video = kind === 'mp4' || kind === 'mov'
  const scale = (k: number) =>
    patch({ w: Math.max(1, Math.round(p.width * k)), h: Math.max(1, Math.round(p.height * k)) })
  const size = (key: 'w' | 'h', v: number) => {
    if (p.pixel) scale(Math.max(1, Math.round(v / (key === 'w' ? p.width : p.height))))
    else if (link) scale(v / (key === 'w' ? p.width : p.height))
    else patch({ [key]: v })
  }
  const changeFormat = (kind: OutputKind) => {
    set(settings(p, kind, time))
    setLink(true)
    setError('')
  }
  const progressFn = (ratio: number, label: string) => {
    if (cancel.current) throw Error('已取消导出')
    setProgress({ ratio, label })
  }
  const estimate = async () => {
    cancel.current = false
    setError('')
    setEstimates(undefined)
    setEstimating(true)
    update({ busy: true })
    try {
      const { planMovie } = await import('../core/production/movie')
      const list: Estimate[] = []
      for (const variant of language === 'all' ? languages : ([language] as const)) {
        const source = productionView(root, { ...scope, language: variant })
        const plan = await planMovie(
          source,
          {
            ...o,
            ...pref.value,
            fast: !!(o.fast && kind === 'mp4' && o.depth === 8 && pref.value.mode !== 'cpu'),
            fresh,
            language: variant,
          },
          progressFn,
        )
        list.push({ name: versionNames[variant], plan })
      }
      if (!cancel.current) setEstimates({ key: planKey, list })
    } catch (e) {
      if (!cancel.current) setError(explain(e))
    } finally {
      setEstimating(false)
      update({ busy: false })
    }
  }
  const run = async () => {
    update({ busy: true })
    cancel.current = false
    setProgress({ ratio: 0, label: '准备导出…' })
    setError('')
    const native = window.lilt
    const assembled = !!(video && native)
    const variant = language === 'all' ? ('none' as const) : language
    const options: Options = {
      ...o,
      ...pref.value,
      fast: !!(o.fast && kind === 'mp4' && o.depth === 8 && pref.value.mode !== 'cpu'),
      assembled,
      fresh,
      silent: !includeAudio,
      waveRequest:
        video && wav && includeAudio && soundAvailable(p)
          ? { documentId: get().documentId, revision: get().revision, version: info?.version ?? '' }
          : undefined,
      language: variant,
    }
    const data: Uint8Array[] = []
    let began = false
    try {
      if (video && !info?.ffmpeg) throw Error('没有检测到 FFmpeg，可改用 PNG 序列')
      if (native && video && language === 'all') {
        const subs = await transcripts(p)
        const dir = await native.series(o.name, subs)
        if (!dir) return
        const summaries = new Set<string>()
        try {
          for (const [i, version] of languages.entries()) {
            progressFn(i / 3, versionNames[version])
            const view = productionView(root, { ...scope, language: version })
            await native.begin({
              kind,
              name: o.name,
              variant: version,
              wav: !!options.waveRequest,
              fps: o.fps,
              frames: o.frames,
              assembled: true,
            })
            began = true
            const current = { ...options, language: version }
            await exportTo(
              view,
              current,
              async (bytes) => {
                if (cancel.current) throw Error('已取消导出')
                await native.append(bytes)
              },
              (n, text) => progressFn((i + n) / 3, versionNames[version] + ' · ' + text),
            )
            await native.finish(false, current.receipt, JSON.stringify(current.wave))
            summaries.add(exportSummary(current))
            began = false
          }
        } finally {
          await native.series()
        }
        notify('已导出三版视频和两份 SRT · ' + dir + [...summaries].join(''), false, true)
        update({ modal: undefined })
        return
      }
      if (native) {
        const path = await native.begin({
          kind,
          name: o.name,
          fps: o.fps,
          frames: o.frames,
          assembled,
          wav: !!options.waveRequest,
          audio: video && includeAudio && !assembled ? exportAudio(await soundView(p)) : undefined,
        })
        if (!path) return
        began = true
      }
      await exportTo(
        video ? productionView(root, { ...scope, language: variant }) : p,
        options,
        async (bytes) => {
          if (cancel.current) throw Error('已取消导出')
          if (native) await native.append(bytes)
          else data.push(bytes)
        },
        progressFn,
      )
      progressFn(1, video ? '等待视频编码完成…' : '正在写入文件…')
      if (native) await native.finish(false, options.receipt, JSON.stringify(options.wave))
      else {
        const ext = kind === 'game' || kind === 'sequence' ? 'zip' : kind
        download(new Blob(data as BlobPart[], { type: 'application/octet-stream' }), o.name + '.' + ext)
      }
      const warm = options.stats?.localPrograms?.reduce((n, row) => n + row.reused, 0) ?? 0
      notify(
        '已导出 · ' +
          outputNames[kind] +
          (options.video
            ? ' · ' +
              (options.video.compositing === 'float16' ? '浮点 16 位合成' : '自动精度合成') +
              ' / ' +
              (options.video.encoder === 'webcodecs' ? '硬件 AVC' : options.video.encoder) +
              (options.video.reason ? ' · ' + options.video.reason : '')
            : '') +
          (options.stats
            ? ' · 新渲染 ' +
              options.stats.encoded.length +
              ' 镜' +
              (options.stats.reused.length ? '，复用 ' + options.stats.reused.length + ' 镜' : '')
            : '') +
          (warm ? ' · 程序层复用 ' + warm + ' 帧' : '') +
          exportSummary(options),
        false,
        !!native,
      )
      update({ modal: undefined })
    } catch (e) {
      if (began) await native?.finish(true).catch(() => {})
      setError(explain(e) + (kind === 'sequence' && began ? '。已完整写出的帧会保留。' : ''))
    } finally {
      update({ busy: false })
    }
  }
  let note = '',
    bad = ''
  const plateCount =
    kind === 'html'
      ? materialSources(root)
          .filter((s) => s.file)
          .reduce((n, s) => n + s.frames, 0)
      : 0
  if (plateCount && !o.embed) bad = '离线播放需要勾选内嵌素材。'
  if (p.pixel && kind !== 'html') {
    try {
      requireScale(p, o.w, o.h)
    } catch (e) {
      bad = explain(e)
    }
  }
  if (kind === 'game' && o.compact)
    note =
      (o.allActions ? actions(p).length : 1) +
      ' 段动作 · 合并相同画面，裁掉透明边，保留每格停留时间和脚底挂点。'
  if (kind === 'game' && !o.compact) {
    try {
      const { total, width, height } = atlasSize(o)
      note = total + ' 张图集 · 首张 ' + width + ' × ' + height + ' px'
    } catch (e) {
      bad = explain(e)
    }
  }
  if (kind === 'svg') {
    const n = p.layers.filter((l) => l.visible && rasterLayer(l, p, o.time)).length
    note = p.production
      ? '普通矢量、单色、简单遮罩与相邻关节保留曲线。位图、嵌套遮罩、跨层关节等复杂合成会嵌入 PNG。'
      : n
        ? n + ' 个位图、局部变形或含擦除的图层将以 PNG 嵌入。'
        : '这帧的可见图层均保留为矢量。'
  }
  return (
    <Dialog title="导出作品" cls="exportDialog" locked={busy}>
      <div className="dialogBody">
        <div className="outputKinds">
          {kinds
            .filter(([id]) => !(scope?.film || scope?.shot || scope?.raw) || id !== 'game')
            .map(([id, Icon]) => (
              <Btn
                key={id}
                active={kind === id}
                onClick={() => changeFormat(id)}
                disabled={busy || (['mp4', 'mov'].includes(id) && !info?.ffmpeg)}
              >
                <Icon />
                {outputNames[id]}
              </Btn>
            ))}
        </div>
        {root.production && (
          <div className="row split scopeReadout">
            <strong>输出范围 · {p.frames} 帧</strong>
            <Select
              label="选择导出范围"
              value={range}
              onChange={selectOutput}
              disabled={busy}
              options={[
                ['action', '当前动作 · ' + (root.action?.name ?? root.name)],
                ['raw', '原画 · 不含制作台合成'],
                ...(root.production.shots.length
                  ? [['film', '整片 · ' + root.production.shots.length + ' 个镜头'] as const]
                  : []),
                ...root.production.shots.map((s, i) => ['shot:' + s.id, i + 1 + ' · ' + s.name] as const),
              ]}
            />
          </div>
        )}
        {estimates?.key === planKey && <PlanView estimates={estimates.list} />}
        <p className="muted">{detail[kind]}</p>
        {kind === 'gif' && (
          <p className="muted">
            每帧不超过 256 色（含透明）时精确保色。更多颜色按人眼感知近似，建议改用 MP4 或 PNG 序列。
          </p>
        )}
        <fieldset className="exportFields" disabled={busy}>
          {video && window.lilt && <VideoOptions {...pref} mp4={kind === 'mp4'} />}
          {video && window.lilt && (
            <div className="fieldRow">
              <span>编码前精度</span>
              <Select
                label="视频编码前精度"
                options={[
                  ['8', '自动合成 · 8 位输入'],
                  ...(kind === 'mp4' && pref.value.mode !== 'cpu'
                    ? [['fast', '快速合成 · GPU 优先'] as const]
                    : []),
                  ['16', '浮点合成 · 16 位输入'],
                ]}
                value={o.fast && pref.value.mode !== 'cpu' ? 'fast' : String(o.depth)}
                onChange={(d) => patch({ fast: d === 'fast', depth: d === '16' ? 16 : 8 })}
              />
            </div>
          )}
          {video && o.fast && pref.value.mode !== 'cpu' && (
            <small role="status">快速合成可能改变密集薄涂的颜色。精修请选自动或浮点合成。</small>
          )}
          {video && window.lilt && (
            <div className="fieldRow">
              <span>字幕版本</span>
              <Select
                label="输出字幕版本"
                value={language}
                onChange={pickLang}
                options={[
                  ['none', '无字幕'],
                  ['zh', '中文'],
                  ['en', '英文'],
                  ['all', '中、英、无字幕 + SRT'],
                ]}
              />
            </div>
          )}
          {video && viewOf(p) && (
            <label className="check">
              <input type="checkbox" checked={!fresh} onChange={(e) => skipCache(!e.target.checked)} />
              复用未改的镜头，只重渲有变化的部分
            </label>
          )}
          {video && soundAvailable(p) && (
            <label className="check">
              <input type="checkbox" checked={includeAudio} onChange={(e) => soundOn(e.target.checked)} />
              带声音 · {p.production?.audio?.length ? '多轨混音' : (p.audio?.name ?? '镜头原声')}
            </label>
          )}
          {video && includeAudio && soundAvailable(p) && window.lilt && (
            <label className="check">
              <input type="checkbox" checked={wav} onChange={(e) => exportWave(e.target.checked)} />
              同时保存编码前 WAV 与采样记录
            </label>
          )}
          {kind === 'mp4' && includeAudio && soundAvailable(p) && (
            <div className="fieldRow">
              <span>AAC 码率</span>
              <Num
                label="AAC 码率"
                suffix="kb/s"
                min={32}
                max={320}
                integer
                value={o.audioBitrate ?? 192}
                onChange={(audioBitrate) => patch({ audioBitrate })}
              />
            </div>
          )}
          {plateCount > 0 && (
            <label className="check">
              <input type="checkbox" checked={!!o.embed} onChange={(e) => patch({ embed: e.target.checked })} />
              内嵌外链素材（{plateCount} 源帧，视频按 PNG 写入，体积会增加）
            </label>
          )}
          {kind !== 'html' && (
            <>
              <div className="fieldRow">
                <span>每帧尺寸</span>
                <Num
                  label="导出宽度"
                  prefix="宽"
                  suffix="px"
                  value={o.w}
                  onChange={(v) => size('w', v)}
                  min={1}
                  integer
                />
                <Btn
                  icon
                  title="保持原始比例"
                  disabled={!!p.pixel}
                  active={link}
                  onClick={() => setLink(!link)}
                >
                  {link ? <Link2 /> : <Unlink2 />}
                </Btn>
                <Num
                  label="导出高度"
                  prefix="高"
                  suffix="px"
                  value={o.h}
                  onChange={(v) => size('h', v)}
                  min={1}
                  integer
                />
              </div>
              <div className="row chips exportSizes">
                {(p.pixel
                  ? [
                      [1, '原大'],
                      [2, '2×'],
                      [3, '3×'],
                      [4, '4×'],
                      [6, '6×'],
                      [8, '8×'],
                    ]
                  : [
                      [0.5, '½×'],
                      [1, '原大'],
                      [2, '2×'],
                      [4, '4×'],
                      [3840 / Math.max(p.width, p.height), '4K'],
                      [7680 / Math.max(p.width, p.height), '8K'],
                      [15360 / Math.max(p.width, p.height), '16K'],
                    ]
                ).map(([k, label]) => (
                  <Btn
                    key={label}
                    active={o.w === Math.round(p.width * Number(k)) && o.h === Math.round(p.height * Number(k))}
                    onClick={() => scale(Number(k))}
                  >
                    {label}
                  </Btn>
                ))}
              </div>
              {still ? (
                <div className="fieldRow">
                  <span>取样帧</span>
                  <Num
                    label="导出帧号"
                    min={0}
                    max={p.frames - 0.000001}
                    value={o.time}
                    step={0.1}
                    onChange={(time) => patch({ time })}
                  />
                </div>
              ) : (
                <div className="fieldRow">
                  <span>输出帧率</span>
                  <Num
                    label="输出帧率"
                    min={0.000001}
                    max={kind === 'gif' ? 100 : Infinity}
                    value={o.fps}
                    suffix="fps"
                    onChange={(fps) =>
                      patch({ fps, frames: Math.max(1, Math.round((p.frames * fps) / p.fps)) })
                    }
                  />
                  <span>
                    {o.frames} 帧 · {fmt(o.frames / o.fps, 4)} 秒
                  </span>
                </div>
              )}
              {kind !== 'gif' && !p.pixel && !o.compact && (
                <div className="fieldRow">
                  <span>抗锯齿</span>
                  <Select
                    label="抗锯齿"
                    value={String(o.sample)}
                    options={[
                      ['1', '原生采样'],
                      ['2', '2 × 2 超采样'],
                      ['4', '4 × 4 超采样'],
                    ]}
                    onChange={(n) => patch({ sample: Number(n) as 1 | 2 | 4 })}
                  />
                  {['png', 'sequence'].includes(kind) && (
                    <Select
                      label="PNG 通道位深"
                      options={[
                        ['8', '8 位 / 通道'],
                        ['16', '16 位 / 通道'],
                      ]}
                      value={String(o.depth)}
                      onChange={(d) =>
                        patch({
                          depth: Number(d) as 8 | 16,
                          sample: d === '16' && o.sample === 1 ? 2 : o.sample,
                        })
                      }
                    />
                  )}
                </div>
              )}
            </>
          )}
          <div className="fieldRow">
            <span>画布底色</span>
            {kind !== 'mp4' ? (
              <Select
                label="导出背景"
                value={o.background ? 'solid' : 'none'}
                options={[
                  ['none', '透明'],
                  ['solid', '纯色'],
                ]}
                onChange={(v) => patch({ background: v === 'solid' ? (p.background ?? '#172231') : null })}
              />
            ) : (
              <span>{o.autoMatte ? '透明区填充 ' + o.background : '不透明'}</span>
            )}
            {o.background && (
              <Color label="导出底色" color={o.background} onChange={(background) => patch({ background })} />
            )}
          </div>
          {kind === 'game' && (
            <>
              <div className="row split">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!o.compact}
                    onChange={(e) =>
                      patch({
                        compact: e.target.checked,
                        sample: 1,
                        allActions: e.target.checked && !!p.clips?.length,
                      })
                    }
                  />
                  去重与裁边
                </label>
                {!!p.clips?.length && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!o.allActions}
                      onChange={(e) =>
                        patch({
                          allActions: e.target.checked,
                          compact: e.target.checked || o.compact,
                          sample: 1,
                        })
                      }
                    />
                    全部动作 · {actions(p).length} 段
                  </label>
                )}
              </div>
              {o.compact && o.origin && (
                <div className="pair">
                  <Num
                    label="游戏挂点 X"
                    prefix="挂点 X"
                    value={o.origin[0]}
                    onChange={(x) => patch({ origin: [x, o.origin![1]] })}
                  />
                  <Num
                    label="游戏挂点 Y"
                    prefix="挂点 Y"
                    value={o.origin[1]}
                    onChange={(y) => patch({ origin: [o.origin![0], y] })}
                  />
                </div>
              )}
            </>
          )}
          {kind === 'game' && (
            <div className="three">
              <Num
                label="图集最长边"
                value={o.pageSize}
                min={1}
                integer
                prefix="边长"
                onChange={(pageSize) => patch({ pageSize })}
              />
              <Num
                label="列数（0 为自动）"
                value={o.columns}
                min={0}
                integer
                prefix="列数"
                onChange={(columns) => patch({ columns })}
              />
              <Num
                label="每帧单侧留白"
                value={o.pad}
                min={0}
                integer
                prefix="留白"
                suffix="px"
                onChange={(pad) => patch({ pad })}
              />
            </div>
          )}
        </fieldset>
        {note && <p className="muted">{note}</p>}
        {kind === 'game' && <p className="muted">列数 0 为自动。超过指定边长后分多张图集。</p>}
        {(bad || error) && (
          <p className="error" role="alert">
            {bad || error}
          </p>
        )}
        {busy && (
          <div className="progress">
            <div className="row split">
              <span>{progress.label}</span>
              <span>{(progress.ratio * 100).toFixed(1)}%</span>
            </div>
            <progress max={1} value={progress.ratio} />
          </div>
        )}
      </div>
      <div className="dialogFoot">
        {busy ? (
          <Btn
            className="danger"
            onClick={() => {
              cancel.current = true
            }}
          >
            {estimating ? '停止预估' : '停止导出'}
          </Btn>
        ) : (
          <>
            {video && window.lilt && (
              <Btn className="secondary planCheck" onClick={estimate} disabled={!!bad}>
                预估重渲
              </Btn>
            )}
            <Btn onClick={() => modal()}>取消</Btn>
            <Btn className="primary" disabled={!!bad} onClick={run}>
              <Download />
              导出{kind === 'game' ? '精灵包' : kind === 'sequence' ? '帧序列' : ' ' + kind.toUpperCase()}
            </Btn>
          </>
        )}
      </div>
    </Dialog>
  )
}
