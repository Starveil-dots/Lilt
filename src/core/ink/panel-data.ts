import { z } from 'zod'
import { idSpec, pathData, fraction } from '../primitives'
const variable = z.number()
const ease = z.enum(['linear', 'smooth', 'hold']).optional()
const key = { frame: variable.nonnegative(), ease }
const box = z.strictObject({ x: variable, y: variable, w: variable.positive(), h: variable.positive() })
const vertex = z.tuple([variable, variable])
const corners = z.tuple([vertex, vertex, vertex, vertex])
export type Quad = z.infer<typeof corners>
const quadTrack = z.array(z.strictObject({ ...key, points: corners })).min(1)
export function rectCorners({ x, y, w, h }: z.infer<typeof box>): Quad {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]
}
export function quadIsRect(q: Quad, box: z.infer<typeof panelSpec>['rect']) {
  const pts = rectCorners(box)
  return q.every(([x, y], i) => Math.abs(x - pts[i][0]) < 1e-8 && Math.abs(y - pts[i][1]) < 1e-8)
}
function cross(q: Quad, i: number) {
  const a = q[i],
    b = q[(i + 1) % 4],
    c = q[(i + 2) % 4]
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
function blendQuad(a: Quad, b: Quad, mix: (a: number, b: number) => number): Quad {
  return a.map(([x, y], i) => [mix(x, b[i][0]), mix(y, b[i][1])]) as Quad
}
// Each orientation determinant is quadratic in the interpolant. Also
// inspect its interior minimum: convex endpoints alone don't prevent a fold.
export function verifyCorners(track: z.infer<typeof quadTrack>) {
  for (let j = 0; j < track.length; j++) {
    const first = track[j],
      a = first.points,
      b = first.ease === 'hold' ? a : (track[j + 1]?.points ?? a)
    const mid = blendQuad(a, b, (x, y) => (x + y) / 2)
    for (let i = 0; i < 4; i++) {
      const x = cross(a, i),
        y = cross(mid, i),
        z = cross(b, i)
      const u = 2 * (x + z - 2 * y),
        v = z - x - u
      const t = u > 0 ? -v / (2 * u) : 0
      if (!Number.isFinite(x) || x <= 1e-8 || (t > 0 && t < 1 && x + t * (v + u * t) <= 1e-8))
        throw Error('分窗四角不可交叉、折叠或退化；请按左上、右上、右下、左下顺序设置')
    }
  }
}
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
  quad: quadTrack.optional(),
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
  quad: z.union([quadTrack, corners]).nullable().optional(),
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
  if (v.paper && v.quad) throw Error('双面翻页和四角透视不可同时启用')
  if (v.quad) verifyCorners(v.quad)
  for (const list of [v.timeKeys, v.camera, v.paper?.keys ?? [], v.quad ?? []]) {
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
  const mapping = v.quad && pair(v.quad)
  const quad = mapping && blendQuad(mapping.a.points, mapping.b.points, mapping.mix)
  return { source, f, front, turn, curl, quad, camera: { x, y, zoom, rotation } }
}
export function panelPose(v: Panel, time: number, fps: number) {
  const { source, f, front, turn, curl, camera, quad } = panelReading(v, time, fps)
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
  return { source, at, matrix, turn, curl, front, quad: quad && !quadIsRect(quad, r) ? quad : undefined }
}
