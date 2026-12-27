import { type Project, type Shape, type Point, type Layer, clamp, layer } from '../model'
import { normalize } from '../art'
import { type Matrix, mul, inverse, point, value, transform } from '../motion'
import type { Glyph, SubTrack } from './schema'
import { wires, wireCurves } from './cord'
import { clipID } from '../production/data'
import { viewOf, timeline } from '../production/cuts'
import { traceLetters } from './trace'

export type CaptionMode = 'zh' | 'en' | 'none'
type Outline = Pick<Glyph, 'path' | 'advance' | 'bounds'>
type Letter = {
  char: string
  index: number
  bounds: number[]
  matrix: Matrix
  edge: number
  onset: number
  center?: Point
}
export const labelMarks = new WeakMap<Layer, Letter[]>()
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const pathCache = new Map<string, Point[]>()
export function flattenPath(d: string) {
  if (pathCache.has(d)) return pathCache.get(d)!
  const points: Point[] = []
  let start = { x: 0, y: 0 }
  normalize(d).iterate((seg, _, x, y) => {
    const kind = seg[0],
      c = seg.slice(1) as number[]
    if (kind === 'M') start = { x: c[0], y: c[1] }
    const end = kind === 'Z' ? start : { x: c.at(-2)!, y: c.at(-1)! }
    const count =
      kind === 'C' || kind === 'Q'
        ? Math.max(12, Math.min(512, Math.ceil((Math.hypot(c[0] - x, c[1] - y) + distance({ x, y }, end)) / 5)))
        : 1
    for (let i = 1; i <= count; i++) {
      const u = i / count,
        v = 1 - u
      const coord = (a: number, b: number, j: number) =>
        kind === 'C'
          ? a * v ** 3 + 3 * c[j] * v * v * u + 3 * c[j + 2] * v * u * u + b * u ** 3
          : kind === 'Q'
            ? a * v * v + 2 * c[j] * v * u + b * u * u
            : b
      points.push({ x: coord(x, end.x, 0), y: coord(y, end.y, 1) })
    }
  })
  if (pathCache.size >= 120) pathCache.delete(pathCache.keys().next().value!)
  pathCache.set(d, points)
  return points
}
function curve(points: Point[]) {
  const lengths = [0]
  for (let i = 1; i < points.length; i++) lengths.push(lengths.at(-1)! + distance(points[i - 1], points[i]))
  return (u: number) => {
    const target = (lengths.at(-1) ?? 0) * clamp(u, 0, 1)
    const j = Math.max(
      1,
      lengths.findIndex((n) => n >= target),
    )
    const a = points[j - 1],
      b = points[j] ?? a,
      v = (target - lengths[j - 1]) / (distance(a, b) || 1)
    return { x: a.x + (b.x - a.x) * v, y: a.y + (b.y - a.y) * v, angle: Math.atan2(b.y - a.y, b.x - a.x) }
  }
}
const pop = (u: number) => {
  if (u >= 1) return 1
  const keys = [
    [0, 0],
    [0.35, 1.19],
    [0.66, 0.952],
    [0.86, 1.02],
    [1, 1],
  ]
  const i = Math.max(
      0,
      keys.findLastIndex(([t]) => t <= u),
    ),
    [s, a] = keys[i],
    [t, b] = keys[i + 1]
  const v = clamp((u - s) / (t - s), 0, 1)
  return a + (b - a) * v * v * (3 - 2 * v)
}
function place(g: Outline, x: number, y: number, rad: number, size: number): Matrix {
  const k = size / 1000,
    a = Math.cos(rad) * k,
    b = Math.sin(rad) * k
  // A common alphabetic baseline keeps punctuation in its correct place.
  return [a, b, -b, a, x - g.advance * 0.5 * a - 380 * b, y - g.advance * 0.5 * b + 380 * a]
}
const sideMarks = new Set('ーｰ―—–〜～…‥「」『』〈〉《》【】〔〕〖〗〘〙〚〛〝〟（）()［］[]｛｝{}｢｣')
const corners = new Set('、。､｡，．')
const smallKana = new Set(
  'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶｧｨｩｪｫｬｭｮｯㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ',
)

