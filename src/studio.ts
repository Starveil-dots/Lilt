import { create } from 'zustand'
import { produce } from 'immer'
import {
  type Project,
  type Rect,
  type Point,
  type Layer,
  type Pin,
  type Channel,
  type Ease,
  blank,
  layer,
  uid,
  clamp,
  lookup,
  near,
  labels,
  pruneAssets,
} from './core/model'
import { editCel } from './core/morph'
import { closeNote, writeNote } from './core/review'
import { type BrushKind, type Brush, basicBrush } from './core/art'
import { type Preset, preset, putKey, dropKey, value, setValue } from './core/motion'
import { type Plan, explain } from './core/plan'
import { type Drawing, beginDrawing, drawingEnd, extendDrawing, releaseDrawing } from './core/drawing'
import { releaseMaterials } from './core/production/media-state'
import { releaseUnused } from './core/images'
import { freeSounds } from './core/audio'
import { blankBitmap, outputColors } from './core/pixel'
import type { LiltAPI } from './desktop'
import type { Work } from './core/swarm'
import type { Receipt } from './core/production/revert'
import { validateProduction } from './core/production/edit'
import type { Scope } from './core/production/cuts'
import { clearPrograms } from './core/ink/program'
import { clearLiveArt } from './core/ink/live-art'
import { clearOutlines } from './core/ink/outline'
import { clearRims } from './core/ink/rim'
import { clearSources } from './core/production/external'
import { releaseOrigins } from './core/production/references'

export type Tool =
  | 'move'
  | 'hand'
  | 'node'
  | 'pen'
  | 'pin'
  | 'blink'
  | 'anchor'
  | 'dropper'
  | 'bucket'
  | 'marquee'
  | 'note'
  | BrushKind
export type Modal =
  | 'new'
  | 'settings'
  | 'export'
  | 'help'
  | 'ai'
  | 'import'
  | 'key'
  | 'file'
  | 'plan'
  | 'saveFirst'
  | 'chroma'
  | 'newNote'
  | 'seeNote'
  | 'compare'
  | 'parents'
  | 'clips'
  | 'faces'
  | 'palette'
  | 'qc'
  | 'audio'
  | 'preview1'
  | 'tilePicker'
export type View = { zoom: number; x: number; y: number }
type Focus = { selected: string; pinId?: string; time: number }
type Entry = Focus & { p: Project; label: string; records: Receipt[] }
type State = Focus & {
  p: Project
  desk?: boolean
  renderScope?: Scope & { time: number }
  records: Receipt[]
  deskPage?: 'history' | 'programs' | 'art' | 'cords' | 'lyrics' | 'score' | 'subs' | 'grade' | 'audit'
  team: Work[]
  primaryWork?: string
  watchId?: string
  documentOpen: boolean
  loaded: boolean
  revision: number
  documentId: string
  drawing?: Drawing
  watching: boolean
  background: boolean
  saved?: Project
  token?: string
  past: Entry[]
  future: Entry[]
  preview?: { before: Entry; title: string; noteId?: string }
  playing: boolean
  warming?: { scene: Project; percent: number }
  autoKey: boolean
  interpolation: Ease
  channel: Channel
  tool: Tool
  view: View
  grid: boolean
  onion: boolean
  solo: boolean
  shape: number
  node: number
  brush: Brush
  modal?: Modal
  selection?: { layer: string; tile: number; time: number; rect: Rect }
  noteRect?: Rect
  noteId?: string
  reviewNote?: string
  inspectPoint?: Point
  silhouette: boolean
  nib: number
  bitmapMode: boolean
  showMini: boolean
  file?: { src: string; name: string; id: string }
  vectorFile?: Project
  toast?: { msg: string; err: boolean; reveal?: boolean }
  info?: Awaited<ReturnType<LiltAPI['info']>>
  linked: boolean
  hud: boolean
  status: 'saving' | 'saved' | 'error' | 'init'
  busy: boolean
  progress?: string
  aiRunning: boolean
}
const initial = blank()
export type Studio = State
export const fitView = { zoom: 0, x: 0, y: 0 }
export const useStudio = create<State>(() => ({
  p: initial,
  records: [],
  team: [],
  documentOpen: false,
  loaded: false,
  revision: 0,
  documentId: uid(),
  watching: false,
  background: false,
  past: [],
  future: [],
  time: 0,
  selected: initial.layers[0].id,
  playing: false,
  autoKey: true,
  interpolation: 'hold',
  channel: 'x',
  tool: 'move',
  view: fitView,
  grid: false,
  onion: false,
  solo: false,
  brush: basicBrush,
  shape: -1,
  node: -1,
  linked: false,
  bitmapMode: false,
  silhouette: false,
  showMini: true,
  nib: 1,
  hud: true,
  status: 'init',
  busy: false,
  aiRunning: false,
}))
export const get = useStudio.getState
export const update = useStudio.setState
useStudio.subscribe((s, old) => {
  if (s.p !== old.p && (s.p.layers !== old.p.layers || s.p.clips !== old.p.clips)) releaseMaterials(old.p, s.p)
  if (old.drawing && old.drawing.id !== s.drawing?.id) {
    releaseDrawing(old.drawing, !old.drawing.live && !old.preview)
  }
  if (s.drawing?.live && s.p !== s.drawing.before.p) update({ drawing: undefined })
})
export const selectedLayer = (s: State) => s.p.layers.find((l) => l.id === s.selected) ?? s.p.layers[0]
export const selectedPin = (s: State) => selectedLayer(s).pins.find((q) => q.id === s.pinId)
export const target = (s: State): Focus => ({ selected: s.selected, pinId: s.pinId, time: s.time })
export const isDirty = () => get().saved !== get().p
export const lastTime = (p: Project) => Math.max(0, p.frames - 0.000001)
export const isDraw = (tool: Tool) =>
  ['brush', 'erase', 'line', 'box', 'oval', 'pixel', 'pen', 'dropper', 'node', 'bucket', 'marquee'].includes(
    tool,
  )
