import { mergeScene } from './core/merge'
import { get, update, edit, problem, canChange, replace, fitView, selectedLayer } from './studio'
import { current, clipProject, duplicateClip, removeClip } from './core/clips'
import { captureNote, reviseNote, writeNote, closeNote, noteView } from './core/review'
import { type Project, type Rect, type Note, clamp } from './core/model'

export function focusClip(p: Project, time = 0, layer?: string) {
  const currentLayer = selectedLayer(get())
  const l =
    p.layers.find((l) => l.id === (layer ?? currentLayer.id)) ??
    p.layers.find((l) => l.name === currentLayer.name) ??
    p.layers[0]
  return {
    selected: l.id,
    pinId: undefined,
    channel: 'x' as const,
    shape: -1,
    node: -1,
    time: clamp(time, 0, p.frames - 0.000001),
    playing: false,
    modal: undefined,
    selection: undefined,
    noteId: undefined,
    inspectPoint: undefined,
    solo: false,
  }
}
export function switchClip(ref: string, time = 0) {
  const s = get()
  if (!canChange()) return
  const p = clipProject(s.p, ref)
  update({
    ...focusClip(p, time),
    p,
    saved: s.saved === s.p ? p : s.saved,
    revision: s.revision + (p === s.p ? 0 : 1),
  })
}
export function createClip(name: string, still = false, time?: number) {
  const s = get()
  if (still && time !== undefined && (!Number.isFinite(time) || time < 0 || time >= s.p.frames))
    throw Error('定格帧超出当前动作')
  const p = duplicateClip(s.p, name, time ?? s.time, still)
  replace('新建动作', p, focusClip(p))
}
export async function importClip(text: string, name?: string, share = true) {
  const s = get()
  if (!canChange()) throw Error('先结束当前操作')
  const { next, shared } = await mergeScene(s.p, text, name, share)
  if (get().revision !== s.revision || get().modal !== s.modal || !canChange())
    throw Error('工程已切换，请重试')
  replace('导入动作', next, focusClip(next))
  return shared
}
export function deleteClip() {
  const p = removeClip(get().p)
  replace('移除动作', p, focusClip(p))
}
export function addNote(
  text: string,
  rect: Rect,
  layer: string,
  time = get().time,
  from = time,
  to = time,
  original?: Note,
) {
  const note = original
    ? reviseNote(get().p, original, text, layer, time, from, to)
    : captureNote(get().p, time, layer, rect, text, from, to)
  if (
    !edit(
      original ? '编辑批注' : '添加批注',
      (p) => writeNote(p, note),
      { modal: undefined, noteId: note.id, noteRect: undefined, time },
      true,
    )
  )
    throw Error('无法添加批注')
  return note.id
}
export function markNote(id: string, done: boolean, reply = '') {
  const next = closeNote(get().p, id, done, reply)
  if (!edit(done ? '标记已改' : '重开批注', (p) => writeNote(p, next), { noteId: id }, true))
    throw Error('无法更改批注')
}
export function visitNote(n: Note, zoom = false, at = n.time) {
  if (!canChange()) return
  try {
    const s = get()
    if (current(s.p).action.id !== n.clip) switchClip(n.clip, at)
    const p = get().p
    update({
      ...focusClip(p, at, n.layer),
      noteId: n.id,
      tool: 'note',
      view: zoom ? noteView(p, n.rect) : fitView,
    })
  } catch (e) {
    problem(e)
  }
}
