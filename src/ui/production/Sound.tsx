import { useState, useMemo, useEffect, useRef } from 'react'
import { AudioLines, Plus, Trash2, Copy, VolumeX, Volume2 } from 'lucide-react'
import { type Project, fmt, clamp } from '../../core/model'
import {
  audioGroup,
  lanes,
  clipBuffer,
  type SoundEdit,
  mouthSet,
  mouthTile,
  dialogueSamples,
} from '../../core/production/audio'
import { type SoundClip, type Lane } from '../../core/production/data'
import { wavFile, soundAccept } from '../../core/audio'
import { importSound, lips, dispatch } from '../../production'
import { get, notify, problem } from '../../studio'
import { Btn, Num, Select } from '../parts'
import { Field, LayerChoice, Layout, Section, useDesk } from './Workspace'
import { gainAt, volumeSampler } from '../../core/production/gain'
import { VolumeKeys } from './VolumeKeys'
import { VoiceTrack } from './VoiceTrack'

const trackList = Object.entries(lanes) as [Lane, string][]
function Peaks({ p, item }: { p: Project; item: SoundClip }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let gone = false
    clipBuffer(p, item)
      .then((buf) => {
        if (gone) return
        const data = dialogueSamples(buf, item.offset, item.duration),
          el = ref.current!,
          c = el.getContext('2d')!
        const start = buf.sampleRate * item.offset,
          width = (item.duration * buf.sampleRate) / el.width
        c.clearRect(0, 0, el.width, el.height)
        c.fillStyle = { dialogue: '#90e3c8', sfx: '#ffbd95', music: '#c9bdff' }[item.lane]
        const span = item.duration * (item.clip === '@film' ? (p.production?.filmFps ?? p.fps) : p.fps)
        const volume = item.gainKeys?.length ? volumeSampler(item.gainKeys) : () => item.gain
        for (let i = 0; i < el.width; i++) {
          let m = 0
          for (let n = 0; n < width; n += Math.max(1, Math.floor(width / 65)))
            m = Math.max(m, Math.abs(data[Math.floor(start + i * width + n)] ?? 0))
          const at = (i / el.width) * span,
            end = span - at
          const envelope = Math.min(
            1,
            item.fadeIn ? at / item.fadeIn : 1,
            item.fadeOut ? end / item.fadeOut : 1,
          )
          const h = Math.max(0.5, Math.min(19, m * 24 * volume(item.start + at) * envelope))
          c.fillRect(i, 20 - h, 1, h * 2)
        }
        if (item.gainKeys?.length) {
          c.fillStyle = '#fff6cc'
          for (const key of item.gainKeys) {
            const x = (el.width * (key.t - item.start)) / span
            c.beginPath()
            c.moveTo(x - 6, 0)
            c.lineTo(x + 6, 0)
            c.lineTo(x, 10)
            c.fill()
          }
        }
      })
      .catch(problem)
    return () => {
      gone = true
    }
  }, [item, p])
  return <canvas width={640} height={40} ref={ref} />
}

