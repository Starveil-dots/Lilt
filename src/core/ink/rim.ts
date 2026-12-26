import type { Layer, Project } from '../model'
import { canvas } from '../images'
import { inverse, mul, point, transform, value, type Matrix } from '../motion'
import { curve, canvasPath } from '../art'
import type { RimGroup } from './grade'
import { castContours, clearContours, flatSilhouette, type Solid } from './rim-rays'

type Draw = (l: Layer, c: CanvasRenderingContext2D, view: Matrix, casting?: boolean) => void
type Surface = (i: number, w: number, h: number) => CanvasRenderingContext2D
export const rimColor = '#ffc580'
export const rimAngle = 35
export const rimWidth = (p: Pick<Project, 'width' | 'height'>) =>
  Math.max(1, Math.min(p.width, p.height) * 0.018)

// Work in light coordinates: every vertical ray travels down from the
// source. Find the first solid span of the *whole character*, never an
// edge between its parts or the far side of a hole.
export function firstSurface(bytes: Uint8ClampedArray, w: number, h: number, width: number, opacity = 1) {
  const front = new Float64Array(w).fill(Infinity)
  const depth = new Float64Array(w)
  const last = new Uint8Array(w)
  const stride = w * 4
  let open = w
  for (let y = 0; y < h && open; y++) {
    let i = y * stride + 3
    for (let x = 0; x < w; x++, i += 4) {
      if (last[x]) continue
      const a = Math.min(255, bytes[i] / opacity)
      if (front[x] === Infinity) {
        if (a < 96) continue
        front[x] = y + 1 - a / 255 - (y ? bytes[i - stride] / (255 * opacity) : 0)
      } else if (a < 96 || y - front[x] >= width * 4) {
        depth[x] = y + a / 255 - front[x]
        last[x] = 1
        open--
      }
    }
  }
  for (let x = 0; x < w; x++) if (!last[x] && front[x] !== Infinity) depth[x] = h - front[x]
  return { front, depth }
}

// A strip projected along a ray naturally narrows as the face turns
// away. Taper it further at grazing angles and cap it on thin features.
export function bandWidth(front: Float64Array, depth: Float64Array, cap: number) {
  const n = front.length
  const width = new Float64Array(n)
  const span = Math.max(1, Math.round(cap * 0.28))
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(front[i])) continue
    const a = Math.max(0, i - span),
      b = Math.min(i + span, n - 1)
    const facing = (b - a) / Math.hypot(b - a, front[b] - front[a])
    if (!(facing > 0.19)) continue
    const fraction = Math.min(1, (facing - 0.19) / 0.47)
    width[i] =
      Math.min(cap * (0.38 + 0.62 * facing), depth[i] * 0.31) * fraction * fraction * (3 - 2 * fraction)
  }
  // Taper interrupted runs instead of joining them across abrupt changes
  // in depth. A discontinuity is a shadow boundary, not a vertical edge.
  for (const sign of [1, -1]) {
    let last = 0
    for (let i = sign > 0 ? 0 : n - 1; i < n && i >= 0; i += sign) {
      if (Math.abs(front[i] - front[i - sign]) > 5) last = 0
      last = width[i] = Math.min(width[i], last + 0.66)
    }
  }
  return width
}

function band(front: Float64Array, width: Float64Array, minLength: number) {
  const path = new Path2D()
  let begin = 0,
    any = false
  for (let x = 0; x < width.length; ) {
    if (width[x] < 0.04) {
      x++
      continue
    }
    begin = x
    do {
      x++
    } while (x < width.length && width[x] >= 0.04 && Math.abs(front[x] - front[x - 1]) < 5)
    if (x - begin < 2) continue
    if (minLength) {
      let length = 1
      for (let i = begin + 1; i < x && length < minLength; i++) length += Math.hypot(1, front[i] - front[i - 1])
      if (length < minLength) continue
    }
    any = true
    path.moveTo(begin + 0.5, front[begin] - 1)
    for (let i = begin; i < x; i++) path.lineTo(i + 0.5, front[i] + width[i])
    for (let i = x - 1; i >= begin; i--) path.lineTo(i + 0.5, front[i] - 1)
    path.closePath()
  }
  return any ? path : undefined
}

const projectors: HTMLCanvasElement[] = []
export function clearRims() {
  clearContours()
  for (const board of projectors) board.width = board.height = 1
  projectors.length = 0
}
function projection(
  p: Project,
  view: Matrix,
  w: number,
  h: number,
  angle: number,
  width: number,
  vector: boolean,
  minLength = 0,
) {
  const r = ((angle % 360) * Math.PI) / 180
  const u = Math.sin(r),
    v = Math.cos(r)
  const turn: Matrix = [u, -v, v, u, 0, 0]
  const margin = width * 4 + 3 + Math.min(minLength, Math.hypot(p.width, p.height))
  const bounds = (m: Matrix, a: number, b: number) => [
    point(m, 0, 0),
    point(m, a, 0),
    point(m, a, b),
    point(m, 0, b),
  ]
  const page = bounds(turn, p.width, p.height)
  const shown = bounds(mul(turn, inverse(view)), w, h)
  // Don't interpret the edge of a close-up as the edge of an object.
  // Cast the selected rays from beyond the original stage, even for a
  // one-frame crop or the zoomed annotation canvas.
  const left = Math.max(Math.min(...page.map((q) => q.x)), Math.min(...shown.map((q) => q.x))) - margin
  const right = Math.min(Math.max(...page.map((q) => q.x)), Math.max(...shown.map((q) => q.x))) + margin
  const top = Math.min(...page.map((q) => q.y)) - margin
  const bottom = Math.min(Math.max(...page.map((q) => q.y)), Math.max(...shown.map((q) => q.y))) + margin
  if (right <= left || bottom <= top) return
  // Analytic silhouettes only store the intersected edges. Keep the full
  // output density for large exports, independent of the raster work pad.
  const density = Math.max(1, Math.hypot(view[0], view[1]), Math.hypot(view[2], view[3]))
  const scale = vector
    ? Math.min(density, 65534 / (right - left))
    : Math.min(
        density,
        8188 / Math.max(right - left, bottom - top),
        Math.sqrt(12e6 / ((right - left) * (bottom - top))),
      )
  const x = Math.floor(left * scale),
    y = Math.floor(top * scale)
  const plane: Matrix = [u * scale, -v * scale, v * scale, u * scale, -x, -y]
  return { plane, cols: Math.ceil(right * scale) - x, rows: Math.ceil(bottom * scale) - y, cap: width * scale }
}

