import { z } from 'zod'
import { idSpec, pathData, fraction } from '../primitives'
const variable = z.number()
const ease = z.enum(['linear', 'smooth', 'hold']).optional()
const key = { frame: variable.nonnegative(), ease }
const box = z.strictObject({ x: variable, y: variable, w: variable.positive(), h: variable.positive() })
const times = z.array(z.strictObject({ ...key, source: variable.nonnegative() }))
const camera = z.array(
  z.strictObject({
    ...key,
    x: variable,
    y: variable,
    zoom: variable.positive().default(100),
    rotation: variable.default(0),
  }),
)
const paper = z.strictObject({
  anchor: z.tuple([fraction, fraction]),
  keys: z
    .array(z.strictObject({ ...key, turn: variable.min(-1).max(1), curl: variable.min(-1).max(1).default(0) }))
    .min(1),
})
export const panelInput = z.strictObject({
  action: idSpec.optional(),
  shot: idSpec.optional(),
  film: z.boolean().optional(),
  asset: idSpec.optional(),
  version: z.int().positive().optional(),
  layers: z.array(idSpec).min(1).optional(),
  panel: idSpec.optional(),
  file: z.literal(true).optional(),
  text: z.string().optional(),
  language: z.enum(['zh', 'en', 'none']).optional(),
})
export const frozenPanel = z.object({
  name: z.string(),
  data: z.string().min(2),
  width: variable.positive(),
  height: variable.positive(),
  fps: variable.positive(),
  frames: z.int().positive(),
  layers: z.array(idSpec).optional(),
  film: z.boolean().optional(),
  language: z.enum(['zh', 'en', 'none']).optional(),
  asset: idSpec.optional(),
  version: z.int().nonnegative().optional(),
  shot: idSpec.optional(),
})
export const panelSpec = z.object({
  source: frozenPanel,
  back: frozenPanel.optional(),
  rect: box,
  timeKeys: times,
  camera,
  clock: z.enum(['film', 'action']),
  fit: z.enum(['cover', 'contain', 'stretch']),
  clip: pathData.optional(),
  from: variable.nonnegative(),
  to: variable.positive().optional(),
  paper: paper.optional(),
  background: z.boolean(),
})
export const panelEdits = {
  rect: box.optional(),
  timeKeys: times.optional(),
  camera: camera.optional(),
  clock: panelSpec.shape.clock.optional(),
  fit: panelSpec.shape.fit.optional(),
  from: variable.nonnegative().optional(),
  to: variable.positive().nullable().optional(),
  clip: pathData.nullable().optional(),
  background: z.boolean().optional(),
  paper: paper.nullable().optional(),
}
export type PanelInput = z.infer<typeof panelInput>
export type Panel = z.infer<typeof panelSpec>
export type PanelSource = z.infer<typeof frozenPanel>
export function panelInfo(v: Panel) {
  const { source, back, ...settings } = v
  const describe = ({ data, ...metadata }: PanelSource) => ({ ...metadata, embedded: true, chars: data.length })
  return { ...settings, source: describe(source), back: back && describe(back) }
}

export function verifyPanel(v: Panel) {
  if (v.from >= (v.to ?? Infinity)) throw Error('分窗区间无效')
  for (const list of [v.timeKeys, v.camera, v.paper?.keys ?? []]) {
    if (list.some((k, i) => i > 0 && k.frame <= list[i - 1].frame)) throw Error('分窗关键帧必须严格递增')
  }
  for (const key of v.timeKeys) {
    if (key.source >= v.source.frames) throw Error('分窗源帧超出源动作：' + key.source)
  }
}
export function panelReading(v: Panel, time: number, fps: number) {
  function pair<T extends { frame: number; ease?: string }>(list: T[]) {
    const i = Math.max(
      0,
      list.findLastIndex((k) => k.frame <= time),
    )
    const a = list[i],
      b = list[i + 1] ?? a
    let u = b === a || a.ease === 'hold' ? 0 : Math.max(0, (time - a.frame) / (b.frame - a.frame))
    if (a.ease === 'smooth') u = u * u * (3 - 2 * u)
    return { a, b, mix: (x: number, y: number) => x + (y - x) * u }
  }
  const map = v.timeKeys.length ? pair(v.timeKeys) : undefined
  const f = map ? map.mix(map.a.source, map.b.source) : (Math.max(0, time - v.from) * v.source.fps) / fps
  const paper = v.paper ? pair(v.paper.keys) : undefined
  // turn=0 is the unfolded face, |turn|=1 is the back. Exactly edge-on
  // is opaque to neither face. The hidden side is never painted.
  const turn = paper ? paper.mix(paper.a.turn, paper.b.turn) : 0
  const curl = paper ? paper.mix(paper.a.curl, paper.b.curl) : 0
  const front = Math.abs(turn) < 0.5
  const source = front ? v.source : v.back
  const cam = v.camera.length ? pair(v.camera) : undefined
  const x = cam ? cam.mix(cam.a.x, cam.b.x) : (source ?? v.source).width / 2,
    y = cam ? cam.mix(cam.a.y, cam.b.y) : (source ?? v.source).height / 2
  const zoom = cam ? cam.mix(cam.a.zoom, cam.b.zoom) : 100
  const rotation = cam ? cam.mix(cam.a.rotation, cam.b.rotation) : 0
  return { source, f, front, turn, curl, camera: { x, y, zoom, rotation } }
}
export function panelPose(v: Panel, time: number, fps: number) {
  const { source, f, front, turn, curl, camera } = panelReading(v, time, fps)
  if (!source || time < v.from || (v.to !== undefined && time >= v.to) || Math.abs(Math.abs(turn) - 0.5) < 1e-8)
    return
  const { width: w, height: h } = source
  const at = Math.min(source.frames - 1, Math.max(0, front ? f : (f * source.fps) / v.source.fps))
  const { x, y } = camera
  const zoom = camera.zoom / 100
  const angle = (-camera.rotation * Math.PI) / 180
  const { rect: r } = v
  const ratio = (v.fit === 'contain' ? Math.min : Math.max)(r.w / w, r.h / h)
  const sx = (v.fit === 'stretch' ? r.w / w : ratio) * zoom,
    sy = (v.fit === 'stretch' ? r.h / h : ratio) * zoom
  const a = Math.cos(angle) * sx,
    b = Math.sin(angle) * sx,
    c = -Math.sin(angle) * sy,
    d = Math.cos(angle) * sy
  const matrix: [number, number, number, number, number, number] = [
    a,
    b,
    c,
    d,
    r.x + r.w / 2 - a * x - c * y,
    r.y + r.h / 2 - b * x - d * y,
  ]
  return { source, at, matrix, turn, curl, front }
}