const defaultMouth = (p: Project) => p.layers.find((l) => /嘴|口型|mouth/i.test(l.name))?.id ?? p.layers[0].id
function Mouth({ source, layer, pick }: { source?: SoundClip; layer: string; pick: (l: string) => void }) {
  const { p, time, seek } = useDesk()
  const l = p.layers.find((l) => l.id === layer) ?? p.layers[0],
    stored = mouthSet(p, l.id)
  const list = useMemo(() => {
    if (!l.image) {
      const times = new Set([
        ...l.cells.map((c) => c.t),
        ...(stored?.forms.filter((v) => typeof v === 'number') ?? []),
      ])
      return [...times]
        .sort((a, b) => a - b)
        .map(
          (t) =>
            [String(t), '第 ' + fmt(t) + ' 帧' + (!l.cells.some((c) => c.t === t) ? ' · 已留存' : '')] as const,
        )
    }
    const tiles = p.tileNames?.[l.image.asset] ?? []
    const faces =
      p.expressions?.filter(
        (e) => e.tiles[l.id] !== undefined || Object.values(e.byHead ?? {}).some((m) => m[l.id] !== undefined),
      ) ?? []
    return [
      ...Array.from(
        { length: l.image.rows * l.image.cols },
        (_, i) => [String(i), tiles[i] || '图块 ' + (i + 1)] as const,
      ),
      ...faces.map((e) => ['face:' + e.name, '表情 · ' + e.name] as const),
    ]
  }, [l, p.tileNames, p.expressions, stored])
  const defaults: string[] = []
  for (const re of [/闭|忍|合|close/i, /微|小|small/i, /大|开口|张口|wide|_笑$/i, /圆|嘟|颤|round/i]) {
    const available = list.filter((v) => !defaults.includes(v[0]))
    defaults.push((available.find((v) => re.test(v[1])) ?? available[0] ?? list[0])[0])
  }
  const [mapping, setMap] = useState<string[]>()
  const [step, setStep] = useState(2),
    [sensitivity, setSense] = useState(100)
  const forms = mapping ?? stored?.forms.map(String) ?? defaults
  const run = async (shape?: number) => {
    const result = await lips({
      op: 'lip',
      layer: l.id,
      forms: forms.map((v) => (Number.isFinite(+v) ? +v : v)),
      source: source?.id,
      step,
      sensitivity: sensitivity / 100,
      ...(shape === undefined ? {} : { shape, at: time }),
    })
    if (shape === undefined) {
      seek(source?.start ?? 0)
      notify('已排好 ' + result.changes.length + ' 个口型键，点口型名可手改当前帧')
    }
  }
  return (
    <Section title="对白口型">
      <LayerChoice
        p={p}
        selected={l.id}
        onChange={(v) => {
          setMap(undefined)
          pick(v)
        }}
        label="口型图层"
      />
      {['闭口', '小开', '大开', '圆唇'].map((form, i) => (
        <div className="row" key={form}>
          <Btn className="secondary" title={'当前帧改为' + form} onClick={() => run(i).catch(problem)}>
            {form}
          </Btn>
          <Select
            label={form + '画格'}
            value={forms[i]}
            options={list}
            onChange={(v) => {
              const next = forms.slice()
              next[i] = v
              setMap(next)
            }}
          />
        </div>
      ))}
      <div className="pair">
        <Num prefix="步长" label="口型步长" integer value={step} min={1} onChange={setStep} suffix="帧" />
        <Num prefix="灵敏" label="开口灵敏度" min={1} value={sensitivity} onChange={setSense} suffix="%" />
      </div>
      <Btn className="primary" disabled={!p.audio && !source} onClick={() => run().catch(problem)}>
        按对白排口型
      </Btn>
      {new Set(forms).size < 4 && <small>有口型共用了同一格。可先补充原画，或选择不同的图块和表情。</small>}
      <small>
        {source?.name ?? p.audio?.name ?? '先选一段对白'} · 按声音强弱和频谱粗排。点左侧口型名可改当前帧。
      </small>
    </Section>
  )
}

