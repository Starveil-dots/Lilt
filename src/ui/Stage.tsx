import { PreviewButton, previewFrame, readyPreview } from './PreviewButton'
import { play } from '../studio'
import { generatedCells } from '../core/model'
import { FrameMeter } from './FrameMeter'
import { covers } from '../core/note-time'
import { evaluate } from '../core/production/evaluate'
import { programErrors } from '../core/ink/stage'
import {
  useEffect,
  useRef,
  useState,
  useLayoutEffect,
  type PointerEvent as PE,
  type CSSProperties,
} from 'react'
import {
  MousePointer2,
  PenTool,
  Brush as BrushIcon,
  Eraser,
  RectangleHorizontal,
  Circle,
  Minus,
  Plus,
  Hand,
  Scan,
  Grid2X2,
  Maximize2,
  Minimize2,
  Spline,
  Pin,
  EyeClosed,
  Anchor,
  Pipette,
  PenLine,
  MoveHorizontal,
  PaintBucket,
  BoxSelect,
  MessageSquarePlus,
  Focus,
} from 'lucide-react'
import { clamp, type Point, type Shape, type Layer, type Project, makePin, fmt } from '../core/model'
import { editCel, localPaths } from '../core/morph'
import {
  drawStroke,
  handles,
  hitPath,
  shiftPath,
  updateHandle,
  type Handle,
  type Sample,
  type BrushKind,
  type Brush,
} from '../core/art'
import { isScreen } from '../core/production/effect-data'
import { displayFrame as render } from '../core/render'
import { activeCell, near, type Rect } from '../core/model'
import { BitmapEdit, region, within } from '../core/pixel'
import { current } from '../core/clips'
import { getImage, imageCrop } from '../core/images'
import {
  type Matrix,
  mul,
  inverse,
  transform,
  vector,
  point,
  warp,
  fields,
  unwarp,
  preset,
  value,
  setValue,
} from '../core/motion'
import { colorAt } from '../core/images'
import { setBlinkInk } from '../core/ink/blink'
import {
  get,
  useStudio,
  update,
  selectedLayer,
  selectedPin,
  type Tool,
  tool,
  edit,
  beginGroup,
  endGroup,
  fitView,
  brush,
  notify,
  problem,
  isPin,
  canChange,
  type View,
  selectLayer,
} from '../studio'
import { Btn, Num, Separator } from './parts'
import { loadFile } from '../io'

