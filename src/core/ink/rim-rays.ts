import { normalize } from '../art'
import { activeCell, type Layer, type Project, type Shape } from '../model'
import { localPaths } from '../morph'
import { identity, mul, transform, value, type Matrix } from '../motion'
import { looks } from '../production/look'
import { grids } from '../production/rigmesh'
import { finishes } from './grade'

// A flat character is usually a few filled contours with many shaded
// patches clipped to those same contours. Cast directly against the
// geometry. Masks, holes, strokes, images and warps use the compositor.
export type Solid = Contour & { matrix: Matrix; shape: Shape }
type Contour = { points: Float64Array; clockwise: boolean }
const contours = new Map<string, Contour | null>()
let retained = 0
export function clearContours() {
  retained = 0
  contours.clear()
}
function parseContour(d: string, scale: number): Contour | null {
  const path = normalize(d)
  if (path.err) return null
  const pts: number[] = []
  let closed = false
  const tolerance = 0.08 / scale
  // De Casteljau subdivision to a fraction of a display pixel. Use the
  // original curve (not these segments) for clipping the final pigment.
  function cubic(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
    depth = 0,
  ): boolean {
    if (pts.length > 131072 || depth > 18) return false
    const flat = Math.max(
      Math.abs(3 * bx - 2 * ax - dx),
      Math.abs(3 * by - 2 * ay - dy),
      Math.abs(3 * cx - ax - 2 * dx),
      Math.abs(3 * cy - ay - 2 * dy),
    )
    if (flat <= tolerance * 2) {
      pts.push(dx, dy)
      return true
    }
    const e = (ax + bx) / 2,
      f = (ay + by) / 2,
      g = (bx + cx) / 2,
      h = (by + cy) / 2,
      i = (cx + dx) / 2,
      j = (cy + dy) / 2
    const k = (e + g) / 2,
      l = (f + h) / 2,
      m = (g + i) / 2,
      n = (h + j) / 2,
      x = (k + m) / 2,
      y = (l + n) / 2
    return cubic(ax, ay, e, f, k, l, x, y, depth + 1) && cubic(x, y, m, n, i, j, dx, dy, depth + 1)
  }
  for (const seg of path.segments) {
    const op = seg[0],
      a = seg.slice(1) as number[]
    if (closed || (op === 'M' && pts.length)) return null
    if (op === 'M' || op === 'L') pts.push(a[0], a[1])
    else if (op === 'C' || op === 'Q') {
      const x = pts.at(-2)!,
        y = pts.at(-1)!
      if (
        op === 'C'
          ? !cubic(x, y, a[0], a[1], a[2], a[3], a[4], a[5])
          : !cubic(
              x,
              y,
              (x + 2 * a[0]) / 3,
              (y + 2 * a[1]) / 3,
              (a[2] + 2 * a[0]) / 3,
              (a[3] + 2 * a[1]) / 3,
              a[2],
              a[3],
            )
      )
        return null
    } else if (op === 'Z') closed = true
    else return null
  }
  if (pts.length < 6 || !pts.every(Number.isFinite)) return null
  let area = 0
  for (let j = pts.length - 2, i = 0; i < pts.length; j = i, i += 2)
    area += pts[j] * pts[i + 1] - pts[i] * pts[j + 1]
  return area ? { points: Float64Array.from(pts), clockwise: area > 0 } : null
}
function contour(d: string, scale: number) {
  // A higher-density approximation is still a *different* polygon.
  // Zooming before export must not change the result at export scale.
  const density = 2 ** Math.ceil(Math.log2(Math.max(4, scale)))
  const key = /[AaCcQqSsTt]/.test(d) ? density + ':' + d : d
  if (contours.has(key)) return contours.get(key)
  const outline = parseContour(d, density)
  contours.set(key, outline)
  retained += key.length + (outline?.points.length ?? 0)
  while (contours.size > 3000 || retained > 2e6) {
    const first = contours.keys().next().value!
    retained -= first.length + (contours.get(first)?.points.length ?? 0)
    contours.delete(first)
  }
  return outline
}
function opacity(c: string) {
  return c.length === 9 ? parseInt(c.slice(7), 16) / 255 : c.length === 5 ? parseInt(c[4], 16) / 15 : 1
}
// A clipped detail (e.g. the pupil) can be well inside a different
// opaque contour than its immediate clip. Prove containment before
// ignoring it: no edge crosses its control box, and the box is inside.
function insideBody(d: string, m: Matrix, solids: Solid[], first: number) {
  if (/[Aa]/.test(d)) return false
  const path = normalize(d)
  if (path.err) return false
  const [a, b, c, h, e, f] = m
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const seg of path.segments)
    for (let i = 1; i < seg.length; i += 2) {
      const u = +seg[i],
        v = +seg[i + 1],
        x = a * u + c * v + e,
        y = b * u + h * v + f
      left = Math.min(left, x - 0.5)
      right = Math.max(right, x + 0.5)
      top = Math.min(top, y - 0.5)
      bottom = Math.max(bottom, y + 0.5)
    }
  if (!Number.isFinite(left + top + right + bottom)) return false
  loop: for (let i = first; i < solids.length; i++) {
    const {
      points: q,
      matrix: [a, b, c, d, e, f],
    } = solids[i]
    let x = q.at(-2)! * a + q.at(-1)! * c + e,
      y = q.at(-2)! * b + q.at(-1)! * d + f
    let inside = false
    for (let j = 0; j < q.length; j += 2) {
      const u = q[j] * a + q[j + 1] * c + e,
        v = q[j] * b + q[j + 1] * d + f
      if (
        Math.max(x, u) >= left &&
        Math.min(x, u) <= right &&
        Math.max(y, v) >= top &&
        Math.min(y, v) <= bottom
      ) {
        const dx = u - x,
          dy = v - y
        const min = dx * ((dx > 0 ? top : bottom) - y) - dy * ((dy > 0 ? right : left) - x)
        const max = dx * ((dx > 0 ? bottom : top) - y) - dy * ((dy > 0 ? left : right) - x)
        if (min <= 0 && max >= 0) continue loop
      }
      const crosses = y > top ? v <= top : v > top
      if (crosses && left < x + ((u - x) * (top - y)) / (v - y)) inside = !inside
      x = u
      y = v
    }
    if (inside) return true
  }
  return false
}
export function flatSilhouette(p: Project, t: number, layers: Layer[], scale = 1) {
  const out: Solid[] = []
  for (const l of layers) {
    const alpha = value(l.opacity, t, p)
    if (alpha <= 0) continue
    if (alpha < 100 || l.image || l.pins.length || looks.has(l) || grids.has(l) || finishes.get(l)?.cuts.length)
      return
    const world = transform(l, p, t)
    const opaque = new Map<string, Matrix>()
    const first = out.length
    for (const s of localPaths(l, p, t, activeCell(l, t))) {
      if (s.erase || s.stroke) return
      if (
        s.clips?.some((c) => {
          const base = opaque.get(c.d)
          const m = c.matrix ?? identity
          return base?.every((v, i) => m[i] === v)
        })
      )
        continue
      const pigment = s.gradient
        ? s.gradient.stops.reduce((a, k) => Math.min(a, opacity(k[1]) * (k[2] ?? 1)), 1)
        : s.fill
          ? opacity(s.fill)
          : 0
      const strength = (s.alpha ?? 1) * (s.fillAlpha ?? 1) * pigment
      // Very faint decorative strokes inside a clipping mask, such as
      // a glow, must not become a new opaque light blocker.
      if (strength < 0.375 && s.clips?.length && !s.gradient) continue
      const matrix = s.matrix ? mul(world, s.matrix) : world
      if (strength < 1 || s.clip || s.clips?.length) {
        if (insideBody(s.d, matrix, out, first)) continue
        return
      }
      const q = contour(
        s.d,
        scale * Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3])),
      )
      if (!q) return
      opaque.set(s.d, s.matrix ?? identity)
      out.push({ ...q, matrix, shape: s })
    }
  }
  return out
}
const ascending = (a: number, b: number) => Math.abs(a) - Math.abs(b) || b - a
export function castContours(solids: Solid[], plane: Matrix, cols: number, rows: number) {
  const spans = Array.from({ length: cols }, () => [] as number[])
  let budget = 512 * 1024
  for (const s of solids) {
    const [a, b, c, d, x, y] = mul(plane, s.matrix)
    const det = a * d - b * c
    if (Math.abs(det) < 1e-17) continue
    const forward = det > 0 ? s.clockwise : !s.clockwise
    const pts = s.points
    let u = pts.at(-2)! * a + pts.at(-1)! * c + x,
      v = pts.at(-2)! * b + pts.at(-1)! * d + y
    for (let i = 0; i < pts.length; i += 2) {
      const r = pts[i] * a + pts[i + 1] * c + x,
        z = pts[i] * b + pts[i + 1] * d + y
      const first = Math.max(0, Math.ceil(Math.min(u, r) - 0.5))
      const end = Math.min(cols, Math.ceil(Math.max(u, r) - 0.5))
      if (end > first) {
        budget -= end - first
        if (budget < 0) return
        const slope = (z - v) / (r - u)
        const sign = (r > u ? forward : !forward) ? 1 : -1
        for (let k = first; k < end; k++) {
          const h = v + (k + 0.5 - u) * slope
          spans[k].push(sign * (1 + Math.max(0, Math.min(rows, h))))
        }
      }
      u = r
      v = z
    }
  }
  const front = new Float64Array(cols).fill(Infinity)
  const depth = new Float64Array(cols)
  for (let i = 0; i < cols; i++) {
    const hits = spans[i]
    if (!hits.length) continue
    hits.sort(ascending)
    let count = 0,
      start = 0
    for (const v of hits) {
      if (!count) start = Math.abs(v) - 1
      count += v > 0 ? 1 : -1
      if (count < 0) return
      if (!count && -v - 1 > start + 0.1) {
        front[i] = start
        depth[i] = -v - 1 - start
        break
      }
    }
  }
  return { front, depth }
}
