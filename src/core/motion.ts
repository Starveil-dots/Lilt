import {
  type Project,
  type Layer,
  type Pin,
  type Track,
  type Bezier,
  type Ease,
  type Point,
  type KeyTuple,
  clamp,
  EPS,
  near,
  track,
  mod,
} from './model'

const cubic = (a: number, b: number, t: number) => 3 * (1 - t) * t * ((1 - t) * a + t * b) + t * t * t
export const defaultBezier: Bezier = [0.25, 0.1, 0.25, 1]
export function easeAt(u: number, ease: Ease, cp: Bezier = defaultBezier) {
  if (u <= 0) return 0
  if (u >= 1) return 1
  if (ease === 'hold') return 0
  if (ease === 'linear') return u
  if (ease === 'smooth') return u * u * (3 - 2 * u)
  let lo = 0,
    hi = 1
  for (let i = 0; i < 32; i++) {
    const m = (lo + hi) / 2
    if (cubic(cp[0], cp[2], m) < u) lo = m
    else hi = m
  }
  return cubic(cp[1], cp[3], (lo + hi) / 2)
}
export type Clock = Pick<Project, 'frames' | 'loop'>
export function value(tr: Track, t: number, p: Clock) {
  const keys = tr.keys,
    n = keys.length
  if (!n) return tr.base
  if (n === 1) return keys[0].v
  let lo = 0,
    hi = n
  while (lo < hi) {
    const m = (lo + hi) >>> 1
    if (keys[m].t <= t + EPS) lo = m + 1
    else hi = m
  }
  if (!p.loop || keys[n - 1].t >= p.frames) {
    if (lo === 0) return keys[0].v
    if (lo === n) return keys[n - 1].v
  }
  const l = keys[(lo + n - 1) % n],
    r = keys[lo % n]
  if (near(l.t, t)) return l.v
  const lt = l.t - (lo === 0 ? p.frames : 0),
    rt = r.t + (lo === n ? p.frames : 0)
  const u = easeAt((t - lt) / (rt - lt), l.ease, l.curve)
  return l.v + (r.v - l.v) * u
}
export function putKey(tr: Track, t: number, v: number, ease?: Ease, curve?: Bezier) {
  const key = tr.keys.find((k) => near(k.t, t))
  if (key) {
    key.v = v
    if (ease) key.ease = ease
    if (curve) key.curve = curve
  } else {
    tr.keys.push({ t, v, ease: ease ?? 'smooth', curve })
    tr.keys.sort((a, b) => a.t - b.t)
  }
}
export function dropKey(tr: Track, t: number) {
  const key = tr.keys.find((k) => near(k.t, t))
  if (!key) return
  tr.keys = tr.keys.filter((k) => !near(k.t, t))
  if (!tr.keys.length) tr.base = key.v
}
export function setValue(tr: Track, t: number, v: number, p: Clock, auto: boolean, ease: Ease) {
  if (auto) {
    if (!tr.keys.length && t > EPS) putKey(tr, 0, tr.base, ease)
    putKey(tr, t, v, tr.keys.some((k) => near(k.t, t)) ? undefined : ease)
  } else {
    const d = v - value(tr, t, p)
    tr.base += d
    for (const k of tr.keys) k.v += d
  }
}
export type Matrix = [number, number, number, number, number, number]
export const identity: Matrix = [1, 0, 0, 1, 0, 0]
export const projected = new WeakMap<Layer, Matrix>()
export function mul([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]
}
export function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c
  if (det === 0) return identity
  return [d / det, -b / det, -c / det, a / det, (c * f - e * d) / det, (b * e - a * f) / det]
}
export function point([a, b, c, d, e, f]: Matrix, x: number, y: number): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f }
}
export function vector([a, b, c, d]: Matrix, x: number, y: number): Point {
  return { x: a * x + c * y, y: b * x + d * y }
}
export function transform(l: Layer, p: Project, t: number): Matrix {
  const fixed = projected.get(l)
  if (fixed) return fixed
  const r = (value(l.rotation, t, p) * Math.PI) / 180,
    sx = value(l.scaleX, t, p) / 100,
    sy = value(l.scaleY, t, p) / 100
  const a = Math.cos(r) * sx,
    b = Math.sin(r) * sx,
    c = -Math.sin(r) * sy,
    d = Math.cos(r) * sy
  const tx = value(l.x, t, p),
    ty = value(l.y, t, p)
  const e = (p.pixel ? Math.round(tx) : tx) + l.pivotX - a * l.pivotX - c * l.pivotY,
    f = (p.pixel ? Math.round(ty) : ty) + l.pivotY - b * l.pivotX - d * l.pivotY
  const m: Matrix = [a, b, c, d, e, f]
  const parent = l.parent && p.layers.find((item) => item.id === l.parent)
  return parent ? mul(transform(parent, p, t), m) : m
}

