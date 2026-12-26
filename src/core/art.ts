import svgpath from 'svgpath'
import { type Shape, type Point, clamp } from './model'
import { type Matrix, point, inverse, mul } from './motion'
import { pigment, pigmentAlpha } from './precision'

export type BrushKind = 'brush' | 'erase' | 'pixel' | 'line' | 'box' | 'oval'
export type Brush = {
  color: string
  fillColor: string
  width: number
  opacity: number
  fill: boolean
  pressure: boolean
  smooth: number
}
export const basicBrush: Brush = {
  color: '#ffe8a9',
  fillColor: '#83e0bc',
  width: 5,
  opacity: 100,
  fill: false,
  pressure: true,
  smooth: 0.7,
}
export type Sample = Point & { pressure: number }
const xy = ({ x, y }: Point) => x + ' ' + y
export function ellipse(x: number, y: number, rx: number, ry: number) {
  const u = rx * 0.5522847498307936,
    v = ry * 0.5522847498307936
  return `M${x - rx} ${y} C${x - rx} ${y - v} ${x - u} ${y - ry} ${x} ${y - ry} C${x + u} ${y - ry} ${x + rx} ${y - v} ${x + rx} ${y} C${x + rx} ${y + v} ${x + u} ${y + ry} ${x} ${y + ry} C${x - u} ${y + ry} ${x - rx} ${y + v} ${x - rx} ${y} Z`
}
export function rect(x: number, y: number, w: number, h: number) {
  return `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`
}
export function fitted(points: Point[], k = 0.7) {
  let path = 'M' + xy(points[0])
  if (k <= 0 || points.length < 3)
    return (
      path +
      points
        .slice(1)
        .map((p) => ' L' + xy(p))
        .join('')
    )
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 2] ?? points[0],
      b = points[i - 1],
      c = points[i],
      d = points[i + 1] ?? c
    const f = k / 6
    path += ` C${b.x + (c.x - a.x) * f} ${b.y + (c.y - a.y) * f} ${c.x - (d.x - b.x) * f} ${c.y - (d.y - b.y) * f} ${xy(c)}`
  }
  return path
}
function pressurePath(points: Sample[], b: Brush) {
  const left: Point[] = [],
    right: Point[] = []
  for (let i = 0; i < points.length; i++) {
    const a = points[i - 1] ?? points[i],
      z = points[i + 1] ?? points[i],
      p = points[i]
    const angle = Math.atan2(z.y - a.y, z.x - a.x)
    const radius = b.width * (0.055 + 0.445 * p.pressure)
    const dx = radius * Math.sin(angle),
      dy = -radius * Math.cos(angle)
    left.push({ x: p.x + dx, y: p.y + dy })
    right.push({ x: p.x - dx, y: p.y - dy })
  }
  return fitted(left, b.smooth) + ' ' + fitted(right.reverse(), b.smooth).replace('M', 'L') + ' Z'
}
function pixelPath(points: Point[], width: number) {
  let d = ''
  const size = Math.max(1, Math.round(width))
  const seen = new Set<string>()
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      a = points[i - 1] ?? p
    const count = Math.max(1, Math.ceil(Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y))))
    for (let j = 1; j <= count; j++) {
      const x = Math.floor(a.x + (p.x - a.x) * (j / count)) - Math.floor(size / 2)
      const y = Math.floor(a.y + (p.y - a.y) * (j / count)) - Math.floor(size / 2)
      const key = x + ',' + y
      if (!seen.has(key)) {
        seen.add(key)
        d += rect(x, y, size, size)
      }
    }
  }
  return d
}
export function drawStroke(points: Sample[], tool: BrushKind, b: Brush): Shape {
  const { width, color: stroke } = b,
    alpha = b.opacity / 100,
    a = points[0],
    z = points.at(-1)!
  const erase = tool === 'erase'
  if (tool === 'pixel') return { d: pixelPath(points, width), fill: stroke, alpha }
  if (points.length === 1 || (points.length === 2 && a.x === z.x && z.y === a.y))
    return { d: ellipse(a.x, a.y, width / 2, width / 2), fill: stroke, alpha, erase }
  const dx = z.x - a.x,
    dy = z.y - a.y
  if (tool === 'line') return { d: `M${xy(a)} L${xy(z)}`, stroke, width, alpha }
  if (tool === 'box' || tool === 'oval')
    return {
      d:
        tool === 'box'
          ? rect(a.x, a.y, dx, dy)
          : ellipse(a.x + dx / 2, a.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2)),
      stroke,
      width,
      alpha,
      fill: b.fill ? b.fillColor : undefined,
    }
  if (b.pressure && points.some((p) => p.pressure !== 0.5))
    return { d: pressurePath(points, b), fill: stroke, alpha, erase }
  return { d: fitted(points, b.smooth), stroke, width, alpha, erase }
}

