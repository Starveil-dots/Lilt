import { type Note, type Project, type Rect, uid, clamp } from './model'
import { clipProject, current, layerBy } from './clips'
import { snapshot } from './render'
import { readStored } from './production/references'
import { prepare } from './images'
import { covers, noteTiming } from './note-time'

export function still(p: Project, t: number, r: Rect) {
  const size = Math.max(1, Math.min(1800, Math.round(Math.max(r.w, r.h))))
  return snapshot(p, t, size, undefined, [r.x, r.y, r.w, r.h]).toDataURL('image/png')
}
export function captureNote(
  p: Project,
  time: number,
  layer: string,
  rect: Rect,
  text: string,
  from?: number,
  to?: number,
): Note {
  if (!text.trim()) throw Error('请输入批注内容')
  const timing = noteTiming(time, p.frames, from, to)
  if (
    rect.x < 0 ||
    rect.y < 0 ||
    rect.w <= 0 ||
    rect.h <= 0 ||
    rect.x + rect.w > p.width ||
    rect.y + rect.h > p.height
  )
    throw Error('批注需在画布内')
  const target = layerBy(p, layer)
  return {
    id: uid(),
    clip: current(p).action.id,
    layer: target.id,
    layerName: target.name,
    ...timing,
    rect,
    text: text.trim(),
    created: new Date().toISOString(),
    status: 'open',
    before: still(p, time, rect),
  }
}
export function reviseNote(
  p: Project,
  note: Note,
  text: string,
  layer: string,
  time: number,
  from: number,
  to: number,
): Note {
  if (note.status !== 'open' || note.clip !== current(p).action.id || !p.notes?.includes(note))
    throw Error('请重新打开待修改的批注')
  if (!text.trim()) throw Error('请输入批注内容')
  const timing = noteTiming(time, p.frames, from, to)
  const target =
    layer === note.layer
      ? { id: note.layer, name: p.layers.find((l) => l.id === layer)?.name ?? note.layerName }
      : layerBy(p, layer)
  const { from: _from, to: _to, ...prior } = note
  return {
    ...prior,
    ...timing,
    text: text.trim(),
    layer: target.id,
    layerName: target.name,
    before: time === note.time ? note.before : still(p, time, note.rect),
  }
}
export function requestReview(p: Project, id: string, reply = ''): Note {
  const n = p.notes?.find((n) => n.id === id)
  if (!n || n.status === 'done') throw Error('请先确认批注是否存在或已由用户确认')
  return {
    ...n,
    status: 'review',
    submitted: new Date().toISOString(),
    reply: reply.trim(),
    after: still(clipProject(p, n.clip), n.time, n.rect),
    resolved: undefined,
  }
}
export function closeNote(p: Project, id: string, done: boolean, reply = ''): Note {
  const n = p.notes?.find((n) => n.id === id)
  if (!n) throw Error('批注不存在')
  if (!done)
    return {
      ...n,
      status: 'open',
      after: undefined,
      reply: undefined,
      resolved: undefined,
      submitted: undefined,
    }
  if (n.status === 'done') throw Error('批注已经标为已改；再次修改前请先重新打开')
  return {
    ...n,
    status: 'done',
    after: still(clipProject(p, n.clip), n.time, n.rect),
    reply: reply.trim(),
    resolved: new Date().toISOString(),
  }
}
export function writeNote(p: Project, n: Note) {
  if (n.status === 'review' || n.from !== undefined) p.version = 4
  else if (p.version === 1) p.version = 2
  const notes = (p.notes ??= [])
  const i = notes.findIndex((a) => a.id === n.id)
  if (i < 0) notes.push(n)
  else notes[i] = n
}
export function noteData(
  p: Project,
  status?: string,
  include = true,
  id?: string,
  clip?: string,
  layers?: string[],
  filter: { time?: number; from?: number; to?: number } = {},
) {
  const { time, from, to } = filter
  if (
    [time, from, to].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0)) ||
    (from !== undefined && to !== undefined && from > to)
  )
    throw Error('批注查询需要非负帧号，起始帧不能晚于结束帧')
  if (time !== undefined && (from !== undefined || to !== undefined)) throw Error('批注查询请选择单帧或区间')
  return (p.notes ?? [])
    .filter(
      (n) =>
        (time === undefined || covers(n, time)) &&
        (from === undefined || (n.to ?? n.time) >= from) &&
        (to === undefined || (n.from ?? n.time) <= to) &&
        (!status || n.status === status || (status === 'open' && n.status === 'review')) &&
        (!id || n.id === id) &&
        (!clip || n.clip === clip) &&
        (!layers?.length || layers.includes(n.layer) || layers.includes(n.layerName)),
    )
    .map((n) => {
      const scene = clipProject(p, n.clip)
      const { before, after, ...rest } = n
      const requested = time !== undefined && n.from !== undefined && time !== n.time
      return {
        ...rest,
        from: n.from,
        to: n.to,
        frame: n.time,
        action: current(scene).action.name,
        layerName: scene.layers.find((l) => l.id === n.layer)?.name ?? n.layerName,
        ...(include
          ? {
              before,
              after,
              current: requested
                ? still(scene, time, n.rect)
                : n.status === 'done' && after
                  ? after
                  : still(scene, n.time, n.rect),
              ...(n.from !== undefined ? { currentFrame: requested ? time : n.time } : {}),
            }
          : {}),
      }
    })
}
export async function comparisonProject(text: string) {
  const p = await readStored(text)
  const prefix = uid() + '-'
  for (const a of [p, ...(p.clips ?? [])])
    for (const l of a.layers) if (l.image) l.image.asset = prefix + l.image.asset
  p.assets = Object.fromEntries(Object.entries(p.assets).map(([id, src]) => [prefix + id, src]))
  return prepare(p)
}
export function prettyRect(r: Rect) {
  return 'X ' + r.x + ' · Y ' + r.y + '　' + r.w + ' × ' + r.h
}
export function noteView(p: Project, r: Rect) {
  const root = document.querySelector('.stage')!.getBoundingClientRect()
  const zoom = clamp(Math.min((root.width - 125) / (r.w * 2.5), (root.height - 90) / (r.h * 2.5)), 0.01, 48)
  return { zoom, x: (p.width * 0.5 - r.x - r.w * 0.5) * zoom, y: (p.height * 0.5 - r.y - r.h * 0.5) * zoom }
}