export const isPin = (tool: Tool) => ['pin', 'blink', 'anchor'].includes(tool)
let toastId = 0
export function notify(msg: string, err = false, reveal = false) {
  if (!msg) return
  const id = ++toastId
  update({ toast: { msg, err, reveal } })
  setTimeout(
    () => {
      if (id === toastId) update({ toast: undefined })
    },
    err || reveal ? 6500 : 2800,
  )
}
export function problem(e: unknown) {
  notify(explain(e).replace(/^Error invoking remote method '[^']+': Error: /, ''), true)
}
export function modal(modal?: Modal) {
  if (get().busy) return
  update({
    modal,
    reviewNote: undefined,
    playing: false,
    renderScope: get().desk ? get().renderScope : undefined,
    ...(!modal ? { noteRect: undefined } : {}),
  })
}
export function selectLayer(id: string, pinId?: string) {
  const l = get().p.layers.find((l) => l.id === id)
  if (!l) return
  const pin = l.pins.find((q) => q.id === pinId)
  update({
    selected: l.id,
    selection: undefined,
    inspectPoint: undefined,
    pinId,
    playing: false,
    channel: pin ? (pin.kind === 'blink' ? 'close' : 'dx') : 'x',
    shape: -1,
    node: -1,
  })
}
export function tool(tool: Tool) {
  const s = get(),
    pin = selectedPin(s)
  update({
    tool,
    bitmapMode: tool === 'erase' ? s.bitmapMode : ['pixel', 'bucket', 'marquee'].includes(tool),
    selection: undefined,
    inspectPoint: undefined,
    playing: false,
    node: -1,
    shape: tool === 'node' ? s.shape : -1,
    ...(isDraw(tool) ? { pinId: undefined, channel: 'x' as const } : {}),
    ...(isPin(tool) &&
    pin?.kind !== ({ pin: 'warp', anchor: 'anchor', blink: 'blink' } as Record<string, string>)[tool]
      ? { pinId: undefined, channel: 'x' as const }
      : {}),
  })
}
export function scrub(t: number) {
  if (!Number.isFinite(t)) return
  update({
    time: clamp(t, 0, lastTime(get().p)),
    playing: false,
    shape: -1,
    node: -1,
    selection: undefined,
    inspectPoint: undefined,
  })
}
export function step(n: number) {
  const { time, p } = get()
  scrub(clamp(Math.round(time) + n, 0, p.frames - 1))
}
export function play() {
  const { playing, p, time } = get()
  update({
    playing: !playing,
    shape: -1,
    node: -1,
    ...(!playing && !p.loop && time >= p.frames - 1 ? { time: 0 } : {}),
  })
}
export function install(p: Project, token?: string, autoplay = false, dirty = false) {
  const l = p.layers.find((l) => p.pixel && l.name === '头') ?? p.layers[0]
  group = undefined
  clearPrograms()
  clearLiveArt()
  clearOutlines()
  clearRims()
  update({
    p,
    saved: dirty ? undefined : p,
    documentId: uid(),
    drawing: undefined,
    desk: false,
    records: [],
    deskPage: undefined,
    renderScope: undefined,
    team: [],
    primaryWork: undefined,
    watchId: undefined,
    watching: false,
    bitmapMode: !!p.pixel,
    selection: undefined,
    noteRect: undefined,
    noteId: undefined,
    inspectPoint: undefined,
    silhouette: false,
    showMini: true,
    nib: 1,
    brush: p.pixel ? { ...basicBrush, color: outputColors(p.pixel)[0] } : basicBrush,
    selected: l.id,
    pinId: undefined,
    revision: get().revision + 1,
    shape: -1,
    node: -1,
    modal: undefined,
    tool: 'move',
    channel: 'x',
    time: 0,
    past: [],
    future: [],
    preview: undefined,
    playing: autoplay && !get().background,
    view: fitView,
    token,
    onion: false,
    solo: false,
    busy: false,
    documentOpen: true,
    loaded: true,
    hud: true,
    status: 'init',
    file: undefined,
    vectorFile: undefined,
  })
  releaseUnused(new Set(Object.keys(p.assets)))
  clearSources()
  releaseOrigins(p)
  freeSounds(p)
}
const entry = (s: State, label: string): Entry => ({ p: s.p, records: s.records, label, ...target(s) })
let group: { started: boolean } | undefined
export function beginGroup() {
  group = { started: false }
  update({ playing: false })
}
export function endGroup() {
  group = undefined
}
export const editingGesture = () => !!group?.started
export function canChange() {
  if (get().busy || get().preview) {
    notify('请先完成当前操作', true)
    return false
  }
  return true
}
export function replace(name: string, p: Project, extras: Partial<State> = {}) {
  const s = get()
  if (!canChange() || p === s.p) return false
  try {
    validateProduction(p)
  } catch (e) {
    problem(e)
    return false
  }
  const past = group?.started ? s.past : [...s.past, entry(s, name)]
  if (group) group.started = true
  update({
    p,
    documentOpen: true,
    past,
    future: [],
    revision: s.revision + 1,
    time: Math.min(s.time, lastTime(p)),
    playing: false,
    ...extras,
  })
  return true
}
export function edit(
  name: string,
  change: (p: Project, l: Layer, pin: Pin | undefined) => void,
  extras: Partial<State> = {},
  allowLocked = false,
) {
  const s = get()
  if (!allowLocked && selectedLayer(s).locked) {
    notify('请先解锁当前图层')
    return false
  }
  try {
    const next = produce(s.p, (p) => {
      const l = p.layers.find((l) => l.id === s.selected) ?? p.layers[0]
      change(
        p,
        l,
        l.pins.find((q) => q.id === s.pinId),
      )
    })
    return replace(name, next, extras)
  } catch (e) {
    problem(e)
    return false
  }
}
export function history(redo = false) {
  endGroup()
  if (!canChange()) return
  const s = get()
  const stack = redo ? s.future : s.past
  if (!stack.length) return
  const { label, ...state } = stack.at(-1)!
  const pin = state.p.layers.find((l) => l.id === state.selected)?.pins.find((q) => q.id === state.pinId)
  update({
    ...state,
    selection: undefined,
    inspectPoint: undefined,
    noteId: undefined,
    past: redo ? [...s.past, entry(s, label)] : s.past.slice(0, -1),
    future: redo ? s.future.slice(0, -1) : [...s.future, entry(s, label)],
    channel: pin ? (pin.kind === 'blink' ? 'close' : 'dx') : 'x',
    shape: -1,
    node: -1,
    playing: false,
    revision: s.revision + 1,
  })
  notify((redo ? '已重做 · ' : '已撤销 · ') + label)
}
export function watchDrawing(on: boolean, id?: string) {
  update({
    watching: on,
    watchId: on ? id : undefined,
    desk: false,
    hud: true,
    playing: false,
    toast: undefined,
  })
}
function newDrawing(title?: string, focus?: Focus) {
  const s = get()
  if (!canChange() || group?.started) throw Error('请先完成当前操作')
  if (s.drawing?.live) throw Error('正在接收另一份画稿')
  return beginDrawing(s.p, focus ?? target(s), title)
}
export function startDrawing(title?: string, focus?: Focus) {
  const drawing = newDrawing(title, focus)
  update({ drawing })
  return drawing.id
}
function liveDrawing(id: string) {
  const s = get()
  if (!s.drawing?.live || s.drawing.id !== id || s.drawing.before.p !== s.p)
    throw Error('绘制已结束或工程已变动，请重新读取工程')
  return s.drawing
}
export function appendDrawing(id: string, plan: Plan) {
  const d = liveDrawing(id)
  try {
    const drawing = extendDrawing(d, plan)
    update({ drawing })
    return drawing
  } catch (e) {
    update({ drawing: undefined })
    throw e
  }
}
export function cancelDrawing(id: string) {
  if (get().drawing?.live && get().drawing?.id === id) update({ drawing: undefined })
}
export function commitDrawing(id: string, preview = false, noteId?: string) {
  const d = liveDrawing(id)
  if (!d.steps.length) throw Error('尚未收到任何绘图指令')
  if (get().busy || group?.started) throw Error('当前正在编辑或导出，请稍后再提交')
  return finishDrawing(d, preview, noteId)
}
export function apply(plan: Plan, preview = false, noteId?: string) {
  return finishDrawing(extendDrawing(newDrawing(plan.title), plan), preview, noteId)
}
function finishDrawing(d: Drawing, preview: boolean, noteId?: string) {
  const s = get(),
    r = drawingEnd(d)
  if (r.p === s.p) {
    cancelDrawing(d.id)
    if (preview) throw Error('画稿与当前工程相同')
    return '画布已是目标状态'
  }
  const pin = r.p.layers.find((l) => l.id === r.selected)?.pins.find((q) => q.id === r.pinId)
  const extras: Partial<State> = {
    drawing: { ...d, live: false },
    selected: r.selected,
    pinId: r.pinId,
    shape: -1,
    node: -1,
    tool: 'move',
    playing: preview && !s.watching && !s.background,
    channel: pin ? (pin.kind === 'blink' ? 'close' : 'dx') : 'x',
    modal: undefined,
    time: preview ? 0 : Math.min(s.time, lastTime(r.p)),
  }
  if (preview)
    update({
      ...extras,
      ...(noteId ? { time: s.time, playing: false } : {}),
      p: r.p,
      preview: { before: entry(s, d.title), title: d.title, noteId },
    })
  else
    replace(d.title, r.p, {
      ...extras,
      ...(noteId ? { noteId, tool: 'note' as const } : {}),
    })
  return d.title
}
export function showCommandPreview(p: Project, title: string, noteId?: string) {
  const s = get()
  if (s.busy || s.preview || s.drawing?.live || s.p === p) throw Error('请完成当前操作，或检查指令是否有变化')
  update({
    p,
    time: Math.min(s.time, p.frames - 1),
    playing: false,
    modal: undefined,
    primaryWork: undefined,
    drawing: undefined,
    preview: { before: entry(s, title), title, noteId },
  })
}
export function confirmPlan(accept: boolean) {
  const s = get(),
    pr = s.preview
  if (!pr) return
  if (accept) {
    const note = pr.noteId ? closeNote(s.p, pr.noteId, true, pr.title) : undefined
    update({
      ...(note
        ? {
            p: produce(s.p, (p) => writeNote(p, note)),
            tool: 'note' as const,
            noteId: note.id,
            modal: 'seeNote' as const,
          }
        : {}),
      preview: undefined,
      documentOpen: true,
      revision: s.revision + 1,
      past: [...s.past, pr.before],
      future: [],
      playing: false,
    })
    notify('已应用 · ' + pr.title)
  } else {
    const { p, selected, time, pinId } = pr.before
    update({
      p,
      selected,
      time,
      pinId,
      channel: 'x',
      preview: undefined,
      drawing: undefined,
      playing: false,
      shape: -1,
      node: -1,
    })
  }
}
export function addLayer() {
  const s = get(),
    name = '图层 ' + (s.p.layers.length + 1),
    id = uid()
  edit(
    '新建图层',
    (p) => {
      const l = p.pixel ? blankBitmap(p, name) : layer(name, p.width, p.height)
      l.id = id
      p.layers.push(l)
    },
    {
      selected: id,
      channel: 'x',
      pinId: undefined,
      shape: -1,
      node: -1,
      tool: s.p.pixel ? 'pixel' : 'brush',
      selection: undefined,
    },
    true,
  )
}
export function duplicate() {
  const l = structuredClone(selectedLayer(get()))
  l.id = uid()
  l.name += ' 副本'
  l.locked = false
  edit(
    '复制图层',
    (p, current) => {
      p.layers.splice(p.layers.indexOf(current) + 1, 0, l)
    },
    { selected: l.id, pinId: undefined, channel: 'x', shape: -1, node: -1 },
    true,
  )
}
export function deleteLayer() {
  const s = get(),
    i = s.p.layers.indexOf(selectedLayer(s))
  if (s.p.layers.length <= 1) {
    notify('至少保留一个图层')
    return
  }
  edit(
    '删除图层',
    (p, l) => {
      for (const sub of p.layers) if (sub.parent === l.id) sub.parent = undefined
      p.layers.splice(i, 1)
      const b = p.production
      if (b) {
        const clip = p.action?.id ?? 'main'
        b.mouths = b.mouths?.filter((v) => v.clip !== clip || v.layer !== l.id)
        b.exposures = b.exposures
          .map((v) => (v.clip === clip ? { ...v, layers: v.layers.filter((id) => id !== l.id) } : v))
          .filter((v) => v.layers.length)
        if (b.tags && !(p.clips ?? []).some((c) => c.layers.some((v) => v.id === l.id))) delete b.tags[l.id]
      }
      pruneAssets(p)
    },
    { selected: s.p.layers[i === 0 ? 1 : i - 1].id, pinId: undefined, channel: 'x', shape: -1, node: -1 },
  )
}
export function reorder(delta: number) {
  edit(
    '调整层次',
    (p, l) => {
      const i = p.layers.indexOf(l)
      if (i + delta >= 0 && i + delta < p.layers.length) {
        p.layers.splice(i, 1)
        p.layers.splice(i + delta, 0, l)
      }
    },
    {},
    true,
  )
}
export function removeSelected() {
  const s = get()
  if (s.tool === 'node' && s.shape >= 0) {
    edit(
      '删除路径',
      (p, l) => {
        editCel(l, p, s.time).paths.splice(s.shape, 1)
      },
      { shape: -1, node: -1 },
    )
  } else if (s.pinId && isPin(s.tool)) {
    edit(
      '删除控制点',
      (_p, l) => {
        l.pins = l.pins.filter((q) => q.id !== s.pinId)
      },
      { pinId: undefined, channel: 'x' },
    )
  } else if (lookup(selectedLayer(s), s.pinId, s.channel).keys.some((k) => near(k.t, s.time)))
    toggleKey(s.channel)
  else notify('先选择要删除的关键帧、路径或控制点')
}
export function changeValue(key: Channel, v: number) {
  const { time, autoKey, interpolation, pinId } = get()
  if (!Number.isFinite(v)) return
  if (get().p.pixel && ['x', 'y', 'dx', 'dy'].includes(key)) v = Math.round(v)
  edit('调整' + labels[key], (p, l) => setValue(lookup(l, pinId, key), time, v, p, autoKey, interpolation), {
    channel: key,
  })
}
export function toggleKey(key: Channel) {
  const s = get()
  edit(
    '切换关键帧',
    (p, l) => {
      const tr = lookup(l, s.pinId, key)
      if (tr.keys.some((k) => near(k.t, s.time))) dropKey(tr, s.time)
      else putKey(tr, s.time, value(tr, s.time, p), s.interpolation)
    },
    { channel: key },
  )
}
export function action(kind: Preset, amount = 1, cycles = 1) {
  const ch: Record<Preset, Channel> = {
    float: 'y',
    breathe: 'y',
    sway: 'rotation',
    jump: 'y',
    spin: 'rotation',
    pulse: 'opacity',
    wind: 'dx',
    blink: 'close',
  }
  if (
    edit('添加循环动作', (p, l, q) => preset(p, l, q, kind, amount, cycles), {
      channel: ch[kind],
      playing: true,
      time: 0,
    })
  )
    notify('已生成可编辑的关键帧')
}
export function brush(patch: Partial<Brush>) {
  update({ brush: { ...get().brush, ...patch } })
}
