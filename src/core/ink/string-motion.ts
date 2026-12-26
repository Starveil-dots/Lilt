import { clamp, type Point, type Project } from '../model'
import type { Cord } from './schema'

export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
export const between = (a: Point, b: Point, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
})

/** Arc length, not control point index. Coincident contacts cost no length. */
export function polyline(points: Point[]) {
  const offsets = [0]
  for (let i = 1; i < points.length; i++) offsets.push(offsets[i - 1] + distance(points[i - 1], points[i]))
  const length = offsets.at(-1)!
  const at = (u: number) => {
    const s = clamp(u, 0, 1) * length
    let lo = 0,
      hi = points.length - 1
    while (hi - lo > 1) {
      const k = (lo + hi) >> 1
      if (offsets[k] <= s) lo = k
      else hi = k
    }
    return between(points[lo], points[hi], (s - offsets[lo]) / (offsets[hi] - offsets[lo] || 1))
  }
  return { length, at }
}

// Match the centre of the quadratic ribbons used by the renderer. Include
// actual corners so that a spark never floats across the inside of a step.
export function centreline(points: Point[], corners?: Set<number>) {
  if (points.length < 3) return points
  const curve: Point[] = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const q = points[i],
      a = between(points[i - 1], q, 0.5),
      b = between(q, points[i + 1], 0.5)
    if (i === 1) curve.push(a)
    if (corners?.has(i)) curve.push(q)
    else {
      const steps = Math.min(24, Math.ceil(Math.sqrt(distance(q, between(a, b, 0.5)) * 3)))
      for (let j = 1; j < steps; j++) {
        const t = j / steps
        curve.push(between(between(a, q, t), between(q, b, t), t))
      }
    }
    curve.push(b)
  }
  curve.push(points.at(-1)!)
  return curve
}

type Half = { p: Point[]; v: Point[]; rest: number[] }
type Pair = [Half, Half]
type Ends = [Point, Point]
const cache = new WeakMap<Project, Map<string, Map<number, Pair>>>()
export function forgetSplits(root: Project) {
  cache.delete(root)
}

function release(last: Point[], before: Point[], c: Cord, fps: number): Pair {
  const cut = c.break!
  const line = polyline(last),
    past = polyline(before)
  function half(from: number) {
    const span = cut.at - from
    const n = Math.max(6, Math.ceil(Math.max(32, c.segments) * Math.abs(span)))
    const p = Array.from({ length: n + 1 }, (_, i) => line.at(from + (span * i) / n))
    const speed = Math.min(c.maxSpeed, line.length * 5.5) * (cut.snap ?? 1)
    const v = p.map((b, i) => {
      const u = i / n,
        old = past.at(from + span * u)
      const a = p[Math.max(0, i - 1)],
        d = p[Math.min(n, i + 1)],
        len = distance(a, d) || 1
      const tx = (d.x - a.x) / len,
        ty = (d.y - a.y) / len
      // Tip-first impulse plus a transverse kick. The two waves travel
      // inward from the cut, not as rotations of two rigid segments.
      const kick = speed * u * u
      return {
        x: (b.x - old.x) * fps - kick * (tx * 0.78 + ty * 0.8),
        y: (b.y - old.y) * fps + kick * (tx * 0.8 - ty * 0.78),
      }
    })
    return { p, v, rest: p.slice(1).map((a, i) => distance(a, p[i])) }
  }
  return [half(0), half(1)]
}

