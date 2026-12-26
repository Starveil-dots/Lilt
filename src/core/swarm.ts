import { type Layer, type Project, type Clip, uid, validParent } from './model'
import { actions, clipProject, current, layerBy } from './clips'
import { appendColors } from './pixel'
import { type Target, type Plan } from './plan'
import { type Drawing, beginDrawing, drawingEnd, extendDrawing } from './drawing'

// An edit is always based on an immutable editor snapshot. Object identity is
// the inexpensive change detector: the editor and its history use Immer.
export type Base = { p: Project; revision: number; documentId: string; focus: Target }
export type Assignment = {
  agent?: string
  owner?: string
  action?: string
  layers?: string[]
  time?: number
  title?: string
  stack?: number
  model?: boolean
}
export type Claim = { clip: string; layer: string; name: string }
export type Work = {
  id: string
  sequence: number
  agent: string
  owner?: string
  model: boolean
  named: boolean
  baseRevision: number
  documentId: string
  action: string
  reserved: Claim[]
  locks: Claim[]
  stack?: number
  drawing: Drawing
  updated: number
  result?: number
  conflict?: string
}
export const leaseMs = 10 * 60 * 1000
export const working = (w: Work) => w.drawing.live
export const slot = (clip: string, layer: string) => clip + '/' + layer
const key = (c: Claim) => slot(c.clip, c.layer)
const claim = (clip: string, l: Layer): Claim => ({ clip, layer: l.id, name: l.name })
export class Clash extends Error {}
const conflict = (msg: string): never => {
  throw new Clash(msg + '。请读取最新状态后重新提交')
}
// Break stack ties by start order rather than network/commit order. This is
// session metadata, not a field in saved artwork.
let sequence = 0
const rank = new WeakMap<Layer, { depth: number; seq: number }>()

export function beginWork(base: Base, opts: Assignment, now = Date.now()): Work {
  const p = clipProject(base.p, opts.action)
  const clip = current(p).action.id
  const list = [...new Set(opts.layers)].map((ref) => {
    const l = layerBy(p, ref)
    if (l.locked) throw Error('图层已锁定：' + l.name)
    return claim(clip, l)
  })
  const selected =
    list[0]?.layer ??
    (p.layers.some((l) => l.id === base.focus.selected) ? base.focus.selected : p.layers[0].id)
  const time = opts.time ?? Math.min(base.focus.time, p.frames - 1)
  if (!Number.isFinite(time) || time < 0 || time >= p.frames) throw Error('起始帧超出动作范围')
  const focus = { selected, time, pinId: selected === base.focus.selected ? base.focus.pinId : undefined }
  const drawing = beginDrawing(p, focus, opts.title)
  // The public task id is intentionally different from the private stroke handle.
  drawing.id = crypto.randomUUID()
  const id = uid()
  return {
    id,
    sequence: ++sequence,
    agent: opts.agent || 'AI · ' + id.slice(0, 4).toUpperCase(),
    owner: opts.owner,
    named: !!opts.agent,
    model: !!opts.model,
    action: clip,
    baseRevision: base.revision,
    documentId: base.documentId,
    reserved: list,
    locks: list,
    stack: opts.stack,
    drawing,
    updated: now,
  }
}
const indexClips = (p: Project) => new Map(actions(p).map((c) => [c.action.id, c]))
const layerIndex = (clip: Clip) => new Map(clip.layers.map((l) => [l.id, l]))
function changes(w: Work): Claim[] {
  const { before, steps } = w.drawing
  const old = indexClips(before.p),
    next = drawingEnd(w.drawing).p
  const taken = new Map(w.reserved.map((c) => [key(c), c]))
  function add(c: Claim) {
    taken.set(key(c), c)
  }
  for (const c of actions(next)) {
    const id = c.action.id,
      was = old.get(id)!
    const prior = layerIndex(was)
    for (const l of c.layers) {
      const asset = l.image?.asset
      if (prior.get(l.id) !== l || (asset && before.p.tileNames?.[asset] !== next.tileNames?.[asset]))
        add(claim(id, l))
    }
  }
  // An idempotent write still targets its layer. Without this, an old 'reset X
  // to zero' would misleadingly report success after somebody else changed X.
  for (const step of steps) {
    const op = step.op
    if (op.op === 'stage') add({ clip: '*', layer: '*', name: '工程设置' })
    else if (op.op === 'marker') add({ clip: w.action, layer: '@markers', name: '时间标记' })
    else if (op.op === 'bind') for (const ref of op.layers) add(claim(w.action, layerBy(step.p, ref)))
    else if (op.op !== 'expression') add(claim(w.action, layerBy(step.p, step.selected)))
  }
  return [...taken.values()]
}
export function extendWork(w: Work, plan: Plan, now = Date.now()): Work {
  const next = { ...w, drawing: extendDrawing(w.drawing, plan), updated: now }
  next.locks = changes(next)
  return next
}
export function assertAvailable(next: Work, team: Work[]) {
  const keys = new Set(next.locks.map(key))
  const whole = keys.has('*/*')
  for (const w of team) {
    if (w.id === next.id || !working(w)) continue
    if (next.named && w.agent === next.agent)
      throw new Clash('「' + w.agent + '」已有进行中的任务，请使用不同成员名或继续原任务')
    const held = w.locks.find((c) => whole || c.layer === '*' || keys.has(key(c)))
    if (held) throw new Clash('「' + held.name + '」已由 ' + w.agent + ' 占用，请换层或等待释放')
  }
}
function checkScope(w: Work) {
  if (!w.reserved.length) return
  const ids = new Set(w.reserved.map((c) => c.layer))
  const base = w.drawing.before.p
  for (const step of w.drawing.steps) {
    const { op, p } = step
    if (op.op === 'stage' || op.op === 'marker') throw Error('限定图层的任务不能改工程设置或时间标记')
    const refs =
      op.op === 'bind' ? op.layers.map((r) => layerBy(p, r).id) : op.op === 'expression' ? [] : [step.selected]
    for (const ref of refs)
      if (!ids.has(ref) && base.layers.some((l) => l.id === ref))
        throw Error('超出分工：' + layerBy(p, ref).name + ' 不属于本次任务')
  }
  // Expressions can affect several existing layers. A sheet write can also
  // update other references to that same sheet; those are locked as a unit.
  const sheets = new Set(w.reserved.map((c) => layerBy(base, c.layer).image?.asset).filter(Boolean))
  for (const c of w.locks) {
    if (c.clip !== w.action || ids.has(c.layer)) continue
    const old = base.layers.find((l) => l.id === c.layer)
    if (!old) continue
    const next = layerBy(drawingEnd(w.drawing).p, c.layer)
    const linkedOnly =
      old.image &&
      sheets.has(old.image.asset) &&
      Object.keys(old).every((k) => k === 'image' || old[k as keyof Layer] === next[k as keyof Layer])
    if (!linkedOnly) throw Error('超出分工：' + c.name + ' 也会被修改')
  }
}