type Size = { w: number; h: number; dpr: number }
type PenKnot = Point & { hx: number; hy: number }
type Drag = {
  kind:
    | 'pan'
    | 'move'
    | 'create'
    | 'warp'
    | 'reposition'
    | 'radius'
    | 'node'
    | 'path'
    | 'stroke'
    | 'pen'
    | 'note'
    | 'paint'
    | 'marquee'
    | 'slide'
  bitmap?: BitmapEdit
  picked?: Rect
  initial?: Rect
  prev?: Point
  start: Point
  local: Point
  end: Point
  view: View
  m: Matrix
  at: Point
  input?: Sample[]
  handle?: Handle
  d?: string
  pin?: string
  axis?: 'x' | 'y'
  moved?: boolean
  grad?: Shape['gradient']
}
const tools: [Tool, string, typeof Hand][] = [
  ['move', '移动图层  V', MousePointer2],
  ['node', '编辑矢量节点  A', Spline],
  ['pen', '贝塞尔钢笔  P', PenTool],
  ['brush', '画笔  B', BrushIcon],
  ['erase', '橡皮擦  E', Eraser],
  ['line', '线段  L', PenLine],
  ['box', '矩形  R', RectangleHorizontal],
  ['oval', '椭圆  O', Circle],
  ['pixel', '像素笔  X', Grid2X2],
  ['dropper', '吸取颜色  I', Pipette],
  ['pin', '牵引点  D', Pin],
  ['blink', '眨眼范围  J', EyeClosed],
  ['anchor', '固定点  F', Anchor],
  ['hand', '平移视图  H', Hand],
]
const pxTools: typeof tools = [
  ['move', '移动图层  V', MousePointer2],
  ['hand', '平移视图  H', Hand],
  ['pixel', '像素笔  X', Grid2X2],
  ['erase', '橡皮擦  E', Eraser],
  ['bucket', '油漆桶  K', PaintBucket],
  ['marquee', '框选挪动  M', BoxSelect],
  ['dropper', '吸取颜色  I', Pipette],
  ['pin', '牵引点  D', Pin],
  ['anchor', '固定点  F', Anchor],
  ['note', '画面批注  N', MessageSquarePlus],
]
const drawing = ['brush', 'erase', 'line', 'box', 'oval', 'pixel']
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const coord = (e: PE): Point => {
  const r = e.currentTarget.getBoundingClientRect()
  return { x: e.clientX - r.x, y: e.clientY - r.y }
}
const normalize = (p: Point, m: Matrix) => point(inverse(m), p.x, p.y)
const cssMatrix = ([a, b, c, d, e, f]: Matrix, dpr: number): Matrix => [
  a * dpr,
  b * dpr,
  c * dpr,
  d * dpr,
  e * dpr,
  f * dpr,
]
export function viewMatrix(size: Size, p: Project, v: View, hud: boolean): Matrix {
  const dx = hud ? 52 : 0
  const k =
    v.zoom || Math.max(1e-9, Math.min((size.w - dx - 50) / p.width, (size.h - (hud ? 84 : 22)) / p.height))
  return [k, 0, 0, k, (size.w + dx - p.width * k) / 2 + v.x, (size.h - p.height * k) / 2 + v.y - (hud ? 4 : 0)]
}
function pathPen(knots: PenKnot[], b: Brush, closed: boolean): Shape | undefined {
  if (knots.length < 2) return
  let d = `M${knots[0].x} ${knots[0].y}`
  for (let i = 1; i < knots.length + Number(closed); i++) {
    const a = knots[i - 1],
      c = knots[i % knots.length]
    d += ` C${a.x + a.hx} ${a.y + a.hy} ${c.x - c.hx} ${c.y - c.hy} ${c.x} ${c.y}`
  }
  return {
    d: d + (closed ? 'Z' : ''),
    stroke: b.color,
    fill: b.fill ? b.fillColor : undefined,
    width: b.width,
    alpha: b.opacity / 100,
  }
}
function localPoint(l: Layer, p: Project, t: number, m: Matrix, pos: Point) {
  const raw = normalize(pos, m)
  return unwarp(fields(l, p, t), raw.x, raw.y)
}
function pinLocation(l: Layer, p: Project, t: number, m: Matrix, id: string) {
  const q = l.pins.find((a) => a.id === id)!
  const actual = warp(fields(l, p, t), q.x, q.y)
  return point(m, actual.x, actual.y)
}
function drawOverlay(
  ctx: CanvasRenderingContext2D,
  size: Size,
  view: Matrix,
  drag: Drag | undefined,
  knots: PenKnot[],
  hover: Point | undefined,
) {
  const s = get(),
    { p, time: t, tool, playing, grid, shape } = s,
    l = selectedLayer(s),
    scale = view[0],
    m = mul(view, transform(l, p, t))
  const toScreen = (pt: Point) => {
    const q = warp(fields(l, p, t), pt.x, pt.y)
    return point(m, q.x, q.y)
  }
  ctx.save()
  const ratio = size.dpr
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, size.w, size.h)
  if (grid && scale > 0) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(view[4], view[5], p.width * scale, p.height * scale)
    ctx.clip()
    const spacing = scale >= 9 ? 1 : 10 ** Math.ceil(Math.log10(16 / scale)),
      step = spacing * scale
    ctx.beginPath()
    for (let x = view[4] % step; x < size.w; x += step) {
      ctx.moveTo(x, 0)
      ctx.lineTo(x, size.h)
    }
    for (let y = view[5] % step; y < size.h; y += step) {
      ctx.moveTo(0, y)
      ctx.lineTo(size.w, y)
    }
    ctx.strokeStyle = '#d1e5ec45'
    ctx.lineWidth = 1 / ratio
    ctx.stroke()
    ctx.restore()
  }
  const rect = (pt: Point, r: number, c: string, round = true) => {
    ctx.beginPath()
    ctx.fillStyle = c
    ctx.strokeStyle = '#182335'
    ctx.lineWidth = 1.5
    if (round) ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2)
    else ctx.rect(pt.x - r, pt.y - r, r * 2, r * 2)
    ctx.fill()
    ctx.stroke()
  }
  const line = (a: Point, b: Point, color = '#8cf7d3') => {
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
  }
  if (!playing && s.hud) {
    if (tool === 'note') {
      const show = (r: Rect, active: boolean, done = false) => {
        ctx.save()
        const x = view[4] + (r.x + r.w / 2) * scale,
          y = view[5] + (r.y + r.h / 2) * scale
        const color = active ? '#ffe0a1' : done ? '#6fe0b4' : '#ff9874'
        ctx.beginPath()
        ctx.ellipse(x, y, Math.max(2, (r.w * scale) / 2), Math.max(2, (r.h * scale) / 2), 0, 0, Math.PI * 2)
        ctx.strokeStyle = '#101721aa'
        ctx.lineWidth = 4
        ctx.stroke()
        ctx.strokeStyle = color
        ctx.lineWidth = 2
        ctx.stroke()
        if (active) {
          ctx.fillStyle = '#ffb27519'
          ctx.fill()
        }
        ctx.restore()
      }
      for (const n of p.notes ?? [])
        if (n.clip === current(p).action.id && covers(n, t))
          show(n.rect, n.id === s.noteId, n.status === 'done')
      if (drag?.kind === 'note') {
        const r = region(normalize(drag.start, view), normalize(drag.end, view), p.width, p.height)
        show(r, true)
      } else if (s.noteRect) show(s.noteRect, true)
    }
    if (s.inspectPoint) {
      const { x, y } = s.inspectPoint,
        pt = point(view, x + 0.5, y + 0.5)
      ctx.save()
      ctx.strokeStyle = '#ff754f'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(pt.x, pt.y, Math.max(13, scale * 1.7), 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
    if (l.image && ['pixel', 'erase', 'bucket', 'marquee'].includes(tool)) {
      const im = l.image,
        tile = activeCell(l, t).tile ?? 0
      const [, , w, h] = imageCrop(getImage(im.asset), im, tile)
      const box = (r: Rect, outline: string, dash = false) => {
        ctx.save()
        ctx.lineWidth = 1.5
        ctx.strokeStyle = outline
        if (dash) ctx.setLineDash([5, 3])
        ctx.beginPath()
        for (const [ix, iy] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ]) {
          const v = toScreen({
            x: im.x + ((r.x + ix * r.w) * im.w) / w,
            y: im.y + ((r.y + iy * r.h) * im.h) / h,
          })
          ctx.lineTo(v.x, v.y)
        }
        ctx.closePath()
        ctx.stroke()
        ctx.restore()
      }
      const selection =
        drag?.picked ??
        (s.selection?.layer === l.id && s.selection.tile === tile && near(t, s.selection.time)
          ? s.selection.rect
          : undefined)
      if (s.p.pixel || s.bitmapMode) box({ x: 0, y: 0, w, h }, '#7ef3ce91', true)
      if (selection && tool === 'marquee') {
        box(selection, '#131827')
        box(selection, '#fff', true)
      }
      if (hover && (tool === 'pixel' || tool === 'erase')) {
        const pt = localPoint(l, p, t, m, hover),
          half = Math.floor(s.nib / 2)
        const x = Math.floor(((pt.x - im.x) * w) / im.w),
          y = Math.floor(((pt.y - im.y) * h) / im.h)
        if (x >= 0 && y >= 0 && x < w && y < h)
          box({ x: x - half, y: y - half, w: s.nib, h: s.nib }, tool === 'erase' ? '#ff9780' : '#fff')
      }
    }
    if (isPin(tool)) {
      for (const q of l.pins) {
        const pos = pinLocation(l, p, t, m, q.id)
        const active = q.id === s.pinId
        const color = !q.enabled
          ? '#9298a4'
          : q.kind === 'anchor'
            ? '#ffc270'
            : q.kind === 'blink'
              ? '#d4b7ff'
              : '#72ffcf'
        if (active) {
          const r = (q.angle * Math.PI) / 180
          const rx = vector(m, q.rx * Math.cos(r), q.rx * Math.sin(r)),
            ry = vector(m, -q.ry * Math.sin(r), q.ry * Math.cos(r))
          ctx.save()
          ctx.beginPath()
          ctx.transform(rx.x, rx.y, ry.x, ry.y, pos.x, pos.y)
          ctx.arc(0, 0, 1, 0, Math.PI * 2)
          ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
          ctx.fillStyle = color + '12'
          ctx.fill()
          ctx.strokeStyle = '#12161cac'
          ctx.lineWidth = 3
          ctx.stroke()
          ctx.setLineDash([6, 3])
          ctx.lineWidth = 1.5
          ctx.strokeStyle = color
          ctx.stroke()
          ctx.restore()
          for (const v of [rx, ry]) rect({ x: pos.x + v.x, y: pos.y + v.y }, 4.3, color, false)
          if (q.kind === 'warp') line(point(m, q.x, q.y), pos)
        }
        rect(pos, active ? 7 : 5, color)
        if (active) rect(pos, 2, '#131b26')
      }
      if (drag?.kind === 'create') {
        const { start: a, end: b } = drag,
          eye = tool === 'blink'
        ctx.beginPath()
        const r = Math.max(1, distance(a, b))
        ctx.ellipse(
          eye ? (a.x + b.x) / 2 : a.x,
          eye ? (a.y + b.y) / 2 : a.y,
          eye ? Math.abs(a.x - b.x) / 2 : r,
          eye ? Math.abs(a.y - b.y) / 2 : r,
          0,
          0,
          Math.PI * 2,
        )
        ctx.lineWidth = 2
        ctx.strokeStyle = '#fff'
        ctx.setLineDash([5, 3])
        ctx.stroke()
      }
    }
    if (tool === 'node') {
      const path = localPaths(l, p, t)[shape]
      if (path) {
        const hs = handles(path.d)
        hs.forEach((h) => {
          if (h.anchor) line(toScreen(h), toScreen(h.anchor))
        })
        hs.forEach((h, i) =>
          rect(
            toScreen(h),
            h.control ? 3.5 : 4,
            i === s.node ? '#ffbc60' : h.control ? '#fff' : '#80ffcf',
            h.control,
          ),
        )
      }
    }
    if (tool === 'pen') {
      knots.forEach((k) => {
        const pt = toScreen(k)
        if (k.hx !== 0 || k.hy !== 0) {
          const a = toScreen({ x: k.x - k.hx, y: k.y - k.hy }),
            b = toScreen({ x: k.x + k.hx, y: k.y + k.hy })
          line(a, b)
          rect(a, 3, '#fff')
          rect(b, 3, '#fff')
        }
        rect(pt, 4, '#84ffd4', false)
      })
      if (knots.length && hover && !drag) line(toScreen(knots.at(-1)!), hover, '#94efcfb0')
    }
    if (
      hover &&
      ['brush', 'erase', 'pixel'].includes(tool) &&
      !(l.image && ['erase', 'pixel'].includes(tool))
    ) {
      const r = Math.max(1, (s.brush.width * Math.hypot(m[0], m[1])) / 2)
      ctx.beginPath()
      ctx.arc(hover.x, hover.y, r, 0, Math.PI * 2)
      ctx.strokeStyle = '#10151a'
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    if (drag?.kind === 'move') {
      const { x, y } = point(m, l.pivotX, l.pivotY)
      line({ x: x - 10, y }, { x: x + 10, y })
      line({ x, y: y - 10 }, { x, y: y + 10 })
      rect({ x, y }, 3, '#85ffd4')
    }
  }
  ctx.restore()
}
const hints: Partial<Record<Tool, string>> = {
  note: '拖框添加批注，可指定起止帧',
  bucket: '点击同色连通区域填充当前图块',
  marquee: '先框选，再拖动选区 · Alt 重新框选',
  pen: '单击落点，拖动拉出手柄 · 点首点闭合，Enter 完成',
  node: '点击路径选中 · 拖动节点或控制柄',
  pin: '从中心拖出范围 · 拖动点变形，Alt 拖动重新定位',
  blink: '框住一只眼睛，生成眨眼关键帧',
  anchor: '从中心拖出固定范围',
  hand: '拖动画布 · 滚轮缩放',
  dropper: '点击画面取色',
}

export function Stage() {
  const host = useRef<HTMLDivElement>(null),
    drawingRef = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null)
  const cursorLabel = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState<Size>({ w: 500, h: 500, dpr: 1 })
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  const [raw, setRaw] = useState(false)
  const selection = useStudio((s) => s.selection),
    noteId = useStudio((s) => s.noteId),
    noteRect = useStudio((s) => s.noteRect),
    inspectPoint = useStudio((s) => s.inspectPoint),
    nib = useStudio((s) => s.nib),
    silhouette = useStudio((s) => s.silhouette)
  const [nKnots, setNKnots] = useState(0)
  const p = useStudio((s) => s.p),
    v = useStudio((s) => s.view),
    hud = useStudio((s) => s.hud),
    mode = useStudio((s) => s.tool),
    grid = useStudio((s) => s.grid)
  const selected = useStudio((s) => s.selected),
    time = useStudio((s) => s.time),
    pinId = useStudio((s) => s.pinId)
  const shape = useStudio((s) => s.shape),
    node = useStudio((s) => s.node),
    playing = useStudio((s) => s.playing),
    brushOptions = useStudio((s) => s.brush)
  const onion = useStudio((s) => s.onion),
    solo = useStudio((s) => s.solo)
  const live =
    !!p.production &&
    (p.layers.some((l) => !!l.live) ||
      p.production.effects?.some((e) => isScreen(e.type)) ||
      !!p.production.flat?.grades.length ||
      !!p.production.flat?.subtitles.length)
  const authored = p.production && (raw || !live) && !playing && mode !== 'note' && !get().preview
  const issue =
    live && !authored && !(playing && readyPreview(p)) ? programErrors(evaluate(p, time).p)[0] : undefined
  const drag = useRef<Drag | undefined>(undefined),
    hover = useRef<Point | undefined>(undefined),
    knots = useRef<PenKnot[]>([])
  const draft = useRef<Shape | undefined>(undefined)
  const view = viewMatrix(size, p, v, hud)
  const read = () => {
    const s = get()
    return viewMatrix(size, s.p, s.view, s.hud)
  }
  const overpaint = () =>
    drawOverlay(overlay.current!.getContext('2d')!, size, read(), drag.current, knots.current, hover.current)
  const redraw = () => {
    const s = get(),
      m = read()
    const board = drawingRef.current!.getContext('2d')!
    if (s.playing && !s.solo && !s.silhouette && previewFrame(board, s.p, s.time, cssMatrix(m, size.dpr))) {
      overpaint()
      return
    }
    render(board, authored ? { ...s.p, production: undefined } : s.p, s.time, {
      playback: s.playing && !s.view.zoom && !s.solo && !s.silhouette,
      view: cssMatrix(m, size.dpr),
      draft: draft.current,
      bitmap: drag.current?.bitmap?.flush(),
      silhouette: s.silhouette,
      selected: s.selected,
      onion: s.onion && !s.playing,
      layerOnly: s.solo ? s.selected : undefined,
    })
    overpaint()
  }
  const resetPen = () => {
    knots.current = []
    draft.current = undefined
    setNKnots(0)
  }
  const commitPath = (s: Shape) => {
    const { time: t } = get()
    edit('绘制路径', (p, l) => {
      editCel(l, p, t).paths.push(s)
    })
  }
  const finishPen = (close = false) => {
    const shape = pathPen(knots.current, get().brush, close)
    resetPen()
    if (shape) commitPath(shape)
    redraw()
  }
  useLayoutEffect(() => {
    const el = host.current!
    const resize = () => setSize({ w: el.clientWidth, h: el.clientHeight, dpr: window.devicePixelRatio })
    const obs = new ResizeObserver(resize)
    obs.observe(el)
    resize()
    window.addEventListener('resize', resize)
    return () => {
      obs.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [])
  useLayoutEffect(() => {
    resetPen()
  }, [selected, mode, time])
  useLayoutEffect(() => {
    redraw()
  }, [
    p,
    v,
    hud,
    time,
    selected,
    mode,
    grid,
    size,
    pinId,
    node,
    shape,
    playing,
    brushOptions,
    authored,
    onion,
    solo,
    selection,
    noteId,
    noteRect,
    inspectPoint,
    nib,
    silhouette,
  ])
  const zoom = (factor: number, pos = { x: size.w / 2 + (hud ? 26 : 0), y: size.h / 2 - (hud ? 4 : 0) }) => {
    const s = get(),
      m = read(),
      k = clamp(m[0] * factor, 1e-9, 1e6)
    const centre = { x: size.w / 2 + (s.hud ? 26 : 0), y: size.h / 2 - (s.hud ? 4 : 0) }
    const x = (pos.x - centre.x) * (1 - k / m[0]) + (s.view.x * k) / m[0],
      y = (pos.y - centre.y) * (1 - k / m[0]) + (s.view.y * k) / m[0]
    update({ view: { zoom: k, x, y } })
  }
  useEffect(() => {
    const el = overlay.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoom(Math.exp(-clamp(e.deltaY, -180, 180) * (e.altKey ? 0.0006 : 0.00165)), {
        x: e.clientX - r.left,
        y: e.clientY - r.top,
      })
    }
    const key = (e: KeyboardEvent) => {
      if (get().modal || (e.target as Element).matches('input,textarea,select,[contenteditable=true]')) return
      if (get().tool === 'pen' && knots.current.length) {
        if (e.key === 'Enter') finishPen(e.shiftKey)
        if (e.key === 'Escape') {
          resetPen()
          redraw()
        }
        if (e.key === 'Backspace') {
          knots.current.pop()
          setNKnots(knots.current.length)
          draft.current = pathPen(knots.current, get().brush, false)
          redraw()
        }
      }
      if (e.key === '0' && !e.ctrlKey) update({ view: fitView })
      if (e.key === '1' && !e.ctrlKey) update({ view: { zoom: 1, x: 0, y: 0 } })
      if (e.key === '=' || e.key === '+') zoom(1.25)
      if (e.key === '-') zoom(0.8)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', key)
    return () => {
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', key)
    }
  }, [size, hud])
  function down(e: PE<HTMLCanvasElement>) {
    if (e.button > 1 || drag.current) return
    const pos = coord(e)
    const s = get(),
      l = selectedLayer(s),
      mode = s.tool,
      mat = read(),
      m = mul(mat, transform(l, s.p, s.time))
    const local = localPoint(l, s.p, s.time, m, pos),
      v = s.view
    if (!s.hud) {
      update({ hud: true })
      return
    }
    const d: Drag = { kind: 'move', local, start: pos, end: pos, view: v, m, at: { x: 0, y: 0 } }
    if (e.button === 1 || mode === 'hand' || e.ctrlKey) d.kind = 'pan'
    else if (mode === 'note') {
      if (!canChange()) return
      const a = normalize(pos, mat)
      if (a.x < 0 || a.x >= s.p.width || a.y < 0 || a.y >= s.p.height) return
      d.kind = 'note'
      d.local = a
      update({ playing: false, noteRect: undefined })
    } else if (mode === 'dropper') {
      const c = drawingRef.current!.getContext('2d')!
      const color = colorAt(c, pos.x * size.dpr, pos.y * size.dpr)
      brush({ color })
      tool(s.p.pixel ? 'pixel' : 'brush')
      notify('已吸取 ' + color)
      return
    } else {
      if (!canChange()) return
      update({ playing: false })
      if (generatedCells(l, s.p) && !['move', 'pin', 'anchor', 'blink'].includes(mode) && !raw) {
        notify('这个图层由演出控制。按 F3 修改，或另建绘图层。')
        return
      }
      if (l.locked || !l.visible) {
        notify(l.locked ? '先在图层栏解锁这一层' : '请先显示当前图层')
        return
      }
      if (!s.loaded || Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-17) {
        notify('图层缩放为 0，请先调整缩放')
        return
      }
      if (mode === 'move') {
        const parent = s.p.layers.find((x) => x.id === l.parent)
        d.m = parent ? mul(mat, transform(parent, s.p, s.time)) : mat
        d.at = { x: value(l.x, s.time, s.p), y: value(l.y, s.time, s.p) }
      } else if (
        l.image &&
        (mode === 'pixel' ||
          mode === 'bucket' ||
          mode === 'marquee' ||
          (mode === 'erase' && (s.p.pixel || l.pixel || s.bitmapMode)))
      ) {
        const work = new BitmapEdit(s.p, l, s.time, s.brush.color)
        const cell = work.cell(local)
        if (!work.inside(cell)) {
          notify('请在当前图块虚线框内落笔，或先选择对应图层')
          return
        }
        d.bitmap = work
        d.prev = cell
        d.at = cell
        if (mode === 'marquee') {
          const r = s.selection
          if (
            !e.altKey &&
            r &&
            r.layer === l.id &&
            r.tile === work.tile &&
            near(r.time, s.time) &&
            within(r.rect, cell)
          ) {
            d.kind = 'slide'
            d.initial = r.rect
            d.picked = r.rect
          } else {
            d.kind = 'marquee'
            d.picked = region(cell, cell, work.w, work.h)
            update({ selection: undefined })
          }
        } else {
          d.kind = 'paint'
          if (mode === 'bucket') work.flood(cell)
          else work.line(cell, cell, s.nib, mode === 'erase')
        }
      } else if (mode === 'bucket' || mode === 'marquee') {
        notify('请选择一个位图图层')
        return
      } else if (drawing.includes(mode)) {
        d.kind = 'stroke'
        d.input = [{ ...local, pressure: e.pointerType === 'pen' ? e.pressure : 0.5 }]
        draft.current = drawStroke(d.input, mode as BrushKind, s.brush)
      } else if (isPin(mode)) {
        const q = selectedPin(s)
        const hit = l.pins.find((q) => distance(pos, pinLocation(l, s.p, s.time, m, q.id)) <= 10)
        let axis: 'x' | 'y' | undefined
        if (q) {
          const a = normalize(pinLocation(l, s.p, s.time, m, q.id), m),
            r = (q.angle * Math.PI) / 180
          if (distance(point(m, a.x + q.rx * Math.cos(r), a.y + q.rx * Math.sin(r)), pos) < 10) axis = 'x'
          if (distance(point(m, a.x - q.ry * Math.sin(r), a.y + q.ry * Math.cos(r)), pos) < 10) axis = 'y'
        }
        if (axis && q) {
          d.kind = 'radius'
          d.pin = q.id
          d.axis = axis
          d.at = normalize(pinLocation(l, s.p, s.time, m, q.id), m)
        } else if (hit) {
          d.pin = hit.id
          selectLayer(l.id, hit.id)
          d.kind = e.altKey || hit.kind !== 'warp' ? 'reposition' : 'warp'
          d.at =
            d.kind === 'warp'
              ? { x: value(hit.dx, s.time, s.p), y: value(hit.dy, s.time, s.p) }
              : { x: hit.x, y: hit.y }
        } else d.kind = 'create'
      } else if (mode === 'pen') {
        const pts = knots.current
        if (pts.length >= 2 && distance(toView(l, s.p, s.time, m, pts[0]), pos) < 10) {
          finishPen(true)
          return
        }
        if (e.detail > 1 && pts.length >= 2) {
          finishPen()
          return
        }
        pts.push({ ...local, hx: 0, hy: 0 })
        d.kind = 'pen'
        draft.current = pathPen(pts, s.brush, false)
        setNKnots(pts.length)
      } else if (mode === 'node') {
        const paths = localPaths(l, s.p, s.time)
        const path = paths[s.shape],
          hs = path ? handles(path.d) : []
        const index = hs.findIndex((h) => distance(toView(l, s.p, s.time, m, h), pos) <= 8)
        if (index >= 0) {
          d.d = path.d
          d.handle = hs[index]
          d.kind = 'node'
          update({ node: index })
        } else {
          const i = hitPath(
            drawingRef.current!.getContext('2d')!,
            paths,
            local,
            5 / (Math.hypot(m[0], m[1]) || 1),
          )
          update({ shape: i, node: -1 })
          if (i < 0) {
            if (!paths.length) notify('这一格没有矢量路径，试试钢笔或画笔')
            return
          }
          d.kind = 'path'
          d.d = paths[i].d
          d.grad = paths[i].gradient
        }
      }
    }
    drag.current = d
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    beginGroup()
    if (d.kind === 'stroke' || d.kind === 'pen' || d.kind === 'paint') redraw()
    else overpaint()
  }
  function move(e: PE<HTMLCanvasElement>) {
    const pos = coord(e),
      d = drag.current,
      s = get(),
      l = selectedLayer(s),
      a = normalize(pos, read())
    hover.current = pos
    if (cursorLabel.current) cursorLabel.current.textContent = `X ${fmt(a.x, 3)}   Y ${fmt(a.y, 3)}`
    if (!d) {
      overpaint()
      return
    }
    d.end = pos
    let dx = pos.x - d.start.x,
      dy = pos.y - d.start.y
    if (!d.moved && dx === 0 && dy === 0) return
    d.moved = true
    if (e.shiftKey && ['move', 'warp', 'reposition', 'path', 'node'].includes(d.kind)) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0
      else dx = 0
    }
    const delta = vector(inverse(d.m), dx, dy)
    const snap = (n: number) => (s.p.pixel ? Math.round(n) : n)
    const x = snap(delta.x + d.at.x),
      y = snap(delta.y + d.at.y)
    if (d.bitmap) {
      const work = d.bitmap,
        cell = work.cell(localPoint(l, s.p, s.time, d.m, pos))
      if (d.kind === 'paint' && s.tool !== 'bucket') work.line(d.prev!, cell, s.nib, s.tool === 'erase')
      if (d.kind === 'marquee') d.picked = region(d.at, cell, work.w, work.h)
      if (d.kind === 'slide') d.picked = work.move(d.initial!, cell.x - d.at.x, cell.y - d.at.y)
      d.prev = cell
      redraw()
      return
    }
    if (d.kind === 'pan') {
      update({ view: { ...d.view, x: d.view.x + dx, y: d.view.y + dy } })
    } else if (d.kind === 'move') {
      edit(
        '移动图层',
        (p, l) => {
          setValue(l.x, s.time, x, p, s.autoKey, s.interpolation)
          setValue(l.y, s.time, y, p, s.autoKey, s.interpolation)
        },
        { channel: Math.abs(dx) > Math.abs(dy) ? 'x' : 'y' },
      )
    } else if (d.kind === 'reposition' || d.kind === 'warp' || d.kind === 'radius') {
      edit('调整控制点', (p, l) => {
        const q = l.pins.find((i) => i.id === d.pin)!
        if (d.kind === 'warp') {
          setValue(q.dx, s.time, x, p, s.autoKey, s.interpolation)
          setValue(q.dy, s.time, y, p, s.autoKey, s.interpolation)
        } else if (d.kind === 'radius') {
          const r = distance(normalize(pos, d.m), d.at)
          q[d.axis === 'x' ? 'rx' : 'ry'] = Math.max(0.000001, r)
        } else {
          q.x = x
          q.y = y
        }
      })
    } else if (d.kind === 'path' || d.kind === 'node') {
      const h = d.handle
      edit('编辑矢量路径', (_p, l) => {
        const shape = editCel(l, _p, s.time).paths[s.shape]
        if (!shape) return
        shape.d = h ? updateHandle(d.d!, h, h.x + delta.x, h.y + delta.y) : shiftPath(d.d!, delta.x, delta.y)
        if (!h && d.grad) {
          const { from, to } = d.grad
          shape.gradient = {
            ...d.grad,
            from: [from[0] + delta.x, from[1] + delta.y],
            to: [to[0] + delta.x, to[1] + delta.y],
          }
        }
      })
    } else if (d.kind === 'pen') {
      const knot = knots.current.at(-1)!
      if (!knot) return
      knot.hx = delta.x
      knot.hy = delta.y
      draft.current = pathPen(knots.current, s.brush, false)
      redraw()
    } else if (d.kind === 'stroke' && d.input) {
      const events = e.nativeEvent.getCoalescedEvents?.() ?? []
      const bounds = e.currentTarget.getBoundingClientRect()
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const local = localPoint(l, s.p, s.time, d.m, {
          x: ev.clientX - bounds.left,
          y: ev.clientY - bounds.top,
        })
        if (e.shiftKey && ['box', 'oval'].includes(s.tool)) {
          const side = Math.max(Math.abs(local.x - d.local.x), Math.abs(local.y - d.local.y))
          local.x = d.local.x + (local.x >= d.local.x ? side : -side)
          local.y = d.local.y + (local.y >= d.local.y ? side : -side)
        }
        if (distance(local, d.input.at(-1)!) * Math.hypot(d.m[0], d.m[1]) < 0.3) continue
        d.input.push({ ...local, pressure: ev.pointerType === 'pen' ? ev.pressure : 0.5 })
      }
      draft.current = drawStroke(d.input, s.tool as BrushKind, s.brush)
      redraw()
    } else overpaint()
  }
  function up(e: PE<HTMLCanvasElement>, cancel = false) {
    const d = drag.current
    if (!d) return
    const s = get(),
      l = selectedLayer(s)
    if (!cancel) {
      if (d.kind === 'note') {
        const b = normalize(coord(e), read())
        const hit = (n: NonNullable<Project['notes']>[number]) =>
          n.clip === current(s.p).action.id && covers(n, s.time) && within(n.rect, b)
        const old = s.p.notes?.find((n) => n.id === s.noteId && hit(n)) ?? s.p.notes?.findLast(hit)
        if (distance(d.start, coord(e)) < 3 && old) update({ noteId: old.id, modal: 'seeNote' })
        else {
          const r =
            distance(d.start, coord(e)) < 3
              ? region({ x: b.x - 16, y: b.y - 16 }, { x: b.x + 16, y: b.y + 16 }, s.p.width, s.p.height)
              : region(d.local, b, s.p.width, s.p.height)
          update({ noteRect: r, modal: 'newNote' })
        }
      }
      if (d.bitmap) {
        const work = d.bitmap
        // Pointer-up is the authoritative drop location, even when movement
        // events were coalesced during a large redraw.
        const released = work.cell(localPoint(l, s.p, s.time, d.m, coord(e)))
        if (d.kind === 'slide') d.picked = work.move(d.initial!, released.x - d.at.x, released.y - d.at.y)
        if (d.kind === 'marquee') d.picked = region(d.at, released, work.w, work.h)
        if (d.kind === 'paint' && s.tool !== 'bucket' && work.inside(released))
          work.line(d.prev!, released, s.nib, s.tool === 'erase')
        if (work.changed)
          edit(
            d.kind === 'slide'
              ? '挪动图块选区'
              : s.tool === 'bucket'
                ? '填充图块'
                : s.tool === 'erase'
                  ? '擦除原图像素'
                  : '修改原图像素',
            (p) => work.commit(p),
          )
        if (d.picked) update({ selection: { layer: l.id, time: s.time, tile: work.tile, rect: d.picked } })
      }
      if (d.kind === 'stroke' && draft.current) commitPath(draft.current)
      if (d.kind === 'create') {
        const a = d.local,
          b = localPoint(l, s.p, s.time, d.m, coord(e))
        const r = distance(a, b),
          blink = s.tool === 'blink',
          dragged = distance(d.start, coord(e)) > 5
        const k = Math.min(s.p.width, s.p.height)
        const rx = dragged ? (blink ? Math.max(0.001, Math.abs(b.x - a.x) / 2) : r) : k * (blink ? 0.056 : 0.16)
        const ry = blink ? (dragged ? Math.max(0.001, Math.abs(b.y - a.y) / 2) : rx * 0.77) : rx
        const kind = blink ? 'blink' : s.tool === 'anchor' ? 'anchor' : 'warp'
        const q = makePin(kind, blink ? (a.x + b.x) / 2 : a.x, blink ? (a.y + b.y) / 2 : a.y, rx, ry)
        q.name += ' ' + (l.pins.filter((i) => i.kind === kind).length + 1)
        try {
          if (blink) {
            setBlinkInk(s.p, l.id, q, s.time)
            q.flip = q.x > s.p.width / 2
            preset(s.p, l, q, 'blink')
          }
          edit(
            '添加' + q.name,
            (_p, l) => {
              l.pins.push(q)
            },
            { pinId: q.id, channel: blink ? 'close' : 'dx' },
          )
          if (blink) notify('已生成眨眼 · 可调整肤色、角度和范围')
        } catch (e) {
          problem(e)
        }
      }
    }
    if (d.kind !== 'pen') draft.current = undefined
    drag.current = undefined
    setDragging(false)
    endGroup()
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    redraw()
  }
  const backdrop: CSSProperties = {
    left: view[4],
    top: view[5],
    width: p.width * view[0],
    height: p.height * view[0],
  }
  const dims = {
    width: Math.max(1, Math.round(size.w * size.dpr)),
    height: Math.max(1, Math.round(size.h * size.dpr)),
  }
  return (
    <main
      className={'stage ' + (over ? 'dropping' : '')}
      ref={host}
      aria-label="动画画布"
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const f = e.dataTransfer.files[0]
        if (f) void loadFile(f)
      }}
    >
      <div className="canvasBack checker" style={backdrop} />
      <canvas ref={drawingRef} className="viewport" {...dims} aria-label={p.name + ' 动画画面'} />
      <canvas
        ref={overlay}
        className={
          'viewport overlay ' +
          mode +
          (dragging ? ' dragging' : '') +
          (silhouette && p.pixel ? ' silhouette' : '')
        }
        {...dims}
        aria-label="绘制和变形"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={(e) => up(e)}
        onPointerCancel={(e) => up(e, true)}
        onPointerLeave={() => {
          hover.current = undefined
          if (!drag.current) overpaint()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (knots.current.length) finishPen()
        }}
      />
      <FrameMeter scene={p} playing={playing} time={time} />
      {issue && (
        <span role="alert" className="pHint error">
          {issue}
        </span>
      )}
      {hud && (
        <>
          <div className="palette" role="group" aria-label="工具">
            {(p.pixel && !['node', 'pen', 'brush', 'box', 'line', 'oval'].includes(mode) ? pxTools : tools).map(
              ([id, name, Icon], i) => (
                <div key={id} className={i === 2 || id === 'pin' || i === 13 ? 'toolBreak' : ''}>
                  <Btn icon active={mode === id} title={name} onClick={() => tool(id)}>
                    <Icon size={18} />
                  </Btn>
                </div>
              ),
            )}
          </div>
          <div className="metaCanvas">
            <span>
              {p.width} × {p.height}
            </span>
            {p.production && <span>{!authored ? '合成画面' : '原画编辑 · 播放看合成'}</span>}
            <span ref={cursorLabel} />
          </div>
          {hints[mode] && !playing && (
            <div className="hint">
              {hints[mode]}
              {mode === 'pen' && nKnots >= 2 && <Btn onClick={() => finishPen()}>完成</Btn>}
            </div>
          )}
          <div className="zoomBar">
            {live && !solo && !silhouette && (
              <PreviewButton scene={p} time={time} playing={playing} start={play} icon />
            )}
            {live && !playing && mode !== 'note' && (
              <Btn active={raw} title="临时隐藏演出与合成，编辑底稿" onClick={() => setRaw((v) => !v)}>
                底稿
              </Btn>
            )}
            <Btn icon active={grid} title="网格  G" onClick={() => update({ grid: !grid })}>
              <Grid2X2 />
            </Btn>
            <Btn icon active={solo} title="单独预览当前层" onClick={() => update({ solo: !solo })}>
              <Focus />
            </Btn>
            <Separator />
            <Btn icon title="缩小  −" onClick={() => zoom(0.8)}>
              <Minus />
            </Btn>
            <Num
              label="画布缩放百分比"
              className="zoomNumber"
              suffix="%"
              min={1e-7}
              max={1e8}
              step={5}
              digits={view[0] < 0.1 ? 3 : 1}
              value={view[0] * 100}
              onChange={(v) => zoom(v / (view[0] * 100))}
            />
            <Btn icon title="放大  +" onClick={() => zoom(1.25)}>
              <Plus />
            </Btn>
            <Btn icon title="适应画布  0" onClick={() => update({ view: fitView })}>
              <Scan />
            </Btn>
            <Separator />
            <Btn icon title="专注预览  Tab" onClick={() => update({ hud: false })}>
              <Maximize2 />
            </Btn>
          </div>
        </>
      )}
      {!hud && (
        <Btn icon title="退出专注预览  Tab" className="exitFocus" onClick={() => update({ hud: true })}>
          <Minimize2 />
        </Btn>
      )}
      {over && (
        <div className="dropLabel">
          <MoveHorizontal />
          松开以导入图片或工程
        </div>
      )}
    </main>
  )
}
function toView(l: Layer, p: Project, t: number, m: Matrix, a: Point) {
  const q = warp(fields(l, p, t), a.x, a.y)
  return point(m, q.x, q.y)
}