function step(prev: Half, root: Point, c: Cord, dt: number): Half {
  const { rest } = prev
  const p = [root],
    v = [{ x: 0, y: 0 }]
  const damping = Math.exp(-(1.1 + 6 * c.drag) * dt)
  for (let i = 1; i < prev.p.length; i++) {
    const a = prev.p[i],
      u = prev.v[i]
    const center = between(prev.p[i - 1], prev.p[i + 1] ?? a, 0.5)
    const stiffness = i === rest.length ? 0 : c.stiffness * 950
    p.push({
      x: a.x + u.x * dt * damping + (c.wind + (center.x - a.x) * stiffness) * dt * dt,
      y: a.y + u.y * dt * damping + (c.gravity + (center.y - a.y) * stiffness) * dt * dt,
    })
  }
  // Project the length constraints, anchoring the hand but not the cut.
  const bend = 1 - Math.exp(-dt * (0.7 + c.stiffness * 11))
  for (let j = 0; j < 8; j++) {
    // Resist alternating kinks near a fast pin without straightening
    // the travelling wave. Forward/backward passes avoid directional bias.
    for (let k = 1; k < p.length - 1; k++) {
      const i = j % 2 ? p.length - 1 - k : k
      const a = p[i - 1],
        b = p[i],
        d = p[i + 1]
      const u = (b.x - a.x) * (d.x - b.x) + (b.y - a.y) * (d.y - b.y)
      const strength = u < rest[i - 1] * rest[i] * 0.5 ? Math.min(0.7, 0.15 + bend * 3) : bend
      b.x += ((a.x + d.x) * 0.5 - b.x) * strength
      b.y += ((a.y + d.y) * 0.5 - b.y) * strength
    }
    for (let k = 1; k < p.length; k++) {
      const i = j % 2 ? p.length - k : k
      const a = p[i - 1],
        b = p[i],
        d = distance(a, b)
      if (d < 1e-8) continue
      const scale = (1 - rest[i - 1] / d) * (i === 1 ? 1 : 0.5)
      const x = (b.x - a.x) * scale,
        y = (b.y - a.y) * scale
      if (i > 1) {
        a.x += x
        a.y += y
      }
      b.x -= x
      b.y -= y
    }
  }
  for (let i = 1; i < p.length; i++) {
    const a = prev.p[i],
      b = p[i]
    const k = Math.min(1 / dt, c.maxSpeed / (distance(a, b) || 1))
    v.push({ x: (b.x - a.x) * k, y: (b.y - a.y) * k })
  }
  return { p, v, rest }
}

export function splitAtFrame(
  root: Project,
  key: string,
  c: Cord,
  t: number,
  fps: number,
  initial: () => [Point[], Point[]],
  pins: (t: number) => Ends,
) {
  const fire = c.break!.t
  let map = cache.get(root)
  if (!map) {
    map = new Map()
    cache.set(root, map)
  }
  let states = map.get(key)
  if (!states) {
    const [last, before] = initial()
    states = new Map([[0, release(last, before, c, fps)]])
    map.set(key, states)
  }
  const advance = (old: Pair, n: number, span: number): Pair => {
    const fixed = pins(fire + n)
    const steps = Math.max(1, Math.ceil((120 * span) / fps))
    const dt = span / fps / steps
    let next = old
    for (let i = 1; i <= steps; i++) {
      const solve = (k: 0 | 1) => step(next[k], between(old[k].p[0], fixed[k], i / steps), c, dt)
      next = [solve(0), solve(1)]
    }
    return next
  }
  const tick = Math.floor(t - fire + 1e-8)
  let n = tick
  while (!states.has(n) && n > 0) n--
  let pair = states.get(n)!
  while (n < tick) {
    pair = advance(pair, ++n, 1)
    if (n % 12 === 0 || n === tick) states.set(n, pair)
    if (states.size > 320)
      for (const old of states.keys())
        if (old !== 0) {
          states.delete(old)
          break
        }
  }
  if (t - fire - tick > 1e-8) pair = advance(pair, t - fire, t - fire - tick)
  return [pair[0].p, pair[1].p.slice().reverse()]
}

/** Flat swept surface, not a stack of semi-transparent ghost lines. */
export function sweep(prior: Point[], current: Point[]) {
  const a = polyline(prior),
    b = polyline(current)
  const n = Math.max(16, Math.min(160, Math.max(prior.length, current.length)))
  const outline: Point[] = []
  for (let i = 0; i <= n; i++) outline.push(b.at(i / n))
  for (let i = n - 1; i > 0; i--) {
    const u = i / n
    outline.push(between(b.at(u), a.at(u), Math.min(1, 6 * u, 6 * (1 - u))))
  }
  return 'M' + outline.map((q) => q.x + ' ' + q.y).join('L') + 'Z'
}