function patchMap<T>(
  base: Record<string, T> = {},
  local: Record<string, T> = {},
  head: Record<string, T> = {},
) {
  const next = { ...head }
  for (const id of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (base[id] === local[id]) continue
    if (base[id] !== head[id]) conflict('共享图块或名称已改变')
    if (Object.hasOwn(local, id)) next[id] = local[id]
    else delete next[id]
  }
  return next
}
function checkPalette(base: Project, local: Project, head: Project) {
  if (base.pixel === head.pixel) return local.pixel
  const a = base.pixel,
    b = head.pixel
  if (
    !a ||
    !b ||
    a.active !== b.active ||
    a.locked !== b.locked ||
    a.variants.length !== b.variants.length ||
    !a.colors.every((v, i) => v === b.colors[i]) ||
    a.variants.some(
      (v, i) => v.name !== b.variants[i].name || !v.colors.every((x, j) => x === b.variants[i].colors[j]),
    )
  )
    return conflict('色表已改变')
  const result = structuredClone(b)
  if (local.pixel !== a && local.pixel) appendColors(result, local.pixel.colors.slice(a.colors.length))
  return result
}
function noteChange(base: Project, head: Project, locks: Set<string>) {
  if (base.notes === head.notes) return
  const previous = new Map(base.notes?.map((n) => [n.id, n]))
  const relevant = (n: NonNullable<Project['notes']>[number]) => locks.has(slot(n.clip, n.layer))
  for (const n of head.notes ?? []) {
    if (previous.get(n.id) !== n && relevant(n)) conflict('目标图层的批注已改变')
    previous.delete(n.id)
  }
  if ([...previous.values()].some(relevant)) conflict('目标图层的批注已删除')
}
function checkInputs(w: Work, base: Project, head: Project) {
  const prior = layerIndex(current(base)),
    now = layerIndex(current(head))
  for (const { op, selected } of w.drawing.steps) {
    if (op.op === 'expression') {
      const exp = base.expressions?.find((e) => e.name === op.name)
      if (base.expressions !== head.expressions || (exp?.head && prior.get(exp.head) !== now.get(exp.head)))
        conflict('表情或参考头部已改变')
    }
    if (op.op === 'bind' && op.parent) {
      const parent = base.layers.find((l) => l.id === op.parent || l.name === op.parent)
      if (parent && now.get(parent.id) !== parent) conflict('绑定所用的父层已改变')
    }
    if (op.op === 'bitmap' && op.space !== 'tile') {
      // Canvas points were converted to tile coordinates through this chain.
      let parent = prior.get(selected)?.parent
      while (parent) {
        if (prior.get(parent) !== now.get(parent)) conflict('画布落点依赖的父层已改变')
        parent = prior.get(parent)?.parent
      }
    }
  }
}

