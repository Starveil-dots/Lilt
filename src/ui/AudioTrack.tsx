import { parseCues, mergeCues, type Language } from '../core/cues'
import { useState, useEffect, useRef, useLayoutEffect, type PointerEvent as PE } from 'react'
import {
  Music2,
  Volume2,
  VolumeX,
  Plus,
  AudioLines,
  Trash2,
  Flag,
  Repeat2,
  MessageSquare,
  BadgeCheck,
  Upload,
  ChevronRight,
} from 'lucide-react'
import { useStudio, modal, edit, update, problem, get, scrub, notify } from '../studio'
import { current } from '../core/clips'
import { noteLabel, covers } from '../core/note-time'
import {
  addMarker,
  prepareSound,
  resolveSound,
  setRange,
  wavFile,
  attachSound,
  soundAccept,
} from '../core/audio'
import { type Marker, type Project, fmt, pruneAssets, clamp } from '../core/model'
import { visitNote } from '../controls'
import { Btn, Dialog, Num, Select } from './parts'

type Envelope = { step: number; peaks: Float32Array }
const waveCache = new WeakMap<AudioBuffer, Envelope>()
function envelope(buffer: AudioBuffer) {
  const old = waveCache.get(buffer)
  if (old) return old
  const peaks = new Float32Array(Math.ceil(buffer.length / 64))
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < data.length; i++) {
      const n = i >> 6
      peaks[n] = Math.max(peaks[n], Math.abs(data[i]))
    }
  }
  const v = { step: buffer.sampleRate / 64, peaks }
  waveCache.set(buffer, v)
  return v
}
function Wave({
  p,
  offset,
  width,
  unit,
  scroll = 0,
  small = false,
}: {
  p: Project
  offset: number
  width: number
  unit: number
  scroll?: number
  small?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    [data, set] = useState<Envelope>()
  const h = small ? 39 : 74
  useEffect(() => {
    let live = true
    set(undefined)
    resolveSound(p)
      ?.then((buffer) => {
        if (live) set(envelope(buffer))
      })
      .catch(problem)
    return () => {
      live = false
    }
  }, [p.audio?.id])
  useLayoutEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const k = window.devicePixelRatio
    ctx.setTransform(k, 0, 0, k, 0, 0)
    ctx.clearRect(0, 0, width, h)
    if (!data) return
    const { peaks, step } = data
    ctx.fillStyle = p.audio?.muted ? '#717f97' : '#76cfbd'
    const scale = step / (p.fps * unit)
    for (let x = 0; x < width; x++) {
      const v = x + scroll - (small ? 14 : 0)
      if (v < 0 || v / unit >= p.frames) continue
      const start = v * scale + offset * step
      if (start >= peaks.length) continue
      let a = 0
      for (let i = Math.max(0, Math.floor(start)); i < Math.min(peaks.length, Math.ceil(start + scale)); i++)
        a = Math.max(a, peaks[i])
      const d = Math.max(0.65, Math.sqrt(a) * (h - 2) * 0.47)
      ctx.fillRect(x, h / 2 - d, 1, d * 2)
    }
  }, [data, p.fps, p.frames, offset, unit, scroll, width, p.audio?.muted])
  return (
    <canvas
      className="waveform"
      aria-label="音轨波形"
      ref={ref}
      width={Math.max(1, Math.round(width * devicePixelRatio))}
      height={h * devicePixelRatio}
      style={{ width: small ? width : '100%', height: h, left: scroll }}
    />
  )
}
export async function importWav(file: File) {
  const s = get(),
    data = await prepareSound(await wavFile(file), file.name)
  if (get().p !== s.p) throw Error('工程已切换，请重新导入音频')
  edit('导入音频', (p) => attachSound(p, data), { playing: false }, true)
}
export function AudioTools() {
  const p = useStudio((s) => s.p)
  return (
    <div className="row audioButtons">
      <Btn
        icon
        title="音轨、歌词与循环区间"
        active={!!p.audio || !!p.markers?.length}
        onClick={() => modal('audio')}
      >
        <Music2 />
      </Btn>
      <Btn icon title="在当前帧标记落点  Shift + B" onClick={beat}>
        <Flag />
      </Btn>
      {!!p.range && (
        <Btn
          icon
          title="取消片段循环"
          active
          onClick={() =>
            edit(
              '取消片段循环',
              (p) => {
                p.range = undefined
              },
              {},
              true,
            )
          }
        >
          <Repeat2 />
        </Btn>
      )}
    </div>
  )
}
export function beat() {
  const s = get()
  edit(
    '标记落点',
    (p) => {
      addMarker(p, s.time, 'beat', '落点')
    },
    { playing: s.playing },
    true,
  )
  notify('落点 · ' + fmt(s.time) + ' 帧')
}
export function bound(start: boolean) {
  const s = get(),
    a = s.p.range ?? [0, s.p.frames]
  const range: [number, number] = start
    ? [Math.floor(s.time), a[1]]
    : [a[0], Math.min(s.p.frames, Math.floor(s.time) + 1)]
  edit('指定片段循环', (p) => setRange(p, range), {}, true)
}
type RowProps = {
  p: Project
  unit: number
  scroll: number
  width: number
  time: number
  onSeek: (e: PE) => void
}
export function AudioRow({ p, unit, scroll, width, time, onSeek }: RowProps) {
  const notes = p.notes?.filter((n) => n.clip === current(p).action.id) ?? []
  if (!p.audio && !p.markers?.length && !notes.length && !p.range) return null
  const x = (t: number) => 14 + unit * t
  const toggle = () =>
    edit(
      '切换静音',
      (p) => {
        if (p.audio) p.audio.muted = !p.audio.muted
      },
      {},
      true,
    )
  return (
    <div className={'trackRowItem waveRow ' + (!p.audio ? 'compact' : '')}>
      <div className="trackLeft">
        <button className="trackTitle" title="音轨设置" onClick={() => modal('audio')}>
          <AudioLines />
          <span>{p.audio?.name ?? '标记与批注'}</span>
        </button>
        {p.audio && (
          <Btn icon title={p.audio.muted ? '恢复声音' : '静音'} onClick={toggle}>
            {p.audio.muted ? <VolumeX /> : <Volume2 />}
          </Btn>
        )}
      </div>
      <div className="trackGrid" onPointerDown={onSeek}>
        {p.range && (
          <div
            className="listenBand"
            style={{ left: x(p.range[0]), width: (p.range[1] - p.range[0]) * unit }}
          />
        )}
        {p.audio && (
          <Wave
            p={p}
            offset={p.audio.offset}
            width={Math.min(width, Math.max(1, p.frames * unit + 27 - scroll))}
            unit={unit}
            scroll={scroll}
            small
          />
        )}
        {p.markers?.map((m, i) => {
          const room = (p.markers?.[i + 1]?.time ?? p.frames) - m.time
          return (
            <button
              key={m.id}
              title={m.text + ' · ' + fmt(m.time) + ' 帧'}
              className={'cue ' + m.kind}
              style={{ left: x(m.time), maxWidth: Math.max(15, room * unit - 2) }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => scrub(m.time)}
              onDoubleClick={() => modal('audio')}
            >
              <Flag />
              {m.kind === 'lyric' && <span>{m.text}</span>}
            </button>
          )
        })}
        {notes.map(
          (n) =>
            n.from !== undefined && (
              <div
                key={'span-' + n.id}
                aria-hidden="true"
                className={'noteBand ' + n.status + (covers(n, time) ? ' current' : '')}
                style={{ left: x(n.from), width: Math.max(2, (n.to! - n.from) * unit) }}
              />
            ),
        )}
        {notes.map((n) => (
          <button
            key={n.id}
            title={'批注：' + n.text + ' · 第 ' + noteLabel(n) + ' 帧'}
            aria-label={'第 ' + noteLabel(n) + ' 帧批注：' + n.text}
            className={'cue note ' + n.status}
            style={{ left: x(n.time) }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              visitNote(n)
              modal('seeNote')
            }}
          >
            {n.status === 'done' ? <BadgeCheck /> : <MessageSquare />}
          </button>
        ))}
        <div className="playLine" style={{ left: x(time) }} />
      </div>
    </div>
  )
}
export function AudioDialog() {
  const p = useStudio((s) => s.p),
    time = useStudio((s) => s.time),
    audio = p.audio
  const input = useRef<HTMLInputElement>(null)
  const cueFile = useRef<HTMLInputElement>(null)
  const [lang, language] = useState<Language>('both'),
    [importInfo, showInfo] = useState('')
  const importFile = async (f: File) => {
    try {
      const info = parseCues(p, await f.text(), lang)
      if (get().p !== p) throw Error('动作已变化，请重新导入')
      if (info.items.length) edit('导入歌词与落点', (p) => mergeCues(p, info.items), {}, true)
      showInfo(
        '已导入 ' +
          info.items.length +
          ' 个标记' +
          (info.skipped ? ' · ' + info.skipped + ' 个不在本段内，延长动作后可再次导入' : ''),
      )
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const [text, setText] = useState(''),
    [kind, setKind] = useState<Marker['kind']>('lyric')
  const [frame, setFrame] = useState(time),
    [id, choose] = useState('')
  const [a, start] = useState(p.range?.[0] ?? 0),
    [b, end] = useState(p.range?.[1] ?? p.frames)
  const [err, fail] = useState(''),
    [pending, setBusy] = useState(false)
  const load = async (f: File) => {
    setBusy(true)
    fail('')
    try {
      await importWav(f)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const add = () => {
    if (kind === 'lyric' && !text.trim()) {
      fail('请输入歌词')
      return
    }
    fail('')
    edit(
      '编辑歌词与落点',
      (p) => {
        if (id) p.markers = p.markers?.filter((m) => m.id !== id)
        addMarker(p, frame, kind, text)
      },
      {},
      true,
    )
    choose('')
    setText('')
  }
  return (
    <Dialog title={'音轨与标记 · ' + current(p).action.name} cls="audioDialog" locked={pending}>
      <div className="dialogBody">
        <div className="row">
          <input
            ref={input}
            type="file"
            hidden
            accept={soundAccept}
            aria-label="选择音频"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void load(f)
              e.target.value = ''
            }}
          />
          <Btn className="secondary" disabled={pending} onClick={() => input.current?.click()}>
            <Upload />
            {pending ? '正在解码…' : audio ? '替换音频' : '导入音频'}
          </Btn>
          <strong className="filename">{audio?.name}</strong>
          <span className="grow" />
          {audio && (
            <>
              <small>{fmt(audio.duration, 3)} 秒</small>
              <Btn
                icon
                title="移除音轨"
                onClick={() =>
                  edit(
                    '移除音轨',
                    (p) => {
                      p.audio = undefined
                      pruneAssets(p)
                    },
                    {},
                    true,
                  )
                }
              >
                <Trash2 />
              </Btn>
            </>
          )}
        </div>
        {audio && (
          <>
            <div
              className="waveBox"
              onPointerDown={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                const t = clamp(Math.round(((e.clientX - r.left) / r.width) * p.frames), 0, p.frames - 1)
                scrub(t)
                setFrame(t)
              }}
            >
              <Wave p={p} offset={audio.offset} width={540} unit={540 / p.frames} />
              <i style={{ left: (frame / p.frames) * 100 + '%' }} />
            </div>
            <div className="row">
              <Num
                label="音频起点（秒）"
                prefix="从音频第"
                value={audio.offset}
                min={0}
                max={Math.max(0, audio.duration - 0.001)}
                step={0.01}
                suffix="秒起播"
                onChange={(n) =>
                  edit(
                    '移动音频起点',
                    (p) => {
                      p.audio!.offset = n
                    },
                    {},
                    true,
                  )
                }
              />
              <Btn
                className="secondary"
                onClick={() =>
                  edit(
                    '延长至音轨末尾',
                    (p) => {
                      p.frames = Math.max(p.frames, Math.ceil((audio.duration - audio.offset) * p.fps))
                      end(p.frames)
                    },
                    {},
                    true,
                  )
                }
              >
                延长至音轨末尾
              </Btn>
            </div>
          </>
        )}
        <hr />
        <div className="heading">
          <h2>片段循环</h2>
          <small>包含起帧，不含结束帧 · [ 和 ] 可直接标记</small>
        </div>
        <div className="row">
          <Num label="循环起帧" prefix="起" min={0} max={p.frames - 1} value={a} onChange={start} />
          <Num label="循环结束帧" prefix="止" min={1} max={p.frames} value={b} onChange={end} />
          <Btn
            className="secondary"
            disabled={!p.range}
            onClick={() => edit('清除片段循环', (p) => setRange(p), {}, true)}
          >
            清除
          </Btn>
          <Btn
            className="accentGhost"
            disabled={b - a < 1}
            onClick={() => {
              edit('循环片段', (p) => setRange(p, [a, b]), {}, true)
              update({ modal: undefined, time: a, playing: true })
            }}
          >
            <Repeat2 />
            循环试听
          </Btn>
        </div>
        <hr />
        <div className="heading">
          <h2>歌词与落点</h2>
          <small>Shift + B 标记当前帧</small>
        </div>
        <div className="row">
          <Select
            label="标记类型"
            options={[
              ['lyric', '歌词'],
              ['beat', '落点'],
            ]}
            value={kind}
            onChange={setKind}
          />
          <Num
            label="标记帧号"
            prefix="帧"
            min={0}
            max={p.frames - 0.000001}
            value={frame}
            onChange={setFrame}
          />
          <Btn onClick={() => setFrame(time)}>取当前帧</Btn>
        </div>
        <div className="row">
          <input
            aria-label="标记文字"
            placeholder={kind === 'lyric' ? '在这一帧唱出的歌词' : '落点名称（可选）'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) add()
            }}
          />
          <Btn className="secondary" onClick={add}>
            <Plus />
            {id ? '更新标记' : '添加标记'}
          </Btn>
        </div>
        <div className="row">
          <input
            type="file"
            hidden
            aria-label="选择歌词文件"
            accept=".lrc,.srt,.json"
            ref={cueFile}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importFile(f)
              e.target.value = ''
            }}
          />
          <Btn className="secondary" onClick={() => cueFile.current?.click()}>
            <Upload />
            导入 LRC / SRT / 时间表
          </Btn>
          <Select
            label="时间表语言"
            value={lang}
            onChange={language}
            options={[
              ['both', '原文与翻译'],
              ['ja', '日文'],
              ['zh', '中文'],
            ]}
          />
        </div>
        {importInfo && <small>{importInfo}</small>}
        {err && <span className="error">{err}</span>}
        {!!p.markers?.length && (
          <div className="markerList">
            {p.markers.map((m) => (
              <div key={m.id} className="row">
                <button
                  title="编辑标记"
                  onClick={() => {
                    choose(m.id)
                    setKind(m.kind)
                    setText(m.text)
                    setFrame(m.time)
                  }}
                >
                  <Flag />
                  {fmt(m.time)}　{m.text}
                </button>
                <Btn
                  icon
                  title={'移除标记 ' + fmt(m.time)}
                  onClick={() => {
                    edit(
                      '删除标记',
                      (p) => {
                        p.markers = p.markers?.filter((a) => a.id !== m.id)
                      },
                      {},
                      true,
                    )
                    choose('')
                    setText('')
                  }}
                >
                  <Trash2 />
                </Btn>
                <Btn
                  icon
                  title={'跳到 ' + fmt(m.time) + ' 帧'}
                  onClick={() => {
                    modal()
                    scrub(m.time)
                  }}
                >
                  <ChevronRight />
                </Btn>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="dialogFoot">
        <Btn className="primary" disabled={pending} onClick={() => modal()}>
          完成
        </Btn>
      </div>
    </Dialog>
  )
}
