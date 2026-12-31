import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
  type ReactNode,
  type PointerEvent,
} from 'react'
import {
  ArrowLeft,
  Camera,
  Clapperboard,
  Download,
  Grid2X2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { actions } from '../../core/clips'
import { type Point, type Project, clamp, fmt } from '../../core/model'
import { displayFrame as render } from '../../core/render'
import { evaluate } from '../../core/production/evaluate'
import { programErrors } from '../../core/ink/stage'
import { soundtrack } from '../../core/audio'
import { soundView, soundAvailable } from '../../core/production/audio'
import { productionView, atSegment, type Scope } from '../../core/production/cuts'
import { loaded, loadExternal, display } from '../../core/production/external'
import { clipID } from '../../core/production/data'
import { get, useStudio, update, problem, scrub } from '../../studio'
import { switchClip } from '../../controls'
import { openDesk, outputScope } from '../../production'
import { Btn, Select, Num, Slider, Separator } from '../parts'
import { Timing } from './Timing'
import { CameraPage } from './Camera'
import { Panels } from './Panels'
import { Columns2 } from 'lucide-react'
import { SoundPage } from './Sound'
import { AudioLines } from 'lucide-react'
import { LibraryPage } from './Library'
import { LibraryBig } from 'lucide-react'
import { Bone, Eclipse } from 'lucide-react'
import { RigPage } from './Rig'
import { Effects } from './Effects'
import { MixPage } from './Mix'
import { Blend, Search, ZoomIn, ZoomOut, Maximize2, Maximize, Minimize } from 'lucide-react'
import { Find } from './Find'
import { flushSync } from 'react-dom'
import { PreviewButton, previewFrame, readyPreview, afterPresentation, nextPresented } from '../PreviewButton'
import { FrameMeter } from '../FrameMeter'
import { primeSequence } from '../sequence'
import { canPresent, pauseStream, presentOpening, stopStream } from '../sequence-stream'
import {
  Eye,
  EyeOff,
  FileCode2,
  Shapes,
  Spline,
  Type,
  Subtitles,
  ScanEye,
  Palette,
  AudioWaveform,
} from 'lucide-react'
import { Programs } from './ink/Programs'
import { Drawings } from './ink/Drawings'
import { Cords } from './ink/Cords'
import { Lyrics, Subs } from './ink/Lyrics'
import { Score } from './ink/Score'
import { Grade, Audit } from './ink/Finish'
import './ink/ink.css'
const inkPages = [
  ['art', '画稿与接点', Shapes, Drawings],
  ['cords', '线与飘带', Spline, Cords],
  ['programs', '程序图层', FileCode2, Programs],
  ['lyrics', '歌词大字', Type, Lyrics],
  ['score', '逐拍表', AudioWaveform, Score],
  ['subs', '字幕', Subtitles, Subs],
  ['grade', '外观', Palette, Grade],
  ['audit', '平涂检查', ScanEye, Audit],
] as const
const pages = [
  ['timing', '摄影表', Grid2X2, Timing],
  ['camera', '镜头', Camera, CameraPage],
  ['panels', '分窗', Columns2, Panels],
  ['sound', '混音与口型', AudioLines, SoundPage],
  ['assets', '资产与角度', LibraryBig, LibraryPage],
  ['rig', '骨骼与网格', Bone, RigPage],
  ['effects', '合成与特效', Eclipse, Effects],
  ['mixer', '动作与姿势', Blend, MixPage],
  ['history', '检索与历史', Search, Find],
] as const
export type Page = (typeof pages)[number][0] | (typeof inkPages)[number][0]
type Desk = {
  p: Project
  view: Project
  scope: Scope
  time: number
  playing: boolean
  seek: (v: number) => void
  pause: () => void
  show: (scope: Scope, time?: number) => void
  active: string
  pick: (id: string) => void
  page: Page
  theater: boolean
  expand: () => void
}
const Context = createContext<Desk | null>(null)
export const useDesk = () => useContext(Context)!
export type Gesture = (a: Point, b: Point, phase: 'start' | 'move' | 'end' | 'cancel', shift: boolean) => void
export type Guide = (c: CanvasRenderingContext2D, m: number) => void
function Screen({
  guide,
  gesture,
  showing,
  hint,
}: {
  guide?: Guide
  gesture?: Gesture
  showing?: Project
  hint?: string
}) {
  const { view, time, pause, playing } = useDesk()
  const host = useRef<HTMLDivElement>(null),
    paper = useRef<HTMLCanvasElement>(null)
  const origin = useRef<Point | undefined>(undefined)
  const [dim, measure] = useState({ w: 1, h: 1 })
  const [guides, visible] = useState(true)
  // Normalized viewport coordinates keep subpixel targets stable when the
  // inspector is resized. The source artwork is re-rendered, never CSS-scaled.
  const [viewport, position] = useState({ x: 0, y: 0, z: 1 })
  const pan = useRef<{ x: number; y: number; u: number; v: number } | undefined>(undefined)
  const zoom = (factor: number, u = 0.5, v = 0.5) => {
    if (origin.current || pan.current) return
    position((old) => {
      const z = clamp(old.z * factor, 1, 4096)
      const offset = 1 / old.z - 1 / z
      return { z, x: clamp(old.x + u * offset, 0, 1 - 1 / z), y: clamp(old.y + v * offset, 0, 1 - 1 / z) }
    })
  }
  useEffect(() => {
    const el = paper.current!
    const wheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      zoom(
        Math.exp(-clamp(e.deltaY, -260, 260) * 0.0028),
        (e.clientX - rect.left) / rect.width,
        (e.clientY - rect.top) / rect.height,
      )
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  useLayoutEffect(() => {
    const el = host.current!
    const resize = () => measure({ w: Math.max(1, el.clientWidth - 24), h: Math.max(1, el.clientHeight - 24) })
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    resize()
    return () => observer.disconnect()
  }, [])
  const scene = showing ?? view
  const queued = playing && viewport.z === 1 && !!readyPreview(scene)
  const liveFrame = useMemo(() => (queued ? undefined : evaluate(scene, time)), [queued, scene, time])
  const issue = liveFrame && programErrors(liveFrame.p)[0]
  const k = Math.min(dim.w / scene.width, dim.h / scene.height)
  const w = Math.max(1, Math.round(k * scene.width)),
    h = Math.max(1, Math.round(k * scene.height))
  useLayoutEffect(() => {
    const el = paper.current!,
      ratio = window.devicePixelRatio
    const rack = playing && viewport.z === 1 ? readyPreview(scene) : undefined
    const native =
      playing &&
      viewport.z === 1 &&
      scene.width * scene.height >= 1920 * 1080 &&
      w * ratio >= scene.width &&
      h * ratio >= scene.height
    const width = rack?.w ?? (native ? scene.width : Math.round(w * ratio)),
      height = rack?.h ?? (native ? scene.height : Math.round(h * ratio))
    if (el.width !== width) el.width = width
    if (el.height !== height) el.height = height
    const c = el.getContext('2d')!
    const { x, y, z } = viewport
    const mat: [number, number, number, number, number, number] = [
      (width * z) / scene.width,
      0,
      0,
      (height * z) / scene.height,
      -x * width * z,
      -y * height * z,
    ]
    if (playing && viewport.z === 1 && previewFrame(c, scene, time, mat)) return
    const playback = playing && viewport.z === 1
    const overlay =
      guide && guides
        ? () => {
            c.save()
            c.setTransform(...mat)
            guide(c, 1 / k / z)
            c.restore()
          }
        : undefined
    if (!playback || showing || !presentOpening(c, scene, time, mat))
      render(c, liveFrame?.p ?? scene, liveFrame?.t ?? time, { view: mat, playback }, overlay)
    else overlay?.()
  }, [scene, time, w, h, k, guide, viewport, playing, guides, liveFrame])
  const event = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: (viewport.x + (e.clientX - r.left) / r.width / viewport.z) * scene.width,
      y: (viewport.y + (e.clientY - r.top) / r.height / viewport.z) * scene.height,
    }
  }
  return (
    <div className="pScreen" ref={host}>
      <canvas
        ref={paper}
        className={'checker' + (gesture ? ' interactive' : '')}
        style={{ width: w, height: h }}
        aria-label="制作合成画面"
        onPointerDown={(e) => {
          if (e.button === 1 || (e.button === 0 && viewport.z > 1 && (!gesture || e.altKey))) {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            pan.current = { x: e.clientX, y: e.clientY, u: viewport.x, v: viewport.y }
            return
          }
          if (!gesture || e.button !== 0) return
          pause()
          e.currentTarget.setPointerCapture(e.pointerId)
          origin.current = event(e)
          gesture(origin.current, origin.current, 'start', e.shiftKey)
        }}
        onPointerMove={(e) => {
          const start = pan.current,
            z = viewport.z
          if (start) {
            position({
              z,
              x: clamp(start.u - (e.clientX - start.x) / w / z, 0, 1 - 1 / z),
              y: clamp(start.v - (e.clientY - start.y) / h / z, 0, 1 - 1 / z),
            })
          } else if (origin.current && e.currentTarget.hasPointerCapture(e.pointerId))
            gesture?.(origin.current, event(e), 'move', e.shiftKey)
        }}
        onPointerUp={(e) => {
          pan.current = undefined
          const a = origin.current
          origin.current = undefined
          if (a) gesture?.(a, event(e), 'end', e.shiftKey)
        }}
        onLostPointerCapture={(e) => {
          pan.current = undefined
          if (origin.current) gesture?.(origin.current, event(e), 'cancel', false)
          origin.current = undefined
        }}
      />
      <div
        className={'pMagnify' + (viewport.z > 1 ? ' visible' : '')}
        title="滚轮缩放 · 中键或 Alt 拖动平移，仅调整预览"
      >
        {guide && (
          <Btn
            icon
            active={guides}
            title={guides ? '隐藏画面标记' : '显示画面标记'}
            onClick={() => visible(!guides)}
          >
            {guides ? <Eye /> : <EyeOff />}
          </Btn>
        )}
        <Btn icon title="缩小制作预览" disabled={viewport.z === 1} onClick={() => zoom(0.5)}>
          <ZoomOut />
        </Btn>
        <small>{fmt(viewport.z, 2)}×</small>
        <Btn icon title="放大制作预览" onClick={() => zoom(2)}>
          <ZoomIn />
        </Btn>
        <Btn icon title="适应制作预览" onClick={() => position({ x: 0, y: 0, z: 1 })}>
          <Maximize2 />
        </Btn>
      </div>
      <FrameMeter scene={scene} playing={playing} time={time} />
      {issue ? (
        <span className="pHint error" role="alert">
          {issue}
        </span>
      ) : (
        hint && <span className="pHint">{hint}</span>
      )}
    </div>
  )
}

export function Section({
  title,
  children,
  actions,
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="pSection">
      <div className="heading">
        <h2>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  )
}
export function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="fieldRow">
      <span>{title}</span>
      {children}
    </div>
  )
}
export function partName(p: Project, l: Project['layers'][number]) {
  if (!p.production?.links?.length) return l.name
  const owner = p.production.links.find((v) => Object.values(v.layers).includes(l.id))
  return owner ? owner.name + ' · ' + l.name : l.name
}
export function LayerChoice({
  p,
  selected,
  onChange,
  label = '目标图层',
  none,
}: {
  p: Project
  selected: string
  onChange: (v: string) => void
  label?: string
  none?: string
}) {
  const list = p.layers.map((l) => [l.id, partName(p, l)] as const)
  return (
    <Select label={label} value={selected} onChange={onChange} options={none ? [['', none], ...list] : list} />
  )
}
export function LayerChecks({
  p,
  ids,
  set,
  label,
}: {
  p: Project
  ids: string[]
  set: (ids: string[]) => void
  label: string
}) {
  return (
    <div className="pLayerChecks" role="group" aria-label={label}>
      {p.layers
        .slice()
        .reverse()
        .map((l) => (
          <label key={l.id} title={partName(p, l)}>
            <input
              type="checkbox"
              checked={ids.includes(l.id)}
              onChange={(e) => set(e.target.checked ? [...ids, l.id] : ids.filter((id) => id !== l.id))}
            />
            <span>{partName(p, l)}</span>
          </label>
        ))}
    </div>
  )
}
export function Transport() {
  const { view, p, time, playing, seek, pause, scope, theater, expand } = useDesk()
  const engine = useContext(Playback)!
  return (
    <div className="pTransport">
      <Btn icon title="上一帧" onClick={() => seek(Math.ceil(time) - 1)}>
        <SkipBack />
      </Btn>
      <Btn
        icon
        className="play"
        title={playing ? '暂停制作预览' : '播放制作预览'}
        onClick={playing ? pause : engine.start}
      >
        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </Btn>
      <Btn icon title="下一帧" onClick={() => seek(Math.floor(time) + 1)}>
        <SkipForward />
      </Btn>
      <Num label="预览帧号" value={time} onChange={seek} min={0} max={view.frames - 1e-6} />
      <span className="pFrames">/ {view.frames}</span>
      <Slider
        min={0}
        max={Math.max(1, view.frames - 1)}
        disabled={view.frames <= 1}
        step={1}
        label="预览进度"
        value={time}
        onChange={seek}
      />
      {soundAvailable(view) && (
        <Btn icon title={engine.mute ? '开启预览声音' : '静音预览'} onClick={() => engine.sound(!engine.mute)}>
          {engine.mute ? <VolumeX /> : <Volume2 />}
        </Btn>
      )}
      <small>{fmt(time / view.fps, 2)} s</small>
      <PreviewButton scene={view} time={time} start={engine.start} playing={playing} />
      <Btn icon active={theater} title={theater ? '退出大图预览' : '大图预览'} onClick={expand}>
        {theater ? <Minimize /> : <Maximize />}
      </Btn>
      <Btn
        className="secondary"
        title="按制作台当前范围导出"
        onClick={() => {
          pause()
          outputScope(scope, time)
        }}
      >
        <Download />
        {scope.film ? '导出全片' : scope.shot ? '导出镜头' : p.action ? '导出动作' : '导出'}
      </Btn>
    </div>
  )
}
export function Layout({
  children,
  tools,
  header,
  guide,
  gesture,
  showing,
  hint,
  compact = false,
}: {
  children: ReactNode
  tools: ReactNode
  header?: ReactNode
  guide?: Guide
  gesture?: Gesture
  showing?: Project
  hint?: string
  compact?: boolean
}) {
  return (
    <>
      <section className={'pBoard' + (compact ? ' compact' : '')}>
        <div className="pMonitor">
          {header && <div className="pViewBar">{header}</div>}
          <Screen {...{ gesture, guide, showing, hint }} />
          <Transport />
        </div>
        <div className="pLower">{children}</div>
      </section>
      <aside className="pTools">{tools}</aside>
    </>
  )
}
const Playback = createContext<{ start: () => void; mute: boolean; sound: (on: boolean) => void } | null>(null)
export function Workspace() {
  const p = useStudio((s) => s.p),
    selected = useStudio((s) => s.selected),
    dialog = useStudio((s) => s.modal)
  const [theater, expand] = useState(false)
  const [page, setPage] = useState<Page>(get().deskPage ?? 'timing')
  const [scope, select] = useState<Scope>({})
  const [time, setTime] = useState(get().time)
  const hidden = useStudio((s) => s.background),
    busy = useStudio((s) => s.busy)
  const [playing, play] = useState(false),
    [mute, sound] = useState(false)
  const [prev, setPrev] = useState(clipID(p))
  const k = clipID(p)
  const target =
    (scope.shot && !p.production?.shots.some((s) => s.id === scope.shot)) ||
    (scope.film && !p.production?.shots.length)
      ? {}
      : scope
  const view = useMemo(
    () => productionView(p, target),
    [p, target.shot, target.film, target.raw, target.language],
  )
  const t = clamp(time, 0, view.frames - 1e-6)
  useEffect(() => () => stopStream(view), [view])
  useLayoutEffect(() => {
    if (!dialog) update({ renderScope: { ...target, time: t } })
  }, [t, target.film, target.shot, target.raw, dialog])
  const seek = (v: number) => {
    play(false)
    const pt = clamp(v, 0, view.frames - 1)
    setTime(pt)
    if (!target.shot && !target.film) scrub(pt)
  }
  const show = (s: Scope, at = 0) => {
    play(false)
    select(s)
    setTime(at)
  }
  useEffect(() => {
    if (k !== prev) {
      setPrev(k)
      show({}, get().time)
    } else if (target !== scope) show({}, 0)
    else {
      play(false)
      setTime(t)
    }
  }, [p, dialog])
  useEffect(() => {
    if (!playing || dialog) return
    if (hidden || busy) {
      play(false)
      return
    }
    const [first, last] = view.range ?? [0, view.frames]
    const cycle = !!view.range || view.loop
    const start = t >= last - 1 || t < first ? first : t
    let stop = false,
      id = 0,
      clock: ReturnType<typeof soundtrack>
    const buffered = !!readyPreview(view)
    async function run() {
      const warmed = !buffered && (await primeSequence(view, start, () => stop))
      if (stop) return
      if (buffered || warmed || view.layers.some((l) => l.live?.program?.enabled)) {
        if (start !== t) setTime(start)
        await afterPresentation()
        if (stop) return
      }
      if (soundAvailable(view) && !mute) {
        const prepared = await soundView(view)
        if (stop) return
        clock = soundtrack(prepared, start, problem)
      }
      let begin = 0,
        lastIndex = Math.floor(start) - 1
      const draw = (now: number) => {
        if (stop) return
        begin ||= performance.now()
        const next = start + (clock ? clock.current() : Math.max(0, now - begin) / 1000) * view.fps
        const wanted = Math.floor(Math.max(first, next) + 1e-7)
        const index = nextPresented(wanted, lastIndex, (buffered || warmed) && !clock)
        const at = cycle ? first + ((index - first) % (last - first)) : Math.min(view.frames - 1, index)
        try {
          if (warmed && !canPresent(view, at)) {
            id = requestAnimationFrame(draw)
            return
          }
        } catch (e) {
          play(false)
          problem(e)
          return
        }
        // Commit before returning from RAF. Deferring the normal (uncached)
        // paint lets a later tick replace it without ever presenting it.
        if (index !== lastIndex) flushSync(() => setTime(at))
        lastIndex = index
        if (!target.shot && !target.film && get().time !== at) update({ time: at })
        if (index >= last && !cycle) {
          play(false)
          return
        }
        id = requestAnimationFrame(draw)
      }
      id = requestAnimationFrame(draw)
    }
    run().catch((e) => {
      problem(e)
      play(false)
    })
    return () => {
      stop = true
      pauseStream(view)
      cancelAnimationFrame(id)
      clock?.stop()
    }
  }, [playing, view, mute, dialog, hidden, busy])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        get().modal ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.isComposing ||
        (e.target as Element).closest('input,textarea,select,[contenteditable=true]')
      )
        return
      if (e.key === ' ') {
        e.preventDefault()
        play((v) => !v)
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        seek(Math.round(t) + (e.key === 'ArrowLeft' ? -1 : 1))
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const [sequence, refresh] = useState(0)
  const [failure, failed] = useState('')
  const segment = atSegment(view, t)
  const ext = segment?.shot.external
  useLayoutEffect(() => display(ext), [ext])
  useEffect(() => {
    if (!playing || !target.film || !segment || (ext && !loaded(ext)) || segment.end >= view.frames) return
    const next = atSegment(view, segment.end)?.shot.external
    if (next)
      loadExternal(next, p).catch(() => {
        /* Surface the error when this shot is requested. */
      })
  }, [view, playing, segment, ext, target.film, sequence])
  const waiting = ext && !loaded(ext)
  useEffect(() => {
    if (!ext || !waiting) return
    let cancel = false
    failed('')
    loadExternal(ext, p)
      .then(() => {
        if (!cancel) refresh((n) => n + 1)
      })
      .catch((e) => {
        if (!cancel) {
          play(false)
          failed(e.message)
        }
      })
    return () => {
      cancel = true
    }
  }, [ext, waiting])
  const ink = inkPages.some((row) => row[0] === page)
  const nav = ink ? inkPages : pages
  const Active = nav.find((a) => a[0] === page)![3]
  return (
    <Context.Provider
      value={{
        p,
        view,
        scope: target,
        time: t,
        playing,
        seek,
        pause: () => play(false),
        show,
        active: selected,
        pick: (id) => {
          play(false)
          update({ selected: id, pinId: undefined, shape: -1, node: -1, channel: 'x' })
        },
        page,
        theater,
        expand: () => expand((v) => !v),
      }}
    >
      <Playback.Provider
        value={{
          start: () => {
            const [a, b] = view.range ?? [0, view.frames]
            if (t < a || t >= b - 1) setTime(a)
            play(true)
          },
          mute,
          sound,
        }}
      >
        <main
          className={'production' + (ink ? ' inkDesk' : '') + (theater ? ' theater' : '')}
          aria-label="动画制作台"
        >
          <nav className="pNav" aria-label="制作工具">
            <span className="pBrand">
              <Clapperboard />
              {ink ? '演出' : '制作台'}
            </span>
            <Separator />
            {nav.map(([id, title, Icon]) => (
              <Btn
                key={id}
                active={id === page}
                onClick={() => {
                  if (id !== page) {
                    setPage(id)
                    show({}, get().time)
                  }
                }}
              >
                <Icon />
                {title}
              </Btn>
            ))}
            <span className="grow" />
            <Select
              label="制作动作"
              value={k}
              options={actions(p).map((a) => [a.action.id, a.action.name])}
              onChange={(id) => {
                play(false)
                switchClip(id)
              }}
            />
            <Btn title="退出制作台  Esc" onClick={openDesk}>
              <ArrowLeft />
              回画布
            </Btn>
          </nav>
          {waiting ? (
            <div className="pLoading">
              {failure || '正在载入当前镜头…'}
              <Btn onClick={() => show({})}>回到动作</Btn>
            </div>
          ) : (
            <Active key={page === 'history' ? page : k + page} />
          )}
        </main>
      </Playback.Provider>
    </Context.Provider>
  )
}
