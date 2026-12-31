import { deviceBox, paint } from '../art'
import { canvas } from '../images'
import { activeCell, type Project, type Layer, type Shape } from '../model'
import { mul, transform, type Matrix, value } from '../motion'
import { faint, floatContext, translucent } from '../precision'
import { looks } from '../production/look'
import { sizeCanvas } from '../deform'
import { finishes } from './grade'

type Run = { end: number; x: number; y: number; w: number; h: number }
export type Washes = Map<Layer, Map<number, Run>>

// A few small glows or shadow strokes should not force the whole animation
// onto the CPU. Resolve each continuous source-over run once, at device
// resolution. Dense, interleaved or backdrop-dependent art uses the full
// float frame. Bounds are an optimisation, never an approximation of a path.
export function localWashes(p: Project, t: number, view: Matrix, w: number, h: number) {
  const plan: Washes = new Map()
  let pixels = 0,
    count = 0
  for (const l of p.layers) {
    if (!l.visible) continue
    const opacity = value(l.opacity, t, p)
    if (opacity <= 0) continue
    if (l.blend !== 'source-over' || opacity !== 100 || (l.morph && l.morph !== 'hold')) return
    const paths = activeCell(l, t).paths
    if (!paths.some(translucent)) continue
    if (
      l.image ||
      l.pins.length ||
      l.live?.clip ||
      looks.has(l) ||
      finishes.get(l)?.cuts.length ||
      paths.some((s) => s.erase || s.blend || (s as Shape).sprite)
    )
      return
    const m = mul(view, transform(l, p, t))
    const runs = new Map<number, Run>()
    plan.set(l, runs)
    for (let i = 0; i < paths.length; ) {
      if (!translucent(paths[i])) {
        i++
        continue
      }
      if (++count > 6) return
      const first = i
      let x = w,
        y = h,
        right = 0,
        bottom = 0
      do {
        const bounds = deviceBox(paths[i++], m)
        if (!bounds || i - first > 128) return
        x = Math.min(x, bounds.x)
        y = Math.min(y, bounds.y)
        right = Math.max(right, bounds.right)
        bottom = Math.max(bottom, bounds.bottom)
      } while (i < paths.length && translucent(paths[i]))
      x = Math.max(0, Math.floor(x) - 2)
      y = Math.max(0, Math.floor(y) - 2)
      const width = Math.min(w, Math.ceil(right) + 2) - x
      const height = Math.min(h, Math.ceil(bottom) + 2) - y
      pixels += width * height
      if (!Number.isFinite(pixels) || pixels > (w * h) / 4) return
      runs.set(first, { end: i, x, y, w: width, h: height })
    }
  }
  return plan
}

let wash: HTMLCanvasElement | undefined
// Add thin washes on transparent black before bringing in the backdrop.
// The small increments now stay above the half-float spacing. Over,
// multiply and screen are associative *within their own mode*. Keep
// each path's coverage, order and clip; never merge the path geometry.
export function paintWash(
  c: CanvasRenderingContext2D,
  paths: Shape[],
  i: number,
  m: Matrix,
  width?: number,
  area?: Run,
) {
  const blend = paths[i].blend
  let end = area?.end ?? i + 1
  if (!area) {
    while (end < paths.length && end - i < 128 && paths[end].blend === blend && faint(paths[end])) end++
    if (end - i < 8) return i
  }
  const { x, y, w, h } = area ?? { x: 0, y: 0, w: c.canvas.width, h: c.canvas.height }
  const surface = (wash ??= canvas(w, h))
  // Keep one reusable surface for small disconnected runs.
  const side = (n: number, old: number) => (area ? Math.max(Math.min(old, 1024), Math.ceil(n / 64) * 64) : n)
  sizeCanvas(surface, side(w, surface.width), side(h, surface.height))
  const g = floatContext(surface)
  g.resetTransform()
  g.clearRect(0, 0, w, h)
  const local: Matrix = [m[0], m[1], m[2], m[3], m[4] - x, m[5] - y]
  g.setTransform(...local)
  for (let j = i; j < end; j++) paint(g, paths[j], local, width)
  c.save()
  c.resetTransform()
  if (blend) c.globalCompositeOperation = blend
  c.drawImage(surface, 0, 0, w, h, x, y, w, h)
  c.restore()
  return end
}
