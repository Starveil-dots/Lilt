import { evaluate } from './production/evaluate'
import { projected } from './motion'
import { looks } from './production/look'
import { grids } from './production/rigmesh'
import { finishes } from './ink/grade'
import { activeCell, clamp, uid, type Project } from './model'
import { type DrawingNotice, type Op, type Plan, type Target, applyPlan, bitmapStroke } from './plan'
import { dropImages } from './images'
import type { BitmapEdit } from './pixel'

type Moment = Target & { p: Project }
type Step = Moment & { notices?: DrawingNotice[]; op: Op; start: number; count: number }
export type Drawing = {
  id: string
  fromFile?: boolean
  title: string
  before: Moment
  steps: Step[]
  count: number
  live: boolean
}

export function beginDrawing(p: Project, focus: Target, title?: string): Drawing {
  return { id: uid(), title: title || 'AI 画稿', before: { p, ...focus }, steps: [], count: 0, live: true }
}
export function drawingEnd(d: Drawing): Moment {
  return d.steps.at(-1) ?? d.before
}
// An external artist may send a whole .lilt instead of individual operations.
// Inspect the *stored* shapes directly. This is neither an edit nor a claim
// about when the artist made each stroke. Bitmaps remain as the underlay.
function displayCopy(layer: Project['layers'][number], cells: Project['layers'][number]['cells']) {
  const next = { ...layer, cells }
  if (projected.has(layer)) projected.set(next, projected.get(layer)!)
  if (looks.has(layer)) looks.set(next, looks.get(layer)!)
  if (grids.has(layer)) grids.set(next, grids.get(layer)!)
  if (finishes.has(layer)) finishes.set(next, finishes.get(layer)!)
  return next
}
export function fileDrawing(p: Project, focus: Target): Drawing | undefined {
  const { time } = focus
  const live = !!p.production?.flat && p.layers.some((l) => l.live)
  // Replay an evaluated display list, not a second evaluation of the
  // program. A partial prefix must stay partial for the whole inspection.
  if (live) p = { ...evaluate(p, time).p, production: undefined }
  const layers = p.layers.map((l) => {
    const c = activeCell(l, time)
    return !l.visible || !c.paths.length
      ? l
      : displayCopy(
          l,
          l.cells.map((v) => (v === c ? { ...c, paths: [] } : v)),
        )
  })
  if (layers.every((l, i) => l === p.layers[i])) return
  const d = beginDrawing(
    { ...p, layers: layers.slice() },
    focus,
    live ? '演出回放 · 第 ' + time + ' 帧的出笔顺序' : '按工程里的路径顺序回看 · 不代表原始作画时间',
  )
  d.live = false
  d.fromFile = true
  for (const [i, l] of p.layers.entries()) {
    if (layers[i] === l) continue
    layers[i] = l
    const paths = activeCell(l, time).paths
    d.steps.push({
      p: { ...p, layers: layers.slice() },
      time,
      selected: l.id,
      start: d.count,
      count: paths.length,
      op: { op: 'draw', layer: l.id, frame: time, paths },
    })
    d.count += paths.length
  }
  d.steps.at(-1)!.p = p
  return d
}
function pieces(op: Op) {
  if (op.op === 'layer' || op.op === 'draw') return op.paths?.length || 1
  if (op.op === 'bitmap' && (op.mode === 'pen' || op.mode === 'erase')) return op.points?.length || 1
  if (op.op === 'pixels') return op.rows.length
  return 1
}
// Bitmap edits allocate new sheets. Don't keep discarded or superseded sheets
// alive in the shared image cache. The original and committed sheets belong to history.
export function releaseDrawing(d: Drawing, committed: boolean) {
  const retained = committed ? drawingEnd(d).p.assets : d.before.p.assets
  for (const s of d.steps) {
    if (s.op.op !== 'bitmap') continue
    const id = s.p.layers.find((l) => l.id === s.selected)?.image?.asset
    if (id && !(id in d.before.p.assets) && !(id in retained)) dropImages([id])
  }
}

// A position in the viewer is not an edit. Each validated operation executes once
// against the previous immutable project. Only the completed batch enters undo.
export function extendDrawing(input: Drawing, plan: Plan): Drawing {
  const d = { ...input, steps: input.steps.slice(), title: plan.title || input.title }
  try {
    for (const op of plan.operations) {
      const prev = drawingEnd(d)
      const next = applyPlan(
        prev.p,
        { selected: prev.selected, pinId: prev.pinId, time: d.before.time },
        { operations: [op] },
        d.steps.length,
      )
      const time = ('frame' in op ? op.frame : undefined) ?? d.before.time
      const count = pieces(op)
      d.steps.push({
        op,
        p: next.p,
        notices: next.notices,
        selected: next.selected,
        pinId: next.pinId,
        time: clamp(time, 0, next.p.frames - 0.000001),
        start: d.count,
        count,
      })
      d.count += count
    }
    return d
  } catch (error) {
    releaseDrawing(d, false)
    throw error
  }
}

export type DrawingFrame = Moment & {
  step?: Step
  part: number
  bitmap?: BitmapEdit
}
export function drawingFrame(d: Drawing, position: number): DrawingFrame {
  if (position <= 0 || !d.steps.length) return { ...d.before, part: 0 }
  const at = clamp(Math.round(position), 1, d.count)
  const index = d.steps.findIndex((s) => s.start + s.count >= at)
  const step = d.steps[index]
  const part = at - step.start
  const { op, p, selected, time, pinId } = step
  const out: DrawingFrame = { p, selected, time, pinId, part, step }
  if (part === step.count) return out
  const prev = d.steps[index - 1] ?? d.before
  if (op.op === 'bitmap') {
    const l = prev.p.layers.find((l) => l.id === selected)!
    const b = bitmapStroke(prev.p, l, { ...op, points: op.points!.slice(0, part) })
    return { ...out, p: prev.p, bitmap: b.flush() }
  }
  if (op.op === 'pixels') {
    return {
      ...out,
      p: applyPlan(
        prev.p,
        { ...prev, time: d.before.time },
        { operations: [{ ...op, rows: op.rows.slice(0, part) }] },
      ).p,
    }
  }
  // A layer can contain thousands of paths. Keep one snapshot per instruction,
  // and expose only the requested prefix in an ephemeral view of its cel.
  const layers = p.layers.slice()
  const i = layers.findIndex((l) => l.id === selected)
  const l = layers[i]
  const cel = activeCell(l, time)
  const visible = cel.paths.slice(0, cel.paths.length - step.count + part)
  layers[i] = displayCopy(
    l,
    l.cells.map((c) => (c === cel ? { ...cel, paths: visible } : c)),
  )
  return { ...out, p: { ...p, layers } }
}