// Three-way merge: install exactly the immutable layers that changed on the
// private canvas. No re-execution, no second generation of ids or PNG sheets.
export function mergeWork(head: Project, revision: number, w: Work): Project {
  const base = w.drawing.before.p,
    local = drawingEnd(w.drawing).p
  checkScope(w)
  if (w.locks.some((c) => c.layer === '*')) {
    if (revision !== w.baseRevision) conflict('工程设置需要独占当前版本')
    return clipProject(local, current(head).action.id)
  }
  const was = indexClips(base),
    updated = indexClips(local),
    live = indexClips(head)
  const active = live.get(w.action)
  if (
    !active ||
    head.width !== base.width ||
    head.height !== base.height ||
    active.frames !== base.frames ||
    active.fps !== base.fps ||
    active.loop !== base.loop
  )
    return conflict('动作或画布尺寸、时长已改变')
  const locks = new Set(w.locks.map(key))
  noteChange(base, head, locks)
  if (revision !== w.baseRevision) checkInputs(w, base, clipProject(head, w.action))
  const merged = new Map<string, Layer[]>()
  const affected = new Set(w.locks.map((c) => c.clip))
  for (const clip of affected) {
    const original = was.get(clip),
      draft = updated.get(clip),
      dest = live.get(clip)
    if (!original || !draft || !dest) return conflict('动作已删除')
    const before = layerIndex(original),
      latest = layerIndex(dest)
    const layers = dest.layers.slice()
    for (const l of draft.layers) {
      if (!locks.has(slot(clip, l.id))) continue
      const previous = before.get(l.id)
      if (previous !== latest.get(l.id)) conflict('「' + l.name + '」已被修改或删除')
      if (l === previous) continue
      if (previous) {
        layers[layers.indexOf(previous)] = l
        const depth = rank.get(previous)
        if (depth !== undefined) rank.set(l, depth)
      } else {
        const z = w.stack ?? 0
        rank.set(l, { depth: z, seq: w.sequence })
        const i = layers.findIndex((v) => {
          const placed = rank.get(v),
            depth = placed?.depth ?? 0
          return depth > z || (depth === z && (placed?.seq ?? 0) > w.sequence)
        })
        layers.splice(i < 0 ? layers.length : i, 0, l)
      }
    }
    if (layers.some((l) => !validParent({ layers }, l.id, l.parent))) conflict('合并会造成父层缺失或循环')
    if (layers.length !== dest.layers.length || layers.some((l, i) => l !== dest.layers[i]))
      merged.set(clip, layers)
  }
  const markers = local.markers !== base.markers
  if (markers && active.markers !== base.markers) conflict('时间标记已改变')
  const patch = <T extends Project | Clip>(c: T, id: string): T => {
    const layers = merged.get(id)
    const mark = markers && id === w.action
    return !layers && !mark
      ? c
      : { ...c, layers: layers ?? c.layers, ...(mark ? { markers: local.markers } : {}) }
  }
  if (local === base) return head
  const out = { ...patch(head, current(head).action.id) }
  if (head.clips) out.clips = head.clips.map((c) => patch(c, c.action.id))
  if (local.version === 2 && out.version === 1) out.version = 2
  if (base.assets !== local.assets) {
    out.assets = patchMap(base.assets, local.assets, head.assets)
    for (const c of actions(out))
      for (const l of c.layers)
        if (l.image && !Object.hasOwn(out.assets, l.image.asset)) conflict('原画出现新的共享引用')
    out.pixel = checkPalette(base, local, head)
  }
  if (base.tileNames !== local.tileNames)
    out.tileNames = patchMap(base.tileNames, local.tileNames, head.tileNames)
  return out
}
export function combined(p: Project, revision: number, team: Work[]) {
  return team.filter(working).reduce((out, w) => mergeWork(out, revision, w), p)
}
export function stopped(w: Work, reason: string): Work {
  return { ...w, conflict: reason, drawing: { ...w.drawing, live: false } }
}
export function publicWork(w: Work) {
  return {
    id: w.id,
    agent: w.agent,
    title: w.drawing.title,
    action: w.action,
    baseRevision: w.baseRevision,
    status: w.conflict ? 'conflict' : working(w) ? 'live' : 'committed',
    layers: w.locks,
    steps: w.drawing.count,
    operations: w.drawing.steps.length,
    revision: w.result,
    reason: w.conflict,
    expiresAt: working(w) ? w.updated + leaseMs : undefined,
  }
}
