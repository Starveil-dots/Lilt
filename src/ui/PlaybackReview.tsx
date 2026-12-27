import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import {
  FileUp,
  RotateCcw,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Scan,
  Headphones,
  Maximize2,
  Repeat2,
} from 'lucide-react'
import { get, modal, update, tool, useStudio } from '../studio'
import { readProjectFile } from '../core/project-file'
import { actions, current, clipProject } from '../core/clips'
import { type Project, type Point, clamp, fmt } from '../core/model'
import { comparisonProject } from '../core/review'
import { explain } from '../core/plan'
import { dropImages } from '../core/images'
import { dropSounds, soundtrack } from '../core/audio'
import { soundView } from '../core/production/audio'
import { productionView, readyFrame, shotFrame, timeline } from '../core/production/cuts'
import { hitStack } from '../core/production/review-lens'
import type { InkFilter } from '../core/ink/trace'
import { switchClip } from '../controls'
import { Btn, Dialog, Select, Slider, Num } from './parts'
import { ReviewInspector, type Selection } from './ReviewInspector'
import { ReviewPane, type Crop } from './ReviewPane'
import './review.css'

export function CompareDialog() {
  const root = useStudio((s) => s.p)
  const [initial] = useState(() => {
    const s = get(),
      note = s.p.notes?.find((n) => n.id === s.reviewNote)
    const scene = note ? clipProject(s.p, note.clip) : s.p
    const base = s.past.at(-1)?.p
    const prev =
      base && actions(base).some((c) => c.action.id === current(scene).action.id)
        ? clipProject(base, current(scene).action.id)
        : base
    return {
      note,
      prev,
      at: note?.time ?? (s.desk ? s.renderScope?.time : undefined) ?? s.time,
      action: current(scene).action.id,
    }
  })
  const { prev, note } = initial
  const scene = useMemo(() => clipProject(root, initial.action), [root, initial.action])
  const [other, setOther] = useState<Project | undefined>(prev)
  const [name, title] = useState('上次编辑前')
  const file = useRef<HTMLInputElement>(null)
  const loaded = useRef<Project | undefined>(undefined)
  const [error, fail] = useState('')
  const [film, onFilm] = useState(!note && !!get().renderScope?.film)
  const [language, sub] = useState<'none' | 'zh' | 'en'>(scene.production?.flat?.language ?? 'none')
  const whole = !!scene.production?.shots.length && film
  const b = useMemo(() => productionView(scene, { film: whole, language }), [scene, whole, language])
  const a = useMemo(
    () => other && productionView(other, { film: whole && !!other.production?.shots.length, language }),
    [other, whole, language],
  )
  const max = Math.max(0, Math.min(b.frames, a ? Math.ceil((a.frames * b.fps) / a.fps) : b.frames) - 1)
  const [from, start] = useState(Math.floor(note?.from ?? scene.range?.[0] ?? 0))
  const [to, end] = useState(Math.min(max, Math.ceil(note?.to ?? (scene.range ? scene.range[1] - 1 : max))))
  const [pad, extend] = useState(0)
  const left = clamp(from, 0, max),
    right = clamp(to, left, max)
  const lo = Math.max(0, left - pad),
    hi = Math.min(max, right + pad)
  const [at, seek] = useState(initial.at)
  const frame = clamp(at, lo, hi)
  const [layer, solo] = useState('')
  const [layers, list] = useState(() => scene.layers.map((l) => [l.id, l.name] as const))
  const [zoom, crop] = useState<Crop | undefined>(
    note ? [note.rect.x, note.rect.y, note.rect.w, note.rect.h] : undefined,
  )
  const region = useMemo<Crop>(() => zoom ?? [0, 0, b.width, b.height], [zoom, b])
  const [playing, play] = useState(false)
  const [restart, setRestart] = useState(0)
  const bump = () => setRestart((n) => n + 1)
  const [rate, speed] = useState(1)
  const [mix, hear] = useState<'mute' | 'dialogue' | 'mix'>('mute')
  const [blind, hide] = useState(false)
  const [line, setLine] = useState<Point[]>([])
  const [marking, mark] = useState(false)
  const [trails, toggle] = useState(false)
  const [names, keys] = useState('')
  const [held, hold] = useState<InkFilter>()
  const [selection, pick] = useState<Selection>()
  const active = useRef(frame),
    epoch = useRef(0)
  active.current = frame
  const clear = () => {
    epoch.current++
    hold(undefined)
    pick(undefined)
  }
  const move = (n: number) => {
    play(false)
    clear()
    seek(clamp(n, lo, hi))
  }
  const changeCrop = (c?: Crop) => {
    play(false)
    clear()
    crop(c)
  }
  const stop = useCallback(() => play(false), [])
  const busy = useStudio((s) => s.busy)
  const release = () => {
    const prev = loaded.current
    if (prev) {
      dropImages(Object.keys(prev.assets))
      dropSounds(Object.keys(prev.sounds ?? {}))
      loaded.current = undefined
    }
  }
  useEffect(
    () => () => {
      epoch.current++
      release()
    },
    [],
  )
  const upload = async (file: File) => {
    play(false)
    try {
      const order = ++epoch.current
      const q = await comparisonProject(await readProjectFile(file))
      if (order !== epoch.current) {
        dropImages(Object.keys(q.assets))
        dropSounds(Object.keys(q.sounds ?? {}))
        return
      }
      release()
      loaded.current = q
      const action = current(scene).action.id
      setOther(actions(q).some((c) => c.action.id === action) ? clipProject(q, action) : q)
      title(file.name)
      fail('')
      clear()
    } catch (e) {
      fail(explain(e))
    }
  }
  const shot = whole ? timeline(scene).find((r) => frame >= r.start && frame < r.end) : undefined
  useEffect(() => {
    let stopped = false
    void readyFrame(b, frame)
      .then(() => {
        if (stopped) return
        const rows = shotFrame(b, frame).p.layers
        list(rows.map((l) => [l.id, l.name] as const))
      })
      .catch((e) => {
        if (!stopped) fail(explain(e))
      })
    return () => {
      stopped = true
    }
  }, [b, shot?.shot.id])
  useEffect(() => {
    if (!playing) return
    let disposed = false,
      raf = 0
    let track: ReturnType<typeof soundtrack>
    const begin = active.current >= hi ? lo : active.current
    const run = async () => {
      const error = (e: unknown) => {
        if (!disposed) {
          fail(explain(e))
          play(false)
        }
      }
      if (mix !== 'mute') {
        const sound = await soundView(b, mix === 'dialogue')
        if (disposed) return
        track = soundtrack({ ...sound, range: [lo, hi + 1] }, begin, error, rate)
        if (!track) throw Error('此范围没有可听的音轨')
      }
      const origin = performance.now()
      const tick = (now: number) => {
        if (disposed) return
        const time = track ? track.current() : ((now - origin) * rate) / 1000
        seek(lo + Math.floor((begin - lo + time * b.fps) % (hi - lo + 1)))
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
    void run().catch((e) => {
      if (!disposed) {
        fail(explain(e))
        play(false)
      }
    })
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      track?.stop()
    }
  }, [playing, lo, hi, b, mix, rate, restart])
  const inspect = async (which: 'A' | 'B', point: Point) => {
    play(false)
    fail('')
    if (marking) {
      if (line.length) {
        setLine([line[0], point])
        mark(false)
      } else setLine([point])
      return
    }
    const source = which === 'B' ? b : a
    if (!source) return
    const time = (frame * source.fps) / b.fps
    const token = ++epoch.current
    try {
      const result = await hitStack(
        source,
        time,
        {
          x: (point.x * source.width) / b.width,
          y: (point.y * source.height) / b.height,
          layer: layer || undefined,
        },
        which === 'B' ? get().records : [],
        () => epoch.current !== token,
      )
      if (epoch.current === token) pick({ hits: result.hits, side: which, frame: time, point })
    } catch (e) {
      if (token === epoch.current) fail(explain(e))
    }
  }
  const view = { at: frame, layer: layer || undefined, left, right, crop: region, trails, line, names, blind }
  const setRange = (from: number, to: number) => {
    play(false)
    clear()
    start(Math.floor(from))
    end(Math.ceil(to))
    seek(from)
  }
  const tableRange = (from: number, to: number) => setRange(clamp(from, 0, max), clamp(to, 0, max))
  const show = () => {
    clear()
    fail('')
    play(!playing)
  }
  const annotate = async () => {
    play(false)
    try {
      await readyFrame(b, frame)
      const src = shotFrame(b, frame)
      if (src.shot?.external) throw Error('外部镜头请在源工程批注，当前全片帧号 F' + fmt(frame))
      if (get().modal !== 'compare' || busy || get().busy) return
      modal()
      switchClip(current(src.p).action.id, src.t)
      tool('note')
      if (zoom && !whole) {
        const [x, y, w, h] = zoom
        update({ modal: 'newNote', noteRect: { x, y, w, h } })
      }
    } catch (e) {
      fail(explain(e))
    }
  }
  return (
    <Dialog title="两版对比 · 同步审片" cls="playbackReview">
      <div className="reviewToolbar">
        <input
          ref={file}
          type="file"
          accept=".lilt"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void upload(f)
            e.target.value = ''
          }}
        />
        <Btn className="secondary" onClick={() => file.current?.click()}>
          <FileUp />
          选择旧版 .lilt
        </Btn>
        {prev && (
          <Btn
            title="上次编辑前"
            onClick={() => {
              stop()
              clear()
              setOther(prev)
              title('上次编辑前')
            }}
          >
            <RotateCcw />
            上次编辑前
          </Btn>
        )}
        {a && (
          <Btn
            onClick={() => {
              stop()
              clear()
              setOther(undefined)
            }}
          >
            只看当前
          </Btn>
        )}
        {other && actions(other).length > 1 && !whole && (
          <Select
            label="对比动作"
            value={current(other).action.id}
            options={actions(other).map((c) => [c.action.id, c.action.name] as const)}
            onChange={(id) => {
              clear()
              stop()
              setOther(clipProject(other, id))
            }}
          />
        )}
        <span className="grow" />
        {!!scene.production?.shots.length && (
          <Select
            label="联看范围"
            value={whole ? 'film' : 'clip'}
            options={[
              ['clip', '当前动作'],
              ['film', '整片'],
            ]}
            onChange={(v) => {
              const film = v === 'film'
              onFilm(film)
              setRange(0, productionView(scene, { film }).frames - 1)
              solo('')
            }}
          />
        )}
        <Select
          label="联看图层"
          value={layer}
          options={[['', '成片合成'], ...layers]}
          onChange={(v) => {
            clear()
            solo(v)
          }}
        />
        <Select
          label="联看字幕"
          value={language}
          onChange={sub}
          disabled={blind}
          options={[
            ['none', '无字幕'],
            ['zh', '中文字幕'],
            ['en', '英文字幕'],
          ]}
        />
        <Btn icon title="重置取景" disabled={!zoom} onClick={() => changeCrop()}>
          <Maximize2 />
        </Btn>
      </div>
      <div className="reviewBody">
        <div className="reviewLeft">
          <div className={'reviewPair' + (a ? ' pairView' : '')}>
            {a && (
              <ReviewPane
                scene={a}
                reference={b}
                view={view}
                side="A"
                onRange={tableRange}
                label={name}
                onPoint={(p) => void inspect('A', p)}
                onPause={stop}
                onCrop={changeCrop}
                ink={selection?.side === 'A' ? held : undefined}
              />
            )}
            <ReviewPane
              scene={b}
              reference={b}
              view={view}
              side="B"
              onRange={tableRange}
              label={scene.name + ' · 当前'}
              onPoint={(p) => void inspect('B', p)}
              onPause={stop}
              onCrop={changeCrop}
              ink={selection?.side === 'B' ? held : undefined}
            />
          </div>
          <div className="reviewTimeline">
            <div className="row">
              <b>
                {whole ? '全片' : '动作'} F{fmt(frame)}
              </b>
              {shot && !blind && (
                <span>
                  {shot.shot.name} · 镜内 F{fmt(frame - shot.start)}
                </span>
              )}
              <span className="grow" />
              <small>
                {zoom ? '同裁 ' + region.map((x) => Math.round(x)).join(', ') : '原始取景'} · {b.fps} fps
              </small>
            </div>
            <div className="row">
              <Btn icon title="联看上一帧" onClick={() => move(frame - 1)}>
                <SkipBack />
              </Btn>
              <Btn icon className="primary" title={playing ? '暂停联看' : '循环联看'} onClick={show}>
                {playing ? <Pause /> : <Play />}
              </Btn>
              <Btn icon title="联看下一帧" onClick={() => move(frame + 1)}>
                <SkipForward />
              </Btn>
              <Slider label="对照帧滑块" value={frame} min={lo} max={hi || 1} step={1} onChange={move} />
              <Num label="对照帧编号" value={frame} min={lo} max={hi} onChange={move} />
              <Select
                label="联看速度"
                value={String(rate)}
                options={[0.25, 0.5, 1, 1.5, 2].map((v) => [String(v), v + '×'] as const)}
                onChange={(v) => speed(+v)}
              />
            </div>
            <div className="row wrap">
              <Num
                label="联看起帧"
                prefix="起"
                value={left}
                integer
                min={0}
                max={right}
                onChange={(v) => setRange(v, right)}
              />
              <Num
                label="联看末帧"
                prefix="末"
                value={right}
                integer
                min={left}
                max={max}
                onChange={(v) => setRange(left, v)}
              />
              <Num
                label="前后各留帧数"
                prefix="前后各"
                value={pad}
                min={0}
                max={max}
                integer
                onChange={(v) => {
                  extend(v)
                  stop()
                }}
              />
              <Btn
                title="从留白起点重播"
                onClick={() => {
                  clear()
                  active.current = lo
                  seek(lo)
                  play(true)
                  fail('')
                  bump()
                }}
              >
                <Repeat2 />
                重播
              </Btn>
              <Btn
                onClick={() => {
                  setRange(0, max)
                  extend(0)
                }}
              >
                全段
              </Btn>
            </div>
            <div className="row wrap">
              <Btn
                className="secondary"
                active={blind}
                onClick={() => {
                  hide(!blind)
                  if (!blind && mix === 'mute') hear('mix')
                  clear()
                }}
              >
                <Headphones />
                {blind ? '开画' : '遮画盲听'}
              </Btn>
              <Select
                label="审听声轨"
                value={mix}
                options={[
                  ['mute', '静音'],
                  ['dialogue', '独听对白'],
                  ['mix', '全混'],
                ]}
                onChange={(v) => {
                  hear(v)
                  fail('')
                }}
              />
              <small>
                听 B · F{lo} – {hi}（含末帧）
              </small>
            </div>
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>
        <ReviewInspector
          scene={b}
          selection={selection}
          from={left}
          to={right}
          hold={hold}
          line={line}
          setLine={setLine}
          mark={mark}
          marking={marking}
          toggle={toggle}
          trails={trails}
          names={names}
          setNames={keys}
          onPause={stop}
          locate={(t, rect) => {
            move(t)
            changeCrop(rect)
          }}
        />
      </div>
      <div className="dialogFoot">
        <span className="muted grow">
          {blind ? '以声音判断节奏，开画可核对同一时刻。' : '点击追笔 · 拖框同裁 · 按住预览不改稿'}
        </span>
        <Btn onClick={() => modal()}>关闭</Btn>
        <Btn className="primary" disabled={busy || blind} onClick={annotate}>
          <Scan />
          给当前帧加批注
        </Btn>
      </div>
    </Dialog>
  )
}
