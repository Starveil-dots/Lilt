import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Braces,
  Check,
  ChevronsRight,
  Copy,
  Layers3,
  Minus,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Scan,
  SkipBack,
  SkipForward,
  SquareCode,
} from 'lucide-react'
import { type Drawing, type DrawingFrame, drawingFrame, fileDrawing } from '../core/drawing'
import { type Op } from '../core/plan'
import { clamp, fmt, labels, type Channel } from '../core/model'
import { handles } from '../core/art'
import { fields, transform, warp, point } from '../core/motion'
import { getImage, imageCrop } from '../core/images'
import { displayFrame as render } from '../core/render'
import { cancelDrawing, get, notify, problem, useStudio, watchDrawing } from '../studio'
import { Assistant } from './Assistant'
import { Btn, Select, Slider } from './parts'
import { type Work, working } from '../core/swarm'
import { activeWork, removeWork } from '../team'
import { SwarmView } from './SwarmView'

const names: Record<Op['op'], string> = {
  stage: '画布设置',
  layer: '新建图层',
  edit: '调整图层',
  pin: '添加控制点',
  editPin: '调整控制点',
  removePin: '移除控制点',
  keys: '设置关键帧',
  preset: '添加动作',
  draw: '绘制路径',
  path: '编辑路径',
  pixels: '绘制像素画',
  ellipse: '绘制椭圆',
  bitmap: '修改原画',
  tile: '切换图块',
  marker: '添加标记',
  bind: '关联图层',
  expression: '切换表情',
}
type Step = Drawing['steps'][number]
function stepName(step: Step) {
  const { op } = step
  if (op.op === 'stage') return step.p.name
  if (op.op === 'bind') return op.layers.length + ' 个图层'
  if (op.op === 'marker') return op.text
  if (op.op === 'expression') return op.name
  return step.p.layers.find((l) => l.id === step.selected)?.name ?? names[op.op]
}
function stepDetail(step: Step) {
  const { op, count } = step
  if (op.op === 'keys')
    return (
      (op.pin ? op.pin + ' · ' : '') +
      Object.keys(op.tracks)
        .map((k) => labels[k as Channel])
        .join('、')
    )
  return names[op.op] + (count > 1 ? ' · ' + count + ' ' + unit(op) : '')
}
function unit(op: Op) {
  return op.op === 'pixels' ? '行' : op.op === 'bitmap' ? '落点' : '路径'
}
function codeAt(s: Step, part: number) {
  const { op } = s
  if (s.count === 1) return op
  if (op.op === 'layer' || op.op === 'draw') return op.paths?.[part - 1]
  if (op.op === 'pixels') return { row: part - 1, pixels: op.rows[part - 1], palette: op.palette }
  if (op.op === 'bitmap') return { ...op, points: [op.points![part - 1]] }
  return op
}
// Follow the stage position, including a layer's parent, warp and sheet offset.
function footprint(frame: DrawingFrame) {
  const { step, part, p, time, selected } = frame
  if (!step) return
  const op = step.op
  const l = p.layers.find((l) => l.id === selected)
  if (!l) return
  const m = transform(l, p, time),
    moves = fields(l, p, time)
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  function mark(x: number, y: number, world = false) {
    const q = warp(moves, x, y)
    const pt = world ? { x, y } : point(m, q.x, q.y)
    left = Math.min(left, pt.x)
    right = Math.max(right, pt.x)
    top = Math.min(top, pt.y)
    bottom = Math.max(bottom, pt.y)
  }
  if (op.op === 'draw' || op.op === 'layer' || op.op === 'path') {
    const path = op.op === 'path' ? op.shape : op.paths?.[part - 1]
    if (path) for (const h of handles(path.d)) mark(h.x, h.y)
  } else if (op.op === 'ellipse') {
    mark(op.x - op.rx, op.y - op.ry)
    mark(op.x + op.rx, op.y + op.ry)
  } else if (op.op === 'pixels') {
    mark(op.x, op.y + (part - 1) * op.unit)
    mark(op.x + op.rows[part - 1].length * op.unit, op.y + part * op.unit)
  } else if (op.op === 'bitmap' && op.points?.length && l.image) {
    const [x, y] = op.points[part - 1].map((v) => Math.floor(v) + 0.5)
    if (op.space === 'tile') {
      const b = l.image
      const [, , w, h] = imageCrop(getImage(b.asset), b, 0)
      mark(b.x + (x * b.w) / w, b.y + (y * b.h) / h)
    } else mark(x, y, true)
  } else if (op.op === 'pin') mark(op.x, op.y)
  if (!Number.isFinite(left + right + top + bottom)) return
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    width: Math.max(
      (right - left) * 1.65,
      (bottom - top) * 2.8,
      p.pixel ? 24 : Math.min(p.width, p.height) * 0.11,
    ),
  }
}
function Detail({ frame }: { frame: DrawingFrame }) {
  const focus = useMemo(() => footprint(frame), [frame])
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || !focus || focus.width <= 0) return
    const k = el.width / focus.width
    render(el.getContext('2d')!, frame.p, frame.time, {
      bitmap: frame.bitmap,
      view: [k, 0, 0, k, el.width / 2 - focus.x * k, el.height / 2 - focus.y * k],
    })
  }, [focus, frame])
  if (!focus) return null
  return (
    <div className="drawingLens">
      <div className="row split">
        <strong>落笔细节</strong>
        <small>
          X {fmt(focus.x, 1)}　Y {fmt(focus.y, 1)}
        </small>
      </div>
      <canvas width={600} height={320} ref={canvas} className="checker" aria-label="当前笔画的放大预览" />
    </div>
  )
}
function Code({ frame, drawing }: { frame: DrawingFrame; drawing?: Drawing }) {
  const [whole, setWhole] = useState(false)
  const code =
    frame.step &&
    (whole
      ? drawing?.fromFile && frame.step.op.op === 'draw'
        ? frame.step.op.paths
        : frame.step.op
      : codeAt(frame.step, frame.part))
  const source = code ? JSON.stringify(code, null, 2) : ''
  const tokens = useMemo(() => {
    if (source.length > 48000) return source
    return source
      .split(/("(?:[^"\\]|\\.)*"\s*:?|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)/gi)
      .map((v, i) =>
        i % 2 ? (
          <span className={v.endsWith(':') ? 'prop' : v.startsWith('"') ? 'str' : 'literal'} key={i}>
            {v}
          </span>
        ) : (
          v
        ),
      )
  }, [source])
  const pre = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    if (pre.current) pre.current.scrollTop = 0
  }, [source])
  const copy = async () => {
    if (!drawing) return
    const text = JSON.stringify({ title: drawing.title, operations: drawing.steps.map((s) => s.op) }, null, 2)
    if (window.lilt) await window.lilt.copyText(text)
    else await navigator.clipboard.writeText(text)
    notify('已复制整份绘图指令')
  }
  return (
    <aside className="drawingCode" aria-label="绘图代码">
      <div className="heading">
        <h2>
          <Braces />
          绘图代码
        </h2>
        {!drawing?.fromFile && (
          <Btn icon disabled={!drawing?.count} title="复制整份绘图指令" onClick={() => copy().catch(problem)}>
            <Copy />
          </Btn>
        )}
      </div>
      {frame.step ? (
        <>
          <div className="drawingCodeTabs">
            <Btn onClick={() => setWhole(false)} active={!whole}>
              当前笔画
            </Btn>
            <Btn onClick={() => setWhole(true)} active={whole}>
              {drawing?.fromFile ? '本层路径' : '完整指令'}
            </Btn>
          </div>
          <div className="opName">
            <b>{frame.step.op.op}</b>
            <span>{names[frame.step.op.op]}</span>
          </div>
          <pre tabIndex={0} aria-label="当前绘图代码" role="region" ref={pre}>
            <code>{tokens}</code>
          </pre>
          <Detail frame={frame} />
        </>
      ) : (
        <p className="drawingHint">
          {drawing?.count ? '从原画开始。点播放查看第一笔。' : '收到画稿后，这里会显示每一步的绘图指令。'}
        </p>
      )}
    </aside>
  )
}
function InkCanvas({ frame }: { frame: DrawingFrame }) {
  const holder = useRef<HTMLDivElement>(null),
    board = useRef<HTMLCanvasElement>(null)
  const [zoom, setZoom] = useState(1)
  const [center, move] = useState({ x: 0.5, y: 0.5 })
  const [box, resize] = useState({ w: 1, h: 1 })
  const { p, time, bitmap } = frame
  useLayoutEffect(() => {
    const host = holder.current!
    const observer = new ResizeObserver(() => resize({ w: host.clientWidth, h: host.clientHeight }))
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  const fit = Math.min(box.w / p.width, box.h / p.height)
  const w = Math.max(1, Math.floor(p.width * fit)),
    h = Math.max(1, Math.floor(p.height * fit))
  useLayoutEffect(() => {
    const el = board.current!
    const ratio = window.devicePixelRatio
    const pw = Math.max(1, Math.round(w * ratio)),
      ph = Math.max(1, Math.round(h * ratio))
    if (el.width !== pw) el.width = pw
    if (el.height !== ph) el.height = ph
    const x = clamp(center.x * zoom - 0.5, 0, zoom - 1),
      y = clamp(center.y * zoom - 0.5, 0, zoom - 1)
    render(el.getContext('2d')!, p, time, {
      bitmap,
      view: [(pw * zoom) / p.width, 0, 0, (ph * zoom) / p.height, -pw * x, -ph * y],
    })
  }, [p, time, bitmap, w, h, zoom, center])
  const scale = (k: number) => {
    setZoom(clamp(k, 1, 64))
    if (k <= 1) move({ x: 0.5, y: 0.5 })
  }
  return (
    <>
      <div className="inkWindow" ref={holder}>
        <canvas
          className="checker"
          ref={board}
          style={{ width: w, height: h, cursor: zoom > 1 ? 'grab' : 'default' }}
          aria-label="逐步绘制画面"
          onWheel={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            const next = clamp(zoom * Math.exp(-e.deltaY * 0.002), 1, 64)
            const delta = 1 / zoom - 1 / next
            const axis = (pos: number, c: number) => clamp(c + (pos - 0.5) * delta, 0.5 / next, 1 - 0.5 / next)
            move({
              x: axis((e.clientX - r.x) / r.width, center.x),
              y: axis((e.clientY - r.y) / r.height, center.y),
            })
            scale(next)
          }}
          onPointerDown={(e) => {
            if (zoom > 1) e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const lo = 0.5 / zoom
            move((c) => ({
              x: clamp(c.x - e.movementX / w / zoom, lo, 1 - lo),
              y: clamp(c.y - e.movementY / h / zoom, lo, 1 - lo),
            }))
          }}
        />
      </div>
      <div className="inkWindowFoot">
        <span>
          {p.width} × {p.height}　·　第 {fmt(time)} 帧
        </span>
        <div className="row">
          <Btn icon title="缩小绘制画面" disabled={zoom <= 1} onClick={() => scale(zoom / 1.5)}>
            <Minus />
          </Btn>
          <span>{Math.round(zoom * 100)}%</span>
          <Btn icon title="放大绘制画面" disabled={zoom >= 64} onClick={() => scale(zoom * 1.5)}>
            <Plus />
          </Btn>
          <Btn icon title="适应绘制画面" onClick={() => scale(1)}>
            <Scan />
          </Btn>
        </div>
      </div>
    </>
  )
}

export function DrawingView() {
  const drawing = useStudio((s) => s.drawing)
  const team = useStudio((s) => s.team),
    watchId = useStudio((s) => s.watchId),
    primary = useStudio(activeWork)
  if (
    watchId === '*' ||
    (watchId && !team.some((w) => w.id === watchId)) ||
    (!watchId && team.filter(working).length > 1 && !drawing)
  )
    return <SwarmView />
  const member = watchId ? team.find((w) => w.id === watchId) : drawing ? undefined : primary
  const d = member?.drawing ?? drawing
  if (!d) return <FileView />
  return <Player key={d?.id ?? 'ready'} drawing={d} member={member} />
}
function FileView() {
  const { p, time, selected } = useStudio()
  const take = useMemo(() => fileDrawing(p, { time, selected }), [p, time, selected])
  return <Player key={take?.id ?? 'ready'} drawing={take} />
}
function Player({ drawing: d, member }: { drawing?: Drawing; member?: Work }) {
  const p = useStudio((s) => s.p),
    time = useStudio((s) => s.time),
    selected = useStudio((s) => s.selected)
  const background = useStudio((s) => s.background),
    running = useStudio((s) => s.aiRunning)
  const preview = useStudio((s) => s.preview)
  const [position, set] = useState(d?.fromFile ? d.count : 0)
  const [follow, playing] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [speed, rate] = useState('1')
  const count = d?.count ?? 0
  const waiting = !!d?.live && position >= count
  const moving = follow && (position < count || waiting)
  const frame: DrawingFrame = useMemo(
    () => (d ? drawingFrame(d, position) : { p, time, selected, part: 0 }),
    [d, position, p, time, selected],
  )
  const active = frame.step
  const log = useRef<HTMLOListElement>(null)
  const seek = (v: number) => {
    playing(false)
    set(clamp(v, 0, count))
  }
  const play = () => {
    if (moving) {
      playing(false)
      return
    }
    if (position >= count && !d?.live) set(0)
    playing(true)
  }
  useEffect(() => {
    if (!d || !follow || position >= count || background) return
    const delay = Math.max(22, Math.min(420, 14000 / Math.max(1, count)) / Number(speed))
    const timer = setTimeout(() => set((pos) => Math.min(count, pos + 1)), delay)
    return () => clearTimeout(timer)
  }, [follow, position, count, speed, background, d?.id])
  useEffect(() => {
    const el = log.current!
    const followStep = () => el.querySelector('[aria-current=step]')?.scrollIntoView({ block: 'nearest' })
    followStep()
    const resize = new ResizeObserver(followStep)
    resize.observe(el)
    return () => resize.disconnect()
  }, [active])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (
        get().modal ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target as HTMLElement).closest('input,textarea,select,button,pre,[contenteditable=true]')
      )
        return
      if (e.key === 'ArrowLeft') seek(position - 1)
      else if (e.key === 'ArrowRight') seek(position + 1)
      else if (e.key === ' ' && count) play()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  return (
    <>
      <aside className="left" aria-label="作画步骤与 AI 画师">
        <div className="heading layersHead">
          <h2>
            <Layers3 />
            作画步骤 <span className="count">{d?.steps.length ?? 0}</span>
          </h2>
        </div>
        <ol ref={log} className="drawingLog">
          {!d?.steps.length && (
            <li className="drawingHint">
              {running
                ? '正在等待模型返回画稿…'
                : d?.live
                  ? '正在等待第一条指令…'
                  : '收到绘图指令后，这里会按落笔顺序列出步骤。'}
            </li>
          )}
          {d?.steps.map((s, i) => (
            <li key={i}>
              <button aria-current={s === active ? 'step' : undefined} onClick={() => seek(s.start + 1)}>
                <span className="stepIndex">{String(i + 1).padStart(2, '0')}</span>
                <span>
                  <strong>{stepName(s)}</strong>
                  <small>{stepDetail(s)}</small>
                </span>
                {position >= s.start + s.count && <Check />}
              </button>
            </li>
          ))}
        </ol>
        <Assistant />
      </aside>
      <main className="drawingMain" aria-label="AI 作画过程">
        <div className="inkHeader">
          <h2 className="workerHeading">
            <SquareCode />
            <span>{member?.named ? member.agent : 'AI 作画过程'}</span>
          </h2>
          <span className={'takeState' + (d?.live ? ' streaming' : '')} role="status">
            {d?.live && member?.model && !count ? (
              '构思中'
            ) : d?.live ? (
              <>
                <Radio />
                接收中
              </>
            ) : member?.conflict ? (
              '已隔离'
            ) : d?.fromFile ? (
              '工程路径'
            ) : running && !member ? (
              '构思中'
            ) : !count ? (
              '等待画稿'
            ) : preview ? (
              '预览回放'
            ) : (
              '画稿回放'
            )}
          </span>
          <span className="grow" />
          {d?.live && (member ? !member.model : !running) && (
            <Btn className="danger" onClick={() => (member ? removeWork(member.id) : cancelDrawing(d.id))}>
              取消绘制
            </Btn>
          )}
          <Btn onClick={() => watchDrawing(false)}>
            <ArrowLeft />
            返回编辑
          </Btn>
        </div>
        <InkCanvas frame={frame} />
        <div className="drawingTransport">
          <div className="heading">
            <strong className={member?.conflict ? 'workError' : ''} title={member?.conflict}>
              {member?.conflict ?? d?.title ?? p.name}
            </strong>
            <small>
              {active && active.count > 1
                ? unit(active.op) + ' ' + frame.part + ' / ' + active.count
                : d && !active
                  ? '原画'
                  : ''}
            </small>
          </div>
          <Slider
            label="作画进度"
            min={0}
            max={Math.max(1, count)}
            disabled={!count}
            step={1}
            value={position}
            onChange={seek}
          />
          <div className="row">
            <Btn
              icon
              title="重新播放作画过程"
              disabled={!count}
              onClick={() => {
                set(0)
                playing(true)
              }}
            >
              <RotateCcw />
            </Btn>
            <Btn icon title="上一笔" disabled={!position} onClick={() => seek(position - 1)}>
              <SkipBack />
            </Btn>
            <Btn
              icon
              className="play"
              title={moving ? '暂停作画回放' : '播放作画过程'}
              disabled={!count}
              onClick={play}
            >
              {moving ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
            </Btn>
            <Btn icon title="下一笔" disabled={position >= count} onClick={() => seek(position + 1)}>
              <SkipForward />
            </Btn>
            <Btn
              icon
              title="跟到最新一笔"
              disabled={!count}
              onClick={() => {
                set(count)
                playing(!!d?.live)
              }}
            >
              <ChevronsRight />
            </Btn>
            <span className="drawingPosition">
              {position} / {count}
            </span>
            <span className="grow" />
            <Select
              label="作画回放速度"
              value={speed}
              options={['0.25', '0.5', '1', '2', '4', '8'].map((v) => [v, v + '×'] as const)}
              onChange={rate}
            />
          </div>
        </div>
      </main>
      <Code frame={frame} drawing={d} />
    </>
  )
}