function MouthKeys({ layer }: { layer: string }) {
  const { p, time, seek } = useDesk()
  const set = mouthSet(p, layer),
    l = p.layers.find((l) => l.id === layer)
  if (!set || !l) return null
  return (
    <div className="mixLane mouthLane">
      <span>口型</span>
      <div className="mixBed">
        {l.cells.map((cell, i) => {
          let index = cell.tile ?? -1
          if (l.image) {
            try {
              index = set.forms.findIndex((v) => mouthTile(p, l, v, cell.t) === cell.tile)
            } catch {
              index = -1
            }
          }
          const text = ['闭', '小', '大', '圆'][index] ?? '·'
          const next = l.cells[i + 1]?.t ?? p.frames
          return (
            <button
              key={cell.t}
              aria-label={'口型 ' + text + ' · 第 ' + cell.t + ' 帧'}
              onClick={() => seek(cell.t)}
              aria-pressed={time >= cell.t && time < next}
              style={{ left: (100 * cell.t) / p.frames + '%', width: (100 * (next - cell.t)) / p.frames + '%' }}
            >
              {text}
            </button>
          )
        })}
        <i className="pHead" style={{ left: (100 * time) / p.frames + '%' }} />
      </div>
    </div>
  )
}
function distribute(rows: SoundClip[], fps: number) {
  const occupied: number[] = []
  const stack = rows
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((item) => {
      let level = occupied.findIndex((end) => end <= item.start)
      if (level < 0) level = occupied.length
      occupied[level] = item.start + item.duration * fps
      return { item, level }
    })
  return { stack, depth: Math.max(occupied.length, 1) }
}
export function SoundPage() {
  const { p, view, scope, time, seek, show } = useDesk()
  const [lane, setLane] = useState<Lane>('dialogue'),
    [id, set] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [mouth, setMouth] = useState(() => defaultMouth(p))
  const rows = audioGroup(p, scope.film)
  const item = rows.find((a) => a.id === id) ?? rows.find((a) => a.lane === lane)
  const [busy, setBusy] = useState(false)
  const upload = async (file: File) => {
    const doc = get().documentId
    try {
      setBusy(true)
      const src = await wavFile(file)
      if (doc !== get().documentId) throw Error('工程已变化')
      const r = await importSound(src, file.name, {
        lane,
        start: time,
        film: !!scope.film,
        extend: !scope.film,
      })
      if (r.id) set(r.id)
    } finally {
      setBusy(false)
    }
  }
  const patch = (fields: Partial<SoundEdit>, it = item) => {
    if (!it) return
    const r = dispatch({ op: 'sound', id: it.id, ...fields })
    if (r?.results[0]) set(String(r.results[0]))
  }
  const drag = useRef<{ x: number; start: number } | undefined>(undefined)
  const [candidate, at] = useState<number>()
  const pick = (v: SoundClip) => {
    set(v.id)
    setLane(v.lane)
  }
  return (
    <Layout
      compact
      header={
        <>
          <Btn active={!scope.film} onClick={() => show({})}>
            当前动作
          </Btn>
          <Btn
            active={!!scope.film}
            disabled={!p.production?.shots.length}
            onClick={() => show({ film: true })}
          >
            全片混音
          </Btn>
          <span className="grow" />
          <small>48 kHz · 立体声 · 自动防削波</small>
        </>
      }
      tools={
        <>
          <Section title="添加声音" actions={<AudioLines />}>
            <div className="three">
              {trackList.map(([id, t]) => (
                <Btn
                  key={id}
                  active={id === lane}
                  onClick={() => {
                    setLane(id)
                    set('')
                  }}
                >
                  {t}
                </Btn>
              ))}
            </div>
            <input
              type="file"
              accept={soundAccept}
              aria-label="选择分轨音频"
              hidden
              ref={input}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) upload(f).catch(problem)
                e.target.value = ''
              }}
            />
            <Btn className="secondary" disabled={busy} onClick={() => input.current?.click()}>
              <Plus />
              {busy ? '正在解码…' : '从当前帧导入音频'}
            </Btn>
            {rows.length > 0 && (
              <Select
                label="声音片段"
                value={item?.id ?? ''}
                options={[
                  ['', '选择片段'],
                  ...rows.map((a) => [a.id, lanes[a.lane] + ' · ' + a.name] as [string, string]),
                ]}
                onChange={(v) => {
                  const row = rows.find((a) => a.id === v)
                  if (row) pick(row)
                }}
              />
            )}
          </Section>
          {item && (
            <Section
              title="片段参数"
              actions={
                <div className="row">
                  <Btn icon title="静音此段" active={item.muted} onClick={() => patch({ muted: !item.muted })}>
                    {item.muted ? <VolumeX /> : <Volume2 />}
                  </Btn>
                  <Btn icon title="复制音频到当前帧" onClick={() => patch({ start: time, duplicate: true })}>
                    <Copy />
                  </Btn>
                  <Btn icon title="删除音频片段" className="trash" onClick={() => patch({ remove: true })}>
                    <Trash2 />
                  </Btn>
                </div>
              }
            >
              <Field title="轨道">
                <Select
                  label="所在声轨"
                  options={trackList}
                  value={item.lane}
                  onChange={(v) => {
                    patch({ lane: v })
                    setLane(v)
                  }}
                />
              </Field>
              <div className="pair">
                <Num
                  label="混音起帧"
                  prefix="起帧"
                  min={0}
                  value={item.start}
                  onChange={(start) => patch({ start })}
                />
                <Num
                  label="片段音量"
                  prefix="音量"
                  suffix="%"
                  min={0}
                  max={1600}
                  value={gainAt(item, time) * 100}
                  onChange={(v) => {
                    const key = item.gainKeys?.find((k) => Math.abs(k.t - time) < 1e-6)
                    patch({
                      gain: v / 100,
                      ...(item.gainKeys?.length ? { frame: key?.when ?? time, ease: key?.ease } : {}),
                    })
                  }}
                />
              </div>
              <div className="pair">
                <Num
                  label="源音频入点"
                  prefix="截入"
                  suffix="s"
                  min={0}
                  step={0.01}
                  max={item.total - 0.0001}
                  value={item.offset}
                  onChange={(offset) => patch({ offset })}
                />
                <Num
                  label="声音片段长度"
                  prefix="长度"
                  suffix="s"
                  min={0.0001}
                  max={item.total - item.offset}
                  step={0.1}
                  value={item.duration}
                  onChange={(duration) => patch({ duration })}
                />
              </div>
              <div className="pair">
                <Num
                  label="淡入帧数"
                  prefix="淡入"
                  suffix="帧"
                  min={0}
                  value={item.fadeIn}
                  onChange={(fadeIn) => patch({ fadeIn })}
                />
                <Num
                  label="淡出帧数"
                  prefix="淡出"
                  suffix="帧"
                  min={0}
                  value={item.fadeOut}
                  onChange={(fadeOut) => patch({ fadeOut })}
                />
              </div>
              {item.start + item.duration * view.fps > view.frames + 0.01 &&
                (scope.film ? (
                  <small>超出全片的部分不导出。</small>
                ) : (
                  <Btn onClick={() => patch({ extend: true })}>延长动作至音频结尾</Btn>
                ))}
            </Section>
          )}
          {item && <VolumeKeys key={item.id} item={item} />}
          {!scope.film && item?.lane === 'dialogue' && (
            <VoiceTrack key={item.id} p={p} source={item} time={time} />
          )}
          {!scope.film && (
            <Mouth
              key={mouth}
              layer={mouth}
              pick={setMouth}
              source={item?.lane === 'dialogue' ? item : rows.find((a) => a.lane === 'dialogue')}
            />
          )}
        </>
      }
    >
      <div className="mixLanes">
        {trackList.map(([id, label]) => {
          const { stack, depth } = distribute(
            rows.filter((a) => a.lane === id),
            view.fps,
          )
          return (
            <div key={id} className={'mixLane ' + id} style={{ minHeight: depth * 33, flex: depth }}>
              <button
                onClick={() => {
                  setLane(id)
                  set('')
                }}
                className={lane === id ? 'chosen' : ''}
              >
                {label}
              </button>
              <div
                className="mixBed"
                onClick={(e) => {
                  if (e.target === e.currentTarget)
                    seek(Math.floor((e.nativeEvent.offsetX / e.currentTarget.clientWidth) * view.frames))
                }}
              >
                {stack.map(({ item: a, level }) => (
                  <button
                    key={a.id}
                    className={'mixBlock' + (a.muted ? ' muted' : '') + (a === item ? ' picked' : '')}
                    title={a.name}
                    aria-label={a.name + ' 第 ' + fmt(a.start) + ' 帧'}
                    style={{
                      top: 'calc(' + (100 * level) / depth + '% + 1px)',
                      height: 'calc(' + 100 / depth + '% - 2px)',
                      left:
                        ((candidate !== undefined && a === item ? candidate : a.start) / view.frames) * 100 +
                        '%',
                      width: ((a.duration * view.fps) / view.frames) * 100 + '%',
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault()
                        patch({ start: Math.max(0, a.start + (e.key === 'ArrowLeft' ? -1 : 1)) }, a)
                      }
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return
                      pick(a)
                      drag.current = { x: e.clientX, start: a.start }
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }}
                    onPointerMove={(e) => {
                      if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
                        at(
                          clamp(
                            Math.round(
                              drag.current.start +
                                ((e.clientX - drag.current.x) * view.frames) /
                                  e.currentTarget.parentElement!.clientWidth,
                            ),
                            0,
                            view.frames - 1,
                          ),
                        )
                    }}
                    onPointerUp={() => {
                      if (candidate !== undefined && candidate !== a.start) patch({ start: candidate }, a)
                    }}
                    onLostPointerCapture={() => {
                      drag.current = undefined
                      at(undefined)
                    }}
                  >
                    <Peaks p={p} item={a} />
                    <span>
                      {a.name} · {fmt(gainAt(a, time) * 100, 0)}%
                    </span>
                  </button>
                ))}
                <i className="pHead" style={{ left: (time / view.frames) * 100 + '%' }} />
              </div>
            </div>
          )
        })}
        {!scope.film && <MouthKeys layer={mouth} />}
      </div>
    </Layout>
  )
}