export type Field = {
  x: number
  y: number
  dx: number
  dy: number
  a: number
  b: number
  c: number
  d: number
  fixed: boolean
}
export function fields(l: Layer, p: Clock, t: number): Field[] {
  const items: Field[] = []
  for (const pin of l.pins) {
    if (!pin.enabled || pin.kind === 'blink') continue
    const fixed = pin.kind === 'anchor'
    const dx = fixed ? 0 : value(pin.dx, t, p),
      dy = fixed ? 0 : value(pin.dy, t, p)
    if (!fixed && dx === 0 && dy === 0) continue
    const ang = (pin.angle * Math.PI) / 180,
      C = Math.cos(ang),
      S = Math.sin(ang)
    items.push({
      x: pin.x + dx,
      y: pin.y + dy,
      dx,
      dy,
      a: C / pin.rx,
      b: -S / pin.ry,
      c: S / pin.rx,
      d: C / pin.ry,
      fixed,
    })
  }
  return items.some((i) => !i.fixed) ? items : []
}
export function influence(d2: number) {
  const u = Math.max(0, 1 - d2)
  return u * u * (3 - 2 * u)
}
export function unwarp(w: Field[], x: number, y: number): Point {
  let dx = 0,
    dy = 0,
    k = 1
  for (const q of w) {
    const x1 = x - q.x,
      y1 = y - q.y,
      ux = q.a * x1 + q.c * y1,
      uy = q.b * x1 + q.d * y1
    const f = influence(ux * ux + uy * uy)
    if (q.fixed) k *= 1 - f
    else {
      dx += q.dx * f
      dy += q.dy * f
    }
  }
  return { x: x - dx * k, y: y - dy * k }
}
export function warp(w: Field[], x: number, y: number): Point {
  let a = x,
    b = y
  for (let i = 0; i < 14 && w.length; i++) {
    const src = unwarp(w, a, b),
      dx = x - src.x,
      dy = y - src.y
    if (Math.abs(dx) + Math.abs(dy) < 1e-6) break
    a += dx * 0.85
    b += dy * 0.85
  }
  return { x: a, y: b }
}
export const presetNames = {
  float: '漂浮',
  breathe: '呼吸',
  sway: '摇摆',
  jump: '弹跳',
  spin: '旋转',
  pulse: '闪烁',
  wind: '风吹',
  blink: '眨眼',
} as const
export type Preset = keyof typeof presetNames
export function preset(
  p: Project,
  l: Layer,
  pin: Pin | undefined,
  kind: Preset,
  amount = 1,
  cycles = 1,
  phase = 0,
) {
  const length = p.frames / Math.max(1, cycles)
  const wave = (base: number, values: number[], ease: Ease = 'smooth') => {
    const data: KeyTuple[] = []
    for (let i = 0; i < cycles; i++)
      values.forEach((v, j) =>
        data.push([mod((i + j / values.length + phase) * length, p.frames), base + v * amount, ease]),
      )
    return track(
      base,
      data.sort((a, b) => a[0] - b[0]),
    )
  }
  switch (kind) {
    case 'blink': {
      if (pin?.kind !== 'blink') throw Error('请先在眼睛上拖出眨眼范围')
      const data: KeyTuple[] = [],
        span = Math.min(length * 0.2, Math.max(0.6, p.fps * 0.105))
      for (let i = 0; i < cycles; i++) {
        const mid = (i + 0.43 + phase) * length
        for (const [offset, v] of [
          [-1, 0],
          [-0.12, 100],
          [0.28, 100],
          [1.6, 0],
        ])
          data.push([mod(mid + span * offset, p.frames), clamp(v * amount, 0, 100)])
      }
      pin.close = track(
        0,
        data.sort((a, b) => a[0] - b[0]),
      )
      break
    }
    case 'wind':
      if (pin?.kind !== 'warp') throw Error('请先添加一个牵引点')
      pin.dx = wave(
        0,
        [-0.09, 0.08, 0.025, 0.11].map((n) => n * pin.rx),
      )
      pin.dy = wave(
        0,
        [0, -0.035, 0.024, -0.015].map((n) => n * pin.ry),
      )
      break
    case 'float':
      l.y = wave(l.y.base, [0, -p.height * 0.032])
      break
    case 'breathe':
      l.scaleY = wave(l.scaleY.base, [0, 1.6])
      l.y = wave(l.y.base, [0, -p.height * 0.009])
      break
    case 'sway':
      l.rotation = wave(l.rotation.base, [-4, 4])
      break
    case 'jump':
      l.y = wave(l.y.base, [0, 0, -p.height * 0.145, -p.height * 0.19, -p.height * 0.145, 0, 0, 0])
      l.scaleY = wave(l.scaleY.base, [0, -9, 6, 0, 3, -10, 2, 0])
      break
    case 'spin': {
      l.rotation = track(l.rotation.base, [
        [0, l.rotation.base, 'linear'],
        [p.frames, l.rotation.base + 360 * cycles * amount, 'linear'],
      ])
      break
    }
    case 'pulse':
      l.opacity = wave(l.opacity.base, [0, -70])
      break
  }
}
