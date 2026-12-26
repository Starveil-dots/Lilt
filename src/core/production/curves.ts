import { type Bezier, type Track, type Key, near, clamp, track } from '../model'
import { type Clock, value, defaultBezier } from '../motion'
type Point = [number, number]
const xy = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
const tangents = (a: Key): Bezier => (a.ease === 'smooth' ? [1 / 3, 0, 2 / 3, 1] : (a.curve ?? defaultBezier))
function remap(left: Point, a: Point, b: Point, right: Point): Bezier {
  const dx = right[0] - left[0],
    dy = right[1] - left[1]
  if (Math.abs(dy) < 1e-12 || dx < 1e-12) return [0, 0, 1, 1]
  return [
    clamp((a[0] - left[0]) / dx, 0, 1),
    (a[1] - left[1]) / dy,
    clamp((b[0] - left[0]) / dx, 0, 1),
    (b[1] - left[1]) / dy,
  ]
}
// Split the velocity curve, not just its value. Outside an inserted hold or
// retimed interval the original movement then remains identical at subframes.
function divide(a: Key, b: Key, time: number): [Key, Key] {
  const u = (time - a.t) / (b.t - a.t)
  if (a.ease === 'linear' || a.ease === 'hold')
    return [a, { t: time, v: a.ease === 'hold' ? a.v : a.v + u * (b.v - a.v), ease: a.ease }]
  const [x1, y1, x2, y2] = tangents(a)
  const origin: Point = [0, 0],
    end: Point = [1, 1],
    p1: Point = [x1, y1],
    p2: Point = [x2, y2]
  let lo = 0,
    hi = 1
  for (let i = 0; i < 46; i++) {
    const t = (lo + hi) * 0.5,
      v = 1 - t,
      x = 3 * v * v * t * x1 + 3 * v * t * t * x2 + t * t * t
    if (x < u) lo = t
    else hi = t
  }
  const t = (lo + hi) * 0.5,
    A = xy(origin, p1, t),
    B = xy(p1, p2, t),
    C = xy(p2, end, t)
  const D = xy(A, B, t),
    E = xy(B, C, t),
    M = xy(D, E, t)
  return [
    { ...a, ease: 'bezier', curve: remap(origin, A, D, M) },
    { t: time, v: a.v + (b.v - a.v) * M[1], ease: 'bezier', curve: remap(M, E, C, end) },
  ]
}
export function splitAt(tr: Track, t: number, p: Clock) {
  const list = tr.keys
  if (!list.length || list.some((k) => near(k.t, t))) return
  const i = list.findLastIndex((k) => k.t < t),
    n = list.length
  const loop = p.loop && n > 1 && list[n - 1].t < p.frames
  if ((i < 0 || i === n - 1) && !loop) {
    const k = { t, v: value(tr, t, p), ease: 'hold' as const }
    if (i < 0) list.unshift(k)
    else list.push(k)
    return
  }
  const j = i < 0 ? n - 1 : i
  const left = list[j]
  const [a, b] = divide(
    i < 0 ? { ...left, t: left.t - p.frames } : left,
    i === n - 1 ? { ...list[0], t: list[0].t + p.frames } : list[i + 1],
    t,
  )
  list[j] = { ...a, t: left.t }
  list.splice(i + 1, 0, b)
}
// Independent camera curves use local output frames, with source trims,
// speed and reversal accounted for before the first shot-specific edit.
export function cropTrack(src: Track, from: number, to: number, ratio: number, reverse: boolean, clock: Clock) {
  if (!src.keys.length) return track(src.base)
  const v = { base: src.base, keys: src.keys.map((k) => ({ ...k })) }
  const high = reverse ? Math.max(from, to - 1) : to
  splitAt(v, from, clock)
  splitAt(v, high, clock)
  const keys = v.keys.filter((k) => k.t >= from - 1e-8 && k.t <= high + 1e-8)
  if (!reverse) return { base: v.base, keys: keys.map((k) => ({ ...k, t: Math.max(0, (k.t - from) * ratio) })) }
  const out: Key[] = []
  for (let i = keys.length - 1; i >= 0; i--) {
    const prev = keys[i - 1],
      key = keys[i],
      t = Math.max(0, (high - key.t) * ratio)
    if (prev?.ease === 'hold' && !near(prev.v, key.v)) {
      out.push({ t, v: key.v, ease: 'hold' })
      const dt = Math.min((key.t - prev.t) * ratio * 0.25, 1e-6)
      if (dt > 1e-8) out.push({ t: t + dt, v: prev.v, ease: 'hold' })
    } else {
      const [x0, y0, x1, y1] = prev ? tangents(prev) : defaultBezier
      out.push({
        t,
        v: key.v,
        ease: prev?.ease ?? 'hold',
        curve: prev?.ease === 'bezier' ? [1 - x1, 1 - y1, 1 - x0, 1 - y0] : undefined,
      })
    }
  }
  return { base: v.base, keys: out }
}