// Work in the 1000-unit letter cell. Corrections happen before the
// animator's rotation, scaling or path-following transform.
function verticalOffset(g: Glyph): Matrix {
  const face = g.vertical ?? g
  const [x0, y0, x1, y1] = face.bounds
  const cx = face.advance / 2,
    cy = -380
  if (corners.has(g.char)) {
    // Some fonts set the vertical origin outside our alphabetic cell.
    const right = x1 - cx,
      top = y0 - cy
    const dx = g.vertical ? clamp(right, 390, 485) - right : 455 - right
    const dy = g.vertical ? clamp(top, -485, -390) - top : -455 - top
    return [1, 0, 0, 1, dx, dy]
  }
  if (smallKana.has(g.char)) {
    const x = (x0 + x1) / 2 - cx,
      y = (y0 + y1) / 2 - cy
    const dx = g.vertical ? clamp(x, 65, 145) - x : 100 - x
    const dy = g.vertical ? clamp(y, -125, -15) - y : -70 - y
    return [1, 0, 0, 1, dx, dy]
  }
  if ('！？!?ーｰ―—–〜～…‥'.includes(g.char) && (g.vertical || !sideMarks.has(g.char)))
    return [1, 0, 0, 1, cx - (x0 + x1) / 2, cy - (y0 + y1) / 2]
  if (!g.vertical && sideMarks.has(g.char)) {
    const yAxis = (y0 + y1) / 2
    const xAxis = 'ーｰ―—–〜～…‥'.includes(g.char) ? (x0 + x1) / 2 : cx
    return [0, 1, -1, 0, cx + yAxis, cy - xAxis]
  }
  return [1, 0, 0, 1, 0, 0]
}
const ink = (
  g: Outline,
  m: Matrix,
  k: number,
  color: string,
  edge: string,
  width: number,
  body: Shape[],
  edges: Shape[],
) => {
  if (!g.path || k <= 0.00001) return
  if (width > 0) edges.push({ d: g.path, stroke: edge, width: (2 * width) / k, matrix: m })
  body.push({ d: g.path, fill: color, matrix: m })
}
export function lettering(p: Project, l: Layer, t: number, world: Map<string, Matrix>) {
  const type = l.live?.text
  if (!type) return
  const marks: Letter[] = [],
    body: Shape[] = [],
    edges: Shape[] = []
  const glyphs = type.glyphs
  const advances = glyphs.map(
    (g, i) => (type.vertical ? 1 : g.advance / 1000) * (type.chars[i]?.size ?? type.size) + type.tracking,
  )
  const total = advances.reduce((p, q) => p + q, 0) - type.tracking
  let pos = type.align === 'start' ? 0 : type.align === 'center' ? -total / 2 : -total
  const rope = type.cord ? p.layers.find((a) => a.id === type.cord) : undefined
  const mat = inverse(world.get(l.id)!)
  const guide = rope
    ? wires.get(rope)?.points.map((v) => point(mat, v.x, v.y))
    : type.guide
      ? flattenPath(type.guide)
      : undefined
  const segments =
    rope && type.span ? wireCurves.get(rope)?.map((path) => path.map((v) => point(mat, v.x, v.y))) : undefined
  const paths = (segments ?? (guide?.length ? [guide] : [])).map((p) => ({
    at: curve(p),
    length: p.slice(1).reduce((s, v, i) => s + distance(p[i], v), 0),
  }))
  const length = paths.reduce((n, r) => n + r.length, 0)
  const follow = paths.length
    ? (u: number) => {
        if (paths.length === 1) return paths[0].at(u)
        let d = clamp(u, 0, 1) * length
        for (const row of paths) {
          if (d <= row.length) return row.at(d / (row.length || 1))
          d -= row.length
        }
        return paths.at(-1)!.at(1)
      }
    : undefined
  if ((type.end !== undefined && t >= type.end) || (rope && !follow)) {
    l.visible = false
    return
  }
  for (const [i, g] of glyphs.entries()) {
    const spec = type.chars[i]
    const along = pos + (advances[i] - type.tracking) * 0.5
    pos += advances[i]
    const onset = type.onsets[i].t,
      d = t - onset
    if (d < -1e-8) continue
    const k = type.pop ? pop((d + 1) / type.pop) : 1
    const [first, last] = type.span ?? [0, 1]
    const origin = type.align === 'start' ? first : type.align === 'end' ? last : (first + last) / 2
    const fit = Math.min(1, ((last - first) * length) / Math.max(0.0001, total))
    const base = follow?.(
      type.span ? clamp(origin + (along * fit) / (length || 1), first, last) : (i + 0.5) / glyphs.length,
    )
    const size = k * (spec?.size ?? type.size) * (spec ? value(spec.scale, t, p) / 100 : 1)
    if (size < 0.00001) continue
    const tilt =
      (type.tangent && base ? base.angle - (type.span && type.vertical ? Math.PI / 2 : 0) : 0) +
      (((spec?.rotation ?? 0) + (spec ? value(spec.angle, t, p) : 0)) * Math.PI) / 180
    const f = Math.floor(t) * 12.9898 + i * 78.233
    const x =
      (spec?.x ?? base?.x ?? type.x + (type.vertical ? 0 : along)) +
      (spec ? value(spec.dx, t, p) : 0) +
      type.jitter * Math.sin(f)
    const y =
      (spec?.y ?? base?.y ?? type.y + (type.vertical ? along : 0)) +
      (spec ? value(spec.dy, t, p) : 0) +
      type.jitter * Math.cos(f * 1.31)
    const face = type.vertical ? (g.vertical ?? g) : g
    const baseMatrix = place(face, x, y, tilt, size)
    const matrix = type.vertical ? mul(baseMatrix, verticalOffset(g)) : baseMatrix
    ink(face, matrix, size / 1000, spec?.color ?? type.color, type.edge, type.width, body, edges)
    if (face.path)
      marks.push({
        char: g.char,
        index: i,
        matrix,
        center: { x, y },
        bounds: face.bounds,
        edge: type.width,
        onset,
      })
  }
  l.cells = [{ t: 0, paths: [...edges, ...body] }]
  labelMarks.set(l, marks)
  traceLetters(l, marks)
}
export function measuredLetters(p: Project, l: Layer, t: number) {
  const mat = transform(l, p, t)
  return (labelMarks.get(l) ?? []).map(({ char, index, bounds, matrix, edge, onset }) => {
    const m = mul(mat, matrix)
    const points = [bounds[0], bounds[2]].flatMap((x) => [bounds[1], bounds[3]].map((y) => point(m, x, y)))
    const d = edge * Math.sqrt(Math.abs(mat[0] * mat[3] - mat[1] * mat[2]))
    const left = Math.min(...points.map((q) => q.x)) - d,
      top = Math.min(...points.map((q) => q.y)) - d
    const right = p.width - Math.max(...points.map((q) => q.x)) - d,
      bottom = p.height - Math.max(...points.map((q) => q.y)) - d
    return { index, char, onset, left, top, right, bottom, margin: Math.min(left, right, top, bottom) }
  })
}
const captionID = '__lilt_captions'
export function captionTrack(p: Project, track: SubTrack, seconds: number) {
  const paths: Shape[] = [],
    edges: Shape[] = [],
    marks: Letter[] = []
  const table = new Map(track.glyphs.map((g) => [g.char, g]))
  const line = layer('字幕 · ' + (track.language === 'zh' ? '中文' : '英文'), p.width, p.height, {
    id: captionID,
  })
  for (const item of track.items) {
    if (item.hide || seconds < item.from - 1e-8 || seconds >= item.to - 1e-8) continue
    const size = item.size ?? track.size
    const lines = item.text.split(/\r?\n/)
    for (const [i, s] of lines.entries()) {
      const glyphs = Array.from(s, (c) => table.get(c)!)
      const w = glyphs.reduce((n, g) => n + g.advance, 0)
      const k = Math.min(size / 1000, (p.width * 0.92) / Math.max(1, w))
      let x = (item.x ?? p.width / 2) - w * k * 0.5
      const y = (item.y ?? p.height - track.bottom) - (lines.length - i - 1) * size * 1.22
      for (const g of glyphs) {
        const m = place(g, x + g.advance * k * 0.5, y, 0, k * 1000)
        const width = item.outline ?? track.outline,
          weight = track.weight ?? 0
        ink(g, m, k, track.color, track.edge, width > 0 ? width + weight / 2 : 0, paths, edges)
        if (g.path && weight > 0) {
          const s = paths.at(-1)!
          s.stroke = track.color
          s.width = weight / k
        }
        if (g.path)
          marks.push({
            char: g.char,
            index: marks.length,
            bounds: g.bounds,
            matrix: m,
            edge: width + weight / 2,
            onset: item.from * p.fps,
          })
        x += g.advance * k
      }
    }
  }
  if (!paths.length) return
  line.cells[0].paths = [...edges, ...paths]
  labelMarks.set(line, marks)
  traceLetters(line, marks)
  return line
}
export function captionAt(source: Project, scene: Project, at: number, t: number) {
  const v = viewOf(source),
    root = v?.root ?? source
  const language = v?.scope.language ?? root.production?.flat?.language ?? 'none'
  if (language === 'none') return
  const global =
    v && root.production?.flat?.subtitles.find((s) => s.language === language && s.clip === '@film')
  if (global) {
    const start = v.scope.shot ? timeline(root).find((s) => s.shot.id === v.segments[0].shot.id)!.start : 0
    return captionTrack(scene, global, (start + at) / source.fps)
  }
  const track = scene.production?.flat?.subtitles.find(
    (s) => s.language === language && s.clip === clipID(scene),
  )
  if (track) return captionTrack(scene, track, t / scene.fps)
}