function beam(
  p: Project,
  group: RimGroup,
  view: Matrix,
  w: number,
  h: number,
  index: number,
  draw: Draw,
  opacity: number,
  solids?: Solid[],
): { path: Path2D | undefined; m: Matrix } | undefined {
  const { light } = group
  const angle = index ? light.fill!.angle : (light.angle ?? rimAngle)
  const width = Math.min(
    Math.hypot(p.width, p.height),
    (light.width ?? rimWidth(p)) * (index ? (light.fill!.scale ?? 0.55) : 1),
  )
  const frame = projection(p, view, w, h, angle, width, !!solids, light.minLength)
  if (!frame) return
  const { plane, cols, rows, cap } = frame
  const hit = solids && castContours(solids, plane, cols, rows)
  const minimum = (light.minLength ?? 0) * Math.hypot(plane[0], plane[1])
  if (hit)
    return {
      path: band(hit.front, bandWidth(hit.front, hit.depth, cap), minimum),
      m: mul(view, inverse(plane)),
    }
  if (solids) return beam(p, group, view, w, h, index, draw, opacity)
  const board = (projectors[index] ??= canvas(cols, rows))
  if (board.width !== cols) board.width = cols
  if (board.height !== rows) board.height = rows
  const c = board.getContext('2d', { willReadFrequently: true })!
  c.clearRect(0, 0, cols, rows)
  // Cast against the uncut body; mask the finished band at composition.
  for (const l of group.layers) draw(l, c, plane, true)
  const { front, depth } = firstSurface(c.getImageData(0, 0, cols, rows).data, cols, rows, cap, opacity)
  return { path: band(front, bandWidth(front, depth, cap), minimum), m: mul(view, inverse(plane)) }
}

export function renderRim(
  c: CanvasRenderingContext2D,
  p: Project,
  t: number,
  group: RimGroup,
  view: Matrix,
  surface: Surface,
  draw: Draw,
  interactive: boolean,
) {
  const { width: w, height: h } = c.canvas
  const { light, layers } = group
  const solids = interactive
    ? undefined
    : flatSilhouette(p, t, layers, Math.max(1, Math.hypot(view[0], view[1]), Math.hypot(view[2], view[3])))
  const opacity = solids
    ? 1
    : layers.reduce((a, l) => Math.max(a, Math.min(1, value(l.opacity, t, p) / 100)), 0)
  if (opacity === 0) return
  const rays = [beam(p, group, view, w, h, 0, draw, opacity, solids)]
  if (light.fill) rays.push(beam(p, group, view, w, h, 1, draw, opacity, solids))
  const lit = new Path2D()
  if (!rays.some((ray) => ray?.path)) return
  for (const ray of rays) if (ray?.path) lit.addPath(ray.path, new DOMMatrix(ray.m))
  const covered = surface(0, w, h)
  const selected = new Set(layers)
  const last = p.layers.indexOf(layers.at(-1)!)
  const first = p.layers.indexOf(layers[0])
  if (solids && p.layers.slice(first, last + 1).every((l) => !l.visible || selected.has(l))) {
    covered.fillStyle = '#fff'
    for (const s of solids) {
      covered.setTransform(...mul(view, s.matrix))
      covered.fill(canvasPath(s.shape), s.shape.rule ?? 'nonzero')
    }
    covered.resetTransform()
  } else
    for (let i = first; i <= last; i++) {
      const layer = p.layers[i]
      if (!layer.visible) continue
      if (selected.has(layer)) draw(layer, covered, view)
      else {
        // A foreground prop interleaved with character layers must not
        // receive their light or create a second rim around the cutout.
        const prop = surface(1, w, h)
        draw(layer, prop, view)
        covered.globalCompositeOperation = 'destination-out'
        covered.drawImage(prop.canvas, 0, 0)
        covered.globalCompositeOperation = 'source-over'
      }
    }
  covered.globalCompositeOperation = 'destination-out'
  covered.fillStyle = '#fff'
  for (const area of light.protect ?? []) {
    const layer = area.layer ? p.layers.find((l) => l.id === area.layer) : undefined
    if (area.layer && !layer) continue
    covered.setTransform(...(layer ? mul(view, transform(layer, p, t)) : view))
    covered.fill(curve(area.path))
  }
  covered.resetTransform()
  covered.globalCompositeOperation = 'source-in'
  covered.fillStyle = light.color ?? rimColor
  covered.fill(lit)
  c.save()
  c.globalCompositeOperation = 'source-atop'
  c.drawImage(covered.canvas, 0, 0)
  c.restore()
}