export interface Handle extends Point {
  index: number
  sub: number
  control: boolean
  anchor?: Point
}
export function normalize(d: string) {
  return svgpath(d)
    .abs()
    .unarc()
    .unshort()
    .iterate((s, _i, x, y) => {
      if (s[0] === 'H') return [['L', s[1], y]]
      if (s[0] === 'V') return [['L', x, s[1]]]
    })
}
export function handles(d: string) {
  const out: Handle[] = []
  normalize(d).iterate((s, index, x, y) => {
    const a = s.slice(1) as number[]
    for (let i = 0; i < a.length; i += 2) {
      const control = i + 2 < a.length
      const anchor = control ? (i === 0 ? { x, y } : { x: a.at(-2)!, y: a.at(-1)! }) : undefined
      out.push({ x: a[i], y: a[i + 1], control, index, sub: i + 1, anchor })
    }
  })
  return out
}
export function updateHandle(d: string, h: Handle, x: number, y: number) {
  const path = normalize(d)
  const s = path.segments[h.index]
  if (!s) return d
  const dx = x - h.x,
    dy = y - h.y
  s[h.sub] = x
  s[h.sub + 1] = y
  if (!h.control) {
    if (s[0] === 'M') {
      const end = path.segments.findIndex((s, i) => i > h.index && ['Z', 'z', 'M'].includes(s[0]))
      const last = path.segments[end - 1]
      if (end > h.index + 1 && path.segments[end][0] !== 'M' && last.at(-2) === h.x && last.at(-1) === h.y) {
        last[last.length - 2] = x
        last[last.length - 1] = y
        if (last[0] === 'C') {
          last[3] += dx
          last[4] += dy
        }
      }
    }
    if (s[0] === 'C') {
      s[3] += dx
      s[4] += dy
    }
    const next = path.segments[h.index + 1]
    if (next?.[0] === 'C') {
      next[1] += dx
      next[2] += dy
    }
  }
  return path.toString()
}
export function shiftPath(d: string, x: number, y: number) {
  return svgpath(d).translate(x, y).toString()
}
export function hitPath(c: CanvasRenderingContext2D, paths: Shape[], p: Point, r: number) {
  c.save()
  c.resetTransform()
  try {
    for (let i = paths.length - 1; i >= 0; i--) {
      const s = paths[i],
        path = canvasPath(s)
      if ((s.fill || s.gradient) && c.isPointInPath(path, p.x, p.y, s.rule ?? 'nonzero')) return i
      c.lineWidth = (s.width ?? 1) + r * 2
      if (c.isPointInStroke(path, p.x, p.y)) return i
    }
  } finally {
    c.restore()
  }
  return -1
}
const compiled = new WeakMap<Shape, Path2D>()
const curves = new Map<string, Path2D>()
let bytes = 0
export function curve(d: string) {
  const existing = curves.get(d)
  if (existing) return existing
  const path = new Path2D(d)
  if (d.length > 300) {
    bytes += d.length
    curves.set(d, path)
    while (bytes > 12000000 && curves.size > 1) {
      const first = curves.keys().next().value!
      bytes -= first.length
      curves.delete(first)
    }
  }
  return path
}
export function canvasPath(s: Shape) {
  if (!compiled.has(s)) compiled.set(s, curve(s.d))
  return compiled.get(s)!
}
// Canvas reuses an arc's flattened coverage at later zooms. A thumbnail
// taken after a full-resolution frame must match one taken before it.
// Keep the geometry cache, with one bounded paint variant per arc.
const arcRaster = new WeakMap<Path2D, { basis: Matrix; rendered: Path2D } | null>()
function paintPath(s: Shape, basis: Matrix | undefined) {
  const source = canvasPath(s)
  if (!basis) return source
  const prev = arcRaster.get(source)
  if (prev === null) return source
  if (
    prev &&
    prev.basis[0] === basis[0] &&
    prev.basis[1] === basis[1] &&
    prev.basis[2] === basis[2] &&
    prev.basis[3] === basis[3]
  )
    return prev.rendered
  if (!prev && !/[Aa]/.test(s.d)) {
    arcRaster.set(source, null)
    return source
  }
  const rendered = prev ? new Path2D(s.d) : source
  arcRaster.set(source, { basis, rendered })
  return rendered
}
const boxes = new WeakMap<Path2D, { x: number; y: number; w: number; h: number }>()
export function shapeBox(s: Shape) {
  // Béziers stay within their control hull. For arcs, don't assume a
  // cubic approximation is conservative enough to crop the original.
  if (/[Aa]/.test(s.d)) return
  const path = canvasPath(s)
  let b = boxes.get(path)
  if (!b) {
    let x = Infinity,
      y = Infinity,
      right = -Infinity,
      bottom = -Infinity
    normalize(s.d).iterate((seg) => {
      for (let i = 1; i < seg.length; i += 2) {
        const u = Number(seg[i]),
          v = Number(seg[i + 1])
        x = Math.min(x, u)
        y = Math.min(y, v)
        right = Math.max(right, u)
        bottom = Math.max(bottom, v)
      }
    })
    if (!Number.isFinite(x + y + right + bottom)) return
    b = { x, y, w: right - x, h: bottom - y }
    boxes.set(path, b)
  }
  if (!s.stroke) return b
  const pad = (s.width ?? 1) * (s.join === 'miter' ? (s.miterLimit ?? 10) : 1)
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }
}
export function deviceBox(shape: Shape, m: Matrix) {
  const bounds = shapeBox(shape)
  if (!bounds) return
  const [a, b, c, d, e, f] = shape.matrix ? mul(m, shape.matrix) : m
  const u = a * bounds.x + c * bounds.y + e,
    v = b * bounds.x + d * bounds.y + f
  return {
    x: u + Math.min(0, a * bounds.w) + Math.min(0, c * bounds.h),
    y: v + Math.min(0, b * bounds.w) + Math.min(0, d * bounds.h),
    right: u + Math.max(0, a * bounds.w) + Math.max(0, c * bounds.h),
    bottom: v + Math.max(0, b * bounds.w) + Math.max(0, d * bounds.h),
  }
}
export function placeShape(c: CanvasRenderingContext2D, s: Shape) {
  if (s.clips)
    for (const clip of s.clips) {
      const basis = clip.matrix ? c.getTransform() : null
      if (clip.matrix) c.transform(...clip.matrix)
      c.clip(curve(clip.d), clip.rule ?? 'nonzero')
      if (basis) c.setTransform(basis)
    }
  if (s.matrix) c.transform(...s.matrix)
  if (s.clip) for (const d of typeof s.clip === 'string' ? [s.clip] : s.clip) c.clip(curve(d))
}
function solid(c: CanvasRenderingContext2D, color: string, alpha: number) {
  // Skia culls a solid with sub-byte opacity before rasterisation. A
  // constant shader keeps even a 0.001 wash alive in the float buffer.
  if (alpha * pigmentAlpha(color) < 1 / 255 && alpha > 0) {
    c.globalAlpha = 1
    const g = c.createLinearGradient(0, 0, 1, 0)
    const ink = pigment(color, alpha)
    g.addColorStop(0, ink)
    g.addColorStop(1, ink)
    return g
  }
  c.globalAlpha = alpha
  return color
}
export function paint(c: CanvasRenderingContext2D, s: Shape, m?: Matrix, deviceWidth?: number) {
  c.save()
  placeShape(c, s)
  if (s.matrix && m) m = mul(m, s.matrix)
  let p: Path2D,
    scale = 1,
    ox = 0,
    oy = 0
  if (m && Math.max(Math.abs(m[4]), Math.abs(m[5]), (Math.abs(m[0]) + Math.abs(m[3])) * 1024) > 262144) {
    // Path2D stores floats. Rebase about the visible tile in JS doubles first.
    const x = c.canvas.width / 2,
      y = c.canvas.height / 2
    const origin = point(inverse(m), x, y)
    ox = origin.x
    oy = origin.y
    scale = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]))
    c.setTransform(m[0] / scale, m[1] / scale, m[2] / scale, m[3] / scale, x, y)
    p = new Path2D(svgpath(s.d).translate(-origin.x, -origin.y).scale(scale).toString())
  } else p = paintPath(s, m)
  const alpha = c.globalAlpha * clamp(s.alpha ?? 1, 0, 1)
  const fillAlpha = alpha * (s.fillAlpha ?? 1)
  if (s.erase) c.globalCompositeOperation = 'destination-out'
  else if (s.blend) c.globalCompositeOperation = s.blend
  function gradient(g: NonNullable<Shape['gradient']>, fillAlpha: number) {
    const { kind, from, to, stops } = g
    const x = (from[0] - ox) * scale,
      y = (from[1] - oy) * scale,
      u = (to[0] - ox) * scale,
      v = (to[1] - oy) * scale
    const grad =
      kind === 'linear'
        ? c.createLinearGradient(x, y, u, v)
        : c.createRadialGradient(x, y, 0, x, y, Math.hypot(u - x, v - y))
    const fold = fillAlpha < 1 / 255 ? fillAlpha : 1
    c.globalAlpha = fold === 1 ? fillAlpha : 1
    for (const [at, color, a] of stops) grad.addColorStop(at, pigment(color, (a ?? 1) * fold))
    return x === u && y === v ? solid(c, stops[0][1], fillAlpha * (stops[0][2] ?? 1)) : grad
  }
  if (s.gradient) {
    c.fillStyle = gradient(s.gradient, fillAlpha)
    c.fill(p, s.rule ?? 'nonzero')
  } else if (s.fill) {
    c.fillStyle = solid(c, s.fill, fillAlpha)
    c.fill(p, s.rule ?? 'nonzero')
  }
  if (s.stroke) {
    c.lineWidth = (s.width ?? 1) * scale
    const strength = alpha * (s.strokeAlpha ?? 1)
    c.strokeStyle = s.strokeGradient ? gradient(s.strokeGradient, strength) : solid(c, s.stroke, strength)
    if (s.dash) {
      c.setLineDash(s.dash.map((n) => n * scale))
      c.lineDashOffset = (s.dashOffset ?? 0) * scale
    }
    if (s.miterLimit) c.miterLimit = s.miterLimit
    c.lineCap = s.cap ?? 'round'
    c.lineJoin = s.join ?? 'round'
    if (deviceWidth !== undefined) {
      const outline = new Path2D()
      outline.addPath(p, c.getTransform())
      c.resetTransform()
      c.lineWidth = (s.width ?? 1) * deviceWidth
      c.stroke(outline)
    } else c.stroke(p)
  }
  c.restore()
}
