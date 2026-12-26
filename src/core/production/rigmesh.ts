import { z } from 'zod'
import {
  type Project,
  type Layer,
  type Shape,
  type Point,
  type Rect,
  rectSpec,
  at,
  idSpec,
  track,
  clamp,
  easing,
} from '../model'
import { point, type Matrix, value } from '../motion'
import { normalize, handles } from '../art'
import { layerBy } from '../clips'
import { type Mesh, type Vertex, type Rig, must, weightSpec, pair } from './data'
import { byBone, type BonePose, ensureRig, setControl } from './rig'
import { type Bitmap, canvas } from '../images'

export const meshCommand = z.strictObject({
  op: z.literal('mesh'),
  layer: z.string().min(1),
  bounds: rectSpec.optional(),
  cols: z.int().positive().optional(),
  rows: z.int().positive().optional(),
  remove: z.boolean().optional(),
  bones: z.array(idSpec).optional(),
  reset: z.boolean().optional(),
})
export const vertexCommand = z.strictObject({
  op: z.literal('vertex'),
  layer: z.string().min(1),
  index: z.int().nonnegative(),
  weights: weightSpec.optional(),
  offset: pair.optional(),
  frame: at.optional(),
  ease: easing.optional(),
  deleteKey: z.boolean().optional(),
})
export type MeshEdit = z.infer<typeof meshCommand> | z.infer<typeof vertexCommand>
export function layerBounds(l: Layer, p: Project): Rect {
  const r = l.image
  if (r) return { x: r.x, y: r.y, w: r.w, h: r.h }
  let x = Infinity,
    y = Infinity,
    xx = -Infinity,
    yy = -Infinity
  for (const c of l.cells)
    for (const path of c.paths)
      for (const pt of handles(path.d)) {
        x = Math.min(x, pt.x)
        y = Math.min(y, pt.y)
        xx = Math.max(xx, pt.x)
        yy = Math.max(yy, pt.y)
      }
  return isFinite(x)
    ? { x: x - 1, y: y - 1, w: xx - x + 2, h: yy - y + 2 }
    : { x: 0, y: 0, w: p.width, h: p.height }
}
export function vertexPoint(m: Mesh, index: number): Point {
  const { bounds: b, cols, rows } = m
  return {
    x: b.x + (b.w * (index % (cols + 1))) / cols,
    y: b.y + (b.h * Math.floor(index / (cols + 1))) / rows,
  }
}
function automatic(r: Rig, q: Point, refs: string[]) {
  const distance = refs
    .map((ref) => {
      const b = byBone(r, ref)
      const x = b.tail[0] - b.head[0],
        y = b.tail[1] - b.head[1]
      const u = clamp(((q.x - b.head[0]) * x + (q.y - b.head[1]) * y) / (x * x + y * y), 0, 1)
      const dist = (q.x - b.head[0] - u * x) ** 2 + (q.y - b.head[1] - u * y) ** 2
      return [b.id, 1 / (dist + 0.25)] as const
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
  const sum = distance.reduce((n, d) => n + d[1], 0)
  return Object.fromEntries(distance.map(([id, w]) => [id, w / sum]))
}
export function editMesh(p: Project, c: MeshEdit) {
  const r = ensureRig(p),
    l = layerBy(p, c.layer),
    prev = r.meshes.find((m) => m.layer === l.id)
  if (l.locked) throw Error('请先解锁图层')
  if (c.op === 'mesh') {
    if (c.remove) {
      r.meshes = r.meshes.filter((m) => m !== prev)
      return
    }
    if (prev && !c.reset) throw Error('重建会清除网格键，请明确指定 reset')
    const cols = c.cols ?? 4,
      rows = c.rows ?? 4
    const m: Mesh = { layer: l.id, cols, rows, bounds: c.bounds ?? layerBounds(l, p), vertices: [] }
    // Reject impossible array sizes rather than imposing an artwork resolution cap.
    if (!Number.isSafeInteger((cols + 1) * (rows + 1)) || (cols + 1) * (rows + 1) > 1000000)
      throw Error('控制点过多，请减少网格分段')
    for (let i = 0; i < (cols + 1) * (rows + 1); i++) {
      const v: Vertex = { x: track(), y: track(), weights: automatic(r, vertexPoint(m, i), c.bones ?? []) }
      m.vertices.push(v)
    }
    r.bindings = r.bindings.filter((b) => b.layer !== l.id)
    r.meshes = r.meshes.filter((b) => b !== prev)
    r.meshes.push(m)
    return m.vertices.length
  }
  const v = must(prev?.vertices[c.index], '请选择网格内的顶点')
  if (c.weights) {
    const sum = Object.values(c.weights).reduce((n, k) => n + k, 0)
    if (sum > 1.00001) throw Error('骨骼权重之和不能超过 100%')
    v.weights = Object.fromEntries(
      Object.entries(c.weights)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => [byBone(r, k).id, n]),
    )
  }
  setControl(p, v.x, c.offset?.[0], c)
  setControl(p, v.y, c.offset?.[1], c)
  return c.index
}
export type Grid = { cols: number; rows: number; bounds: Rect; src: Point[]; dst: Point[] }
export const grids = new WeakMap<Layer, Grid>()
export function gridAt(m: Mesh, pose: Map<string, BonePose>, p: Project, t: number): Grid {
  const src = m.vertices.map((_, i) => vertexPoint(m, i))
  const dst = m.vertices.map((v, i) => {
    const rest = src[i]
    let x = rest.x + value(v.x, t, p),
      y = rest.y + value(v.y, t, p)
    for (const [id, w] of Object.entries(v.weights)) {
      const bone = pose.get(id)
      if (!bone) throw Error('网格引用的骨骼不存在：' + id)
      const q = point(bone.m, rest.x, rest.y)
      x += w * (q.x - rest.x)
      y += w * (q.y - rest.y)
    }
    return { x, y }
  })
  return { src, dst, bounds: m.bounds, cols: m.cols, rows: m.rows }
}
export function bend(g: Grid, x: number, y: number) {
  const { bounds: r, cols, rows } = g
  const u = clamp(((x - r.x) / r.w) * cols, 0, cols),
    v = clamp(((y - r.y) / r.h) * rows, 0, rows)
  const a = Math.min(cols - 1, Math.floor(u)),
    b = Math.min(rows - 1, Math.floor(v)),
    i = b * (cols + 1) + a
  const fx = u - a,
    fy = v - b
  function add(index: number, k: number) {
    x += k * (g.dst[index].x - g.src[index].x)
    y += k * (g.dst[index].y - g.src[index].y)
  }
  if (fx + fy <= 1) {
    add(i, 1 - fx - fy)
    add(i + 1, fx)
    add(i + cols + 1, fy)
  } else {
    add(i + 1, 1 - fy)
    add(i + cols + 1, 1 - fx)
    add(i + cols + 2, fx + fy - 1)
  }
  return { x, y }
}
// Subdivide only where a Bézier/straight segment bends across weight cells.
// Drawing the deformed centre line *before* stroking preserves ink width.
function deform(s: Shape, g: Grid): Shape {
  const path = normalize(s.d)
  const chunks: string[] = []
  const limit = Math.max(0.01, Math.min(g.bounds.w / g.cols, g.bounds.h / g.rows) * 0.65)
  let start: Point = { x: 0, y: 0 }
  const line = (p: Point) => chunks.push('L' + p.x + ' ' + p.y)
  path.iterate((segment, _index, x, y) => {
    const op = segment[0],
      n = segment.slice(1) as number[]
    if (op === 'M') {
      start = { x: n[0], y: n[1] }
      const q = bend(g, start.x, start.y)
      chunks.push('M' + q.x + ' ' + q.y)
      return
    }
    const end = op === 'Z' ? start : { x: n.at(-2)!, y: n.at(-1)! }
    const sample = (t: number) => {
      const v = 1 - t
      const coord = (o: number, finish: number, i: number) =>
        op === 'C'
          ? v ** 3 * o + 3 * v * v * t * n[i] + 3 * v * t * t * n[i + 2] + t ** 3 * finish
          : op === 'Q'
            ? v * v * o + 2 * v * t * n[i] + t * t * finish
            : v * o + t * finish
      return bend(g, coord(x, end.x, 0), coord(y, end.y, 1))
    }
    function split(a: number, b: number, l: Point, r: Point, level: number) {
      const mid = (a + b) / 2,
        q = sample(mid)
      const diff = Math.hypot(q.x - (l.x + r.x) * 0.5, q.y - (l.y + r.y) * 0.5)
      if (
        level < 12 &&
        ((level < 2 && op === 'C') || diff > 0.04 || Math.hypot(l.x - r.x, l.y - r.y) > limit)
      ) {
        split(a, mid, l, q, level + 1)
        split(mid, b, q, r, level + 1)
      } else line(r)
    }
    split(0, 1, sample(0), sample(1), 0)
    if (op === 'Z') chunks.push('Z')
  })
  const moved = ([x, y]: [number, number]): [number, number] => {
    const q = bend(g, x, y)
    return [q.x, q.y]
  }
  return {
    ...s,
    d: chunks.join(''),
    gradient: s.gradient
      ? { ...s.gradient, from: moved(s.gradient.from), to: moved(s.gradient.to) }
      : undefined,
  }
}
export function skin(l: Layer, g: Grid) {
  grids.set(l, g)
  if (g.src.every((q, i) => q.x === g.dst[i].x && q.y === g.dst[i].y)) return
  l.cells = l.cells.map((c) => ({ ...c, paths: c.paths.map((s) => deform(s, g)) }))
}

const textures = new WeakMap<Bitmap, ImageData>()
function texture(bitmap: Bitmap) {
  let data = textures.get(bitmap)
  if (!data) {
    const c = canvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!
    c.drawImage(bitmap, 0, 0)
    data = c.getImageData(0, 0, bitmap.width, bitmap.height)
    textures.set(bitmap, data)
  }
  return data
}
let sheet: HTMLCanvasElement | undefined
// Inverse sample both triangles into one buffer; shared edges never accumulate
// transparent seams. Only the current render tile is allocated.
export function drawSkin(
  c: CanvasRenderingContext2D,
  g: Grid,
  m: Matrix,
  im: Bitmap,
  crop: readonly number[],
  r: Rect,
  pixel: boolean,
) {
  const { src, cols, rows } = g
  const dst = g.dst.map((q) => point(m, q.x, q.y)),
    tex = texture(im)
  const [ox, oy, iw, ih] = crop
  const w = c.canvas.width,
    h = c.canvas.height
  sheet ??= canvas(w, h)
  if (sheet.width !== w) sheet.width = w
  if (sheet.height !== h) sheet.height = h
  const ctx = sheet.getContext('2d')!,
    img = ctx.createImageData(w, h),
    out = img.data,
    t = tex.data
  function triangle(i: number, j: number, k: number) {
    const a = dst[i],
      b = dst[j],
      d = dst[k],
      s = src[i],
      u = src[j],
      v = src[k]
    const dx = b.x - a.x,
      dy = b.y - a.y,
      ex = d.x - a.x,
      ey = d.y - a.y,
      det = dx * ey - ex * dy
    if (Math.abs(det) < 1e-10) return
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, d.x))),
      x1 = Math.min(w, Math.ceil(Math.max(a.x, b.x, d.x)))
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, d.y))),
      y1 = Math.min(h, Math.ceil(Math.max(a.y, b.y, d.y)))
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const px = x + 0.5 - a.x,
          py = y + 0.5 - a.y
        const f = (px * ey - py * ex) / det,
          g = (py * dx - px * dy) / det
        if (f < -1e-8 || g < -1e-8 || f + g > 1.00000001) continue
        const X = ((s.x + (u.x - s.x) * f + (v.x - s.x) * g - r.x) / r.w) * iw
        const Y = ((s.y + (u.y - s.y) * f + (v.y - s.y) * g - r.y) / r.h) * ih
        if (X < 0 || X >= iw || Y < 0 || Y >= ih) continue
        const at = 4 * (y * w + x)
        if (pixel) {
          const pos = 4 * ((oy + Math.floor(Y)) * im.width + ox + Math.floor(X))
          out[at] = t[pos]
          out[at + 1] = t[pos + 1]
          out[at + 2] = t[pos + 2]
          out[at + 3] = t[pos + 3]
        } else {
          const ix = Math.floor(X - 0.5),
            iy = Math.floor(Y - 0.5),
            fx = X - 0.5 - ix,
            fy = Y - 0.5 - iy
          let rr = 0,
            gg = 0,
            bb = 0,
            aa = 0
          for (let k = 0; k < 4; k++) {
            const row = k >> 1,
              col = k & 1
            const pos = 4 * ((oy + clamp(iy + row, 0, ih - 1)) * im.width + ox + clamp(ix + col, 0, iw - 1))
            const a = (col ? fx : 1 - fx) * (row ? fy : 1 - fy) * t[pos + 3]
            rr += a * t[pos]
            gg += a * t[pos + 1]
            bb += a * t[pos + 2]
            aa += a
          }
          if (aa > 0) {
            out[at] = rr / aa
            out[at + 1] = gg / aa
            out[at + 2] = bb / aa
            out[at + 3] = aa
          }
        }
      }
  }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i
      triangle(a, a + 1, a + cols + 1)
      triangle(a + cols + 2, a + cols + 1, a + 1)
    }
  ctx.putImageData(img, 0, 0)
  c.save()
  c.resetTransform()
  c.drawImage(sheet, 0, 0)
  c.restore()
}
