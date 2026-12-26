import { type Project, type Layer, type Point, type Shape, clamp } from '../model'
import { point, inverse, value, type Matrix } from '../motion'
import { type Contact, type Cord } from './schema'
import { type Locator } from './stage'
import { centreline, forgetSplits, polyline, splitAtFrame, sweep } from './string-motion'
import { heightAt, terrain } from './terrain'

export type Wire = {
  points: Point[]
  start: Point
  end?: Point
  length: number
  taut: boolean
  fault?: string
  peak: number
  parts?: Point[][]
  maxSpeed?: number
  anchorSpeed?: number
  capped?: boolean
  entry?: Point
  exit?: Point
}
export const wires = new WeakMap<Layer, Wire>()
export const localStrand = new WeakMap<Layer, Point[]>()
export const wrapBack = new WeakMap<Layer, Shape[]>()
export const wireCurves = new WeakMap<Layer, Point[][]>()
type Driver = (t: number, ref: Contact) => Locator | undefined
type Memory = {
  at: number
  x: number
  y: number
  vx: number
  vy: number
  tilt: number[]
  omega: number[]
  dip: number
  speed: number
  distance: number
  peak: number
  top: number
  anchor: Point
  side: number
  limited: boolean
}
const books = new WeakMap<Project, Map<string, Map<number, Memory>>>()
export function forgetPhysics(p: Project) {
  books.delete(p)
  forgetSplits(p)
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const hypot = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const lerp = (a: Point, b: Point, t: number) => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) })
export function floorAt(c: Cord, x: number) {
  return heightAt(c, x)
}
export function cordAt(c: Cord, t: number) {
  if (!c.tracks) return c
  const next = { ...c }
  for (const key of ['length', 'floor', 'wind', 'sag', 'groundX', 'groundY'] as const) {
    const tr = c.tracks[key]
    if (tr?.keys.length) next[key] = value(tr, t, { frames: 1, loop: false })
  }
  return next
}
const radians = Math.PI / 180

// Solve the amplitude of a soft hanging line by arc length. The parabola
// on new strings bends normal to the chord; old files keep world-down sag.
function slack(a: Point, b: Point, c: Cord) {
  if (hypot(a, b) >= c.length) return 0
  if (c.solver === 2) {
    b = { x: hypot(a, b), y: 0 }
    a = { x: 0, y: 0 }
  }
  let low = 0,
    high = c.length
  for (let k = 0; k < 14; k++) {
    const h = (low + high) * 0.5
    let arc = 0,
      u = a
    for (let j = 1; j <= 16; j++) {
      const t = j / 16,
        v = lerp(a, b, t)
      v.y += 4 * t * (1 - t) * h
      arc += hypot(u, v)
      u = v
    }
    if (arc < c.length) low = h
    else high = h
  }
  return (low + high) * 0.5 * c.sag
}
function initial(c: Cord, at: number, a: Point, b?: Point): Memory {
  return {
    at,
    x: a.x,
    y: a.y,
    vx: 0,
    vy: 0,
    tilt: Array(c.segments).fill(0),
    omega: Array(c.segments).fill(0),
    dip: b ? slack(a, b, c) : 0,
    speed: 0,
    distance: b ? hypot(a, b) : 0,
    peak: 0,
    top: 0,
    anchor: a,
    side: b && b.x < a.x ? -1 : 1,
    limited: false,
  }
}
function advance(prior: Memory, c: Cord, at: number, fps: number, a: Point, b?: Point): Memory {
  const duration = (at - prior.at) / fps
  if (duration < 1e-9) return prior
  const n = Math.max(1, Math.ceil(duration * 120)),
    dt = duration / n
  const next: Memory = {
    ...prior,
    at,
    tilt: prior.tilt.slice(),
    omega: prior.omega.slice(),
    peak: 0,
    limited: false,
  }
  const target = b ? slack(a, b, c) : 0
  const distance = b ? hypot(a, b) : 0
  if (b && distance >= c.length && prior.distance < c.length) {
    next.speed -= c.bounce * Math.min(c.maxSpeed, Math.abs(distance - prior.distance) / duration)
  }
  next.distance = distance
  next.anchor = a
  next.top = Math.max(prior.top, hypot(a, prior.anchor) / duration)
  const limit = c.autoSpeed ? Math.max(c.maxSpeed, 3 * next.top) : c.maxSpeed
  const segment = c.length / c.segments
  for (let k = 1; k <= n; k++) {
    const now = at / fps - duration + dt * k
    if (b) {
      const stiffness = 22 + c.stiffness * 22
      const acceleration =
        stiffness ** 2 * (target - next.dip) - (4 + c.drag * 25 + (1 - Math.min(1, c.bounce)) * 16) * next.speed
      next.speed = clamp(next.speed + acceleration * dt, -limit, limit)
      next.dip = clamp(next.dip + next.speed * dt, -c.length * 0.35, c.length * 1.4)
      next.peak = Math.max(next.peak, Math.abs(next.speed))
    } else {
      // Filter the anchor in rest scale. A squash on a held drawing changes
      // where the root is attached but does not kick every hair segment.
      const rate = 7 + 35 * (1 - c.smooth)
      const ax = rate * rate * (a.x - next.x) - 2 * rate * next.vx
      const ay = rate * rate * (a.y - next.y) - 2 * rate * next.vy
      if (Math.abs(next.vx + ax * dt) > limit || Math.abs(next.vy + ay * dt) > limit) next.limited = true
      next.vx = clamp(next.vx + ax * dt, -limit, limit)
      next.vy = clamp(next.vy + ay * dt, -limit, limit)
      next.x += next.vx * dt
      next.y += next.vy * dt
      const velocity = limit / Math.max(1, c.length)
      for (let i = 0; i < c.segments; i++) {
        const angle = c.angle * radians + next.tilt[i]
        const wind = c.wind * (0.78 + 0.22 * Math.sin(now * 3.9 - i * 0.38))
        const load =
          -Math.sin(angle) * (wind - clamp(ax, -2200, 2200)) +
          Math.cos(angle) * (c.gravity - clamp(ay, -2200, 2200))
        const parent = i ? next.tilt[i - 1] : 0
        const k = 40 + c.stiffness * 175
        const f =
          load / Math.max(segment, 12) - k * (next.tilt[i] - 0.69 * parent) - (2 + c.drag * 24) * next.omega[i]
        next.omega[i] = clamp(next.omega[i] + f * dt, -velocity, velocity)
        next.tilt[i] = clamp(next.tilt[i] + next.omega[i] * dt, parent - 0.62, parent + 0.62)
        next.peak = Math.max(next.peak, Math.abs(next.omega[i]) * c.length)
      }
    }
  }
  return next
}
type Aim = { a?: Point; b?: Point }
function simulate(
  root: Project,
  key: string,
  c: Cord,
  start: number,
  t: number,
  fps: number,
  aim: (v: number) => Aim,
  trim: boolean,
) {
  let mem = books.get(root)
  if (!mem) {
    mem = new Map()
    books.set(root, mem)
  }
  let entries = mem.get(key)
  if (!entries) {
    entries = new Map()
    mem.set(key, entries)
  }
  const suitable = (q: ReturnType<typeof aim>) => q.a && (!c.end || q.b)
  const tick = Math.floor(t - start + 1e-8)
  if (!entries.size) {
    const first = aim(start)
    if (!suitable(first)) return
    const ready = cordAt(c, start)
    const mode = c.preRollMotion ?? (c.solver === 2 ? 'source' : 'hold')
    let s: Memory
    if (mode === 'hold' || !c.preRoll) {
      s = initial(ready, start - c.preRoll, first.a!, first.b)
      s = advance(s, ready, start, fps, first.a!, first.b)
    } else {
      // A trimmed source has real motion before the in point. Only extend
      // the first measured velocity when history is missing or requested.
      // Source history also carries the oscillator phase; sample enough
      // of it for a slow, lightly damped strand to settle at the cut.
      let from = mode === 'source' || trim ? Math.max(0, start - Math.floor(c.preRoll)) : start
      const begin = aim(from)
      if (!suitable(begin)) from = start
      const head = from === start ? first : begin
      const next = aim(from + 1)
      const predict = (q: Point, r: Point | undefined, dt: number) => (r ? lerp(q, r, dt) : q)
      const backward = from === 0 || from === start ? c.preRoll : 0
      const earlier = from - backward
      const pins = (at: number) =>
        at >= from
          ? aim(at)
          : {
              a: predict(head.a!, next.a, at - from),
              b: head.b ? predict(head.b, next.b, at - from) : undefined,
            }
      const origin = pins(earlier)
      s = initial(cordAt(c, Math.max(0, earlier)), earlier, origin.a!, origin.b)
      if (!c.end && next.a) {
        s.vx = (next.a.x - head.a!.x) * fps
        s.vy = (next.a.y - head.a!.y) * fps
        s.top = Math.hypot(s.vx, s.vy)
        const lag = 2 / (7 + 35 * (1 - c.smooth))
        s.x -= s.vx * lag
        s.y -= s.vy * lag
      }
      for (let j = Math.ceil(start - earlier) - 1; j >= 0; j--) {
        const t0 = start - j,
          pos = pins(t0)
        if (!suitable(pos)) continue
        s = advance(s, cordAt(c, Math.max(0, t0)), t0, fps, pos.a!, pos.b)
      }
    }
    entries.set(0, s)
  }
  let i = tick
  while (i >= 0 && !entries.has(i)) i--
  let s = entries.get(i)
  for (let j = i + 1; j <= tick; j++) {
    const at = start + j,
      q = aim(at)
    if (!suitable(q)) {
      s = undefined
      continue
    }
    const config = cordAt(c, at)
    s = s ? advance(s, config, at, fps, q.a!, q.b) : initial(config, at, q.a!, q.b)
    entries.set(j, s)
  }
  if (!s) return
  if (t > s.at + 1e-8) {
    const q = aim(t)
    return suitable(q) ? advance(s, cordAt(c, t), t, fps, q.a!, q.b) : undefined
  }
  return s
}
// Test each chord at every ground breakpoint it spans. Between breakpoints
// the terrain is linear, so a valid chord cannot pass below a tread. At a
// vertical riser the smaller Y (upper edge) wins in both directions.
function contacts(c: Cord, nodes: Point[]) {
  if (!c.ground?.length) return { points: nodes }
  const breaks: Point[] = []
  for (const [x, y] of c.ground) {
    const last = breaks.at(-1)
    if (last?.x === x) last.y = Math.min(last.y, y)
    else breaks.push({ x, y: Math.min(y, c.floor ?? Infinity) })
  }
  const points = [nodes[0]],
    fractions = [0],
    corners = new Set<number>()
  const crosses = (a: Point, b: Point, add?: (hit: Point, u: number) => void) => {
    if (a.x === b.x) return false
    const step = b.x > a.x ? 1 : -1
    for (let j = step === 1 ? 0 : breaks.length - 1; j >= 0 && j < breaks.length; j += step) {
      const v = breaks[j]
      const u = (v.x - a.x) / (b.x - a.x)
      if (u <= 0) continue
      if (u >= 1) break
      if (mix(a.y, b.y, u) > v.y + 1e-8) {
        if (!add) return true
        add(v, u)
      }
    }
    return false
  }
  const n = nodes.length - 1
  for (let i = 1; i <= n; i++) {
    crosses(nodes[i - 1], nodes[i], (hit, u) => {
      points.push(hit)
      fractions.push((i - 1 + u) / n)
    })
    points.push(nodes[i])
    fractions.push(i / n)
  }
  // Midpoint smoothing can still cut the corner of two safe chords. The
  // third edge of the quadratic's convex hull tells us when to pin the
  // curve at the contact instead. Avoid extra knots elsewhere.
  for (let i = 1; i < points.length - 1; i++) {
    const a = lerp(points[i - 1], points[i], 0.5),
      b = lerp(points[i], points[i + 1], 0.5)
    if (crosses(a, b)) corners.add(i)
  }
  return { points, fractions, corners }
}
function spline(nodes: Point[], corners?: Set<number>, reverse = false) {
  let d = 'M' + nodes[0].x + ' ' + nodes[0].y
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1],
      b = nodes[i],
      mid = lerp(a, b, 0.5)
    const contact = corners?.has(reverse ? nodes.length - i : i - 1)
    d += (contact ? 'L' : 'Q') + a.x + ' ' + a.y + (contact ? 'L' : ' ') + mid.x + ' ' + mid.y
  }
  const last = nodes.at(-1)!
  return d + 'L' + last.x + ' ' + last.y
}
function ribbon(points: Point[], c: Cord, corners?: Set<number>, fractions?: number[]): Shape[] {
  const cap = { cap: 'round' as const, join: 'round' as const }
  if (!c.widths && !c.strands?.length && Math.abs(c.width - c.tip) < 0.01) {
    const d = spline(points, corners)
    const ink = { d, ...cap, stroke: c.color, width: c.width }
    return c.edge && c.outline ? [{ ...ink, stroke: c.edge, width: c.width + c.outline * 2 }, ink] : [ink]
  }
  const band = (sign: number) =>
    points.map((p, i) => {
      const a = points[Math.max(0, i - 1)],
        b = points[Math.min(points.length - 1, i + 1)]
      const u = fractions?.[i] ?? i / (points.length - 1)
      const widths = c.widths ?? [c.width, c.tip],
        ix = u * (widths.length - 1),
        k = Math.floor(ix)
      const w =
        (sign * mix(widths[k], widths[k + 1] ?? widths[k], ix - k) * 0.5) / Math.max(0.000001, hypot(a, b))
      return { x: p.x - (b.y - a.y) * w, y: p.y + (b.x - a.x) * w }
    })
  return [
    {
      d: spline(band(1), corners) + spline(band(-1).reverse(), corners, true).replace('M', 'L') + 'Z',
      fill: c.color,
      ...cap,
      stroke: c.outline ? c.edge : undefined,
      width: c.outline || undefined,
    },
    ...(c.strands ?? []).map((v) => ({
      d: spline(band(v.at), corners),
      stroke: v.color,
      width: v.width,
      ...cap,
    })),
  ]
}
function winding(c: Cord, t: number, get: Driver) {
  const wrap = c.wrap
  if (!wrap) return
  const a = get(t, { layer: wrap.layer, point: wrap.from })?.world
  const b = get(t, { layer: wrap.layer, point: wrap.to })?.world
  if (!a || !b) return
  const d = hypot(a, b)
  if (d < 1e-6) return
  const x = (b.x - a.x) / d,
    y = (b.y - a.y) / d
  const radius = wrap.radius,
    run = Math.min(d, radius * wrap.turns * 1.3)
  const at = (u: number) => {
    const phi = u * 2 * Math.PI * wrap.turns
    const along = u * run + 0.18 * radius * Math.sin(phi)
    const side = radius * Math.cos(phi)
    return { x: a.x + x * along - y * side, y: a.y + y * along + x * side }
  }
  return { at, entry: at(0), exit: at(1) }
}

export function drawCord(
  root: Project,
  key: string,
  l: Layer,
  c: Cord,
  start: number,
  t: number,
  fps: number,
  m: Matrix,
  get: Driver,
  stage: (t: number, id: string) => Matrix | undefined,
) {
  if (t < start || (c.to !== undefined && t >= c.to)) {
    l.visible = false
    return
  }
  const inv = inverse(m)
  const local = (p: Point) => point(inv, p.x, p.y)
  const poses = (at: number) => {
    const first = get(at, c.start)
    const anchor = first?.world
    const coil = winding(c, at, get)
    return {
      a: c.wrap ? coil?.exit : anchor,
      b: c.end ? get(at, c.end)?.world : undefined,
      coil,
      anchor,
      rigid: first?.rigid,
    }
  }
  const cut = c.break
  const drawTime = cut && t === cut.t ? Math.max(c.from, cut.t - 1) : t
  const { a, b, anchor, coil } = poses(drawTime)
  const origin = cut && cut.t <= start ? c.from : start
  // Remove acting squash from acceleration only. The visible root must
  // always stay on the actual, stretched drawing.
  const driver = (at: number) => {
    const q = poses(at)
    return { a: c.wrap || c.inheritStretch || c.end ? q.a : q.rigid, b: q.b }
  }
  const state = (at: number) => simulate(root, key, c, origin, at, fps, driver, start > c.from)
  const s = a && (!c.end || b) && state(cut && t >= cut.t ? Math.max(c.from, cut.t - 1) : t)
  if (!s || !a) {
    l.visible = false
    wires.set(l, {
      points: [],
      start: { x: 0, y: 0 },
      length: 0,
      taut: false,
      peak: 0,
      fault: '此帧缺少接点：' + (!a ? c.start.point : c.end?.point),
    })
    return
  }
  const ground = (config: Cord, at: number) =>
    config.solver === 2 && config.ground
      ? terrain(config, config.groundLayer ? stage(at, config.groundLayer) : undefined)
      : undefined
  const whole = (at: number) => {
    const { a: first, b: last } = poses(at)
    const memory = state(at)
    if (!first || !memory || (c.end && !last)) throw Error('连线「' + l.name + '」第 ' + at + ' 帧缺少接点')
    const cfg = cordAt(c, at)
    const surface = ground(cfg, at)
    const pulse = (cfg.pulses ?? []).reduce((sum, k) => {
      const d = (at - k.t) / fps
      const hz = k.hz === undefined ? 47 : k.hz * 2 * Math.PI
      return d < 0
        ? sum
        : sum +
            (k.force ?? 1) *
              cfg.bounce *
              Math.min(cfg.length * 0.14, 120) *
              Math.exp(-10 * d) *
              Math.sin(d * hz)
    }, 0)
    const pts = [first]
    const n = last ? Math.max(cfg.segments, 32) : cfg.segments
    const distance = last ? hypot(first, last) : 0
    const nx = last && cfg.solver === 2 && distance ? (memory.side * (first.y - last.y)) / distance : 0
    const ny = last && cfg.solver === 2 && distance ? (memory.side * (last.x - first.x)) / distance : 1
    for (let i = 1; i <= n; i++) {
      const u = i / n
      if (last) {
        const v = lerp(first, last, u),
          fall = 4 * u * (1 - u)
        const wave = Math.sin((3 * at) / fps + Math.PI * u)
        const bow = (memory.dip + pulse) * fall
        const x = v.x + cfg.wind * 0.04 * fall * wave + nx * bow
        pts.push({ x, y: Math.min(v.y + ny * bow, surface ? (cfg.floor ?? Infinity) : floorAt(cfg, x)) })
      } else {
        const prev = surface ? surface.project(pts[i - 1]) : pts[i - 1]
        const theta = cfg.angle * radians + memory.tilt[i - 1],
          step = cfg.length / cfg.segments
        const floor = surface ? (cfg.floor ?? Infinity) : floorAt(cfg, prev.x + step * Math.cos(theta))
        const y = Math.min(floor, prev.y + step * Math.sin(theta))
        const x =
          prev.x +
          (y === floor
            ? Math.sign(Math.cos(theta) || 1) * Math.sqrt(Math.max(0, step * step - (y - prev.y) ** 2))
            : Math.cos(theta) * step)
        pts.push({ x, y: surface ? y : Math.min(y, floorAt(cfg, x)) })
      }
    }
    if (last) pts[pts.length - 1] = last
    return surface ? surface.trace(pts, !!last) : contacts(cfg, pts)
  }
  const broken = (at: number) => {
    if (!cut || at <= cut.t) return [whole(cut && at === cut.t ? Math.max(c.from, cut.t - 1) : at)]
    const born = Math.max(c.from, cut.t - 1)
    const initial = () => {
      const path = (t: number) => {
        const q = whole(t)
        return centreline(q.points, q.corners)
      }
      return [path(born), path(Math.max(c.from, born - 1))] as [Point[], Point[]]
    }
    const halves = splitAtFrame(root, key, c, at, fps, initial, (t) => {
      const pins = poses(t)
      if (!pins.a || !pins.b) throw Error('断弦的端点在第 ' + t + ' 帧缺失')
      return [pins.a, pins.b]
    })
    const cfg = cordAt(c, at)
    const surface = ground(cfg, at)
    return halves.map((segment, i) => {
      const oriented = i ? segment.slice().reverse() : segment
      const hit = surface?.trace(oriented, false)
      const points = hit ? (i ? hit.points.reverse() : hit.points) : segment
      const corners = i && hit ? new Set([...hit.corners].map((j) => points.length - 1 - j)) : hit?.corners
      const fractions = points.map((_, j) => mix(i ? cut.at : 0, i ? 1 : cut.at, j / (points.length - 1)))
      return { points, fractions, corners }
    })
  }
  const cfg = cordAt(c, drawTime)
  const paths: Shape[] = []
  const pieces = broken(t)
  const curves = pieces.map((q) => centreline(q.points, q.corners))
  if (c.trail && drawTime > start) {
    let later = curves
    for (let j = 1; j <= c.trail.frames && drawTime - j >= start; j++) {
      let past = broken(drawTime - j).map((q) => centreline(q.points, q.corners))
      if (cut && later.length === 2 && past.length === 1) {
        const line = polyline(past[0])
        past = [0, 1].map((k) =>
          later[k].map((_, i) => line.at(mix(k ? cut.at : 0, k ? 1 : cut.at, i / (later[k].length - 1)))),
        )
      }
      if (past.length !== later.length) break
      for (const [i, row] of later.entries()) {
        if (row.length === past[i].length && row.every((v, k) => hypot(v, past[i][k]) < 0.001)) continue
        paths.push({ d: sweep(past[i].map(local), row.map(local)), fill: c.color })
      }
      later = past
    }
  }
  if (coil && c.wrap) {
    const back: Shape[] = []
    const band = { ...cfg, tip: cfg.width, widths: undefined }
    if (anchor && hypot(anchor, coil.entry) > 0.001)
      paths.push(...ribbon([local(anchor), local(coil.entry)], band))
    const total = c.wrap.turns * 2
    for (let i = 0; i < total; i++) {
      const arc = Array.from({ length: 13 }, (_, j) => local(coil.at((i + j / 12) / total)))
      ;(i % 2 ? paths : back).push(...ribbon(arc, band))
    }
    wrapBack.set(l, back)
  }
  const points = pieces.flatMap((q) => q.points)
  for (const q of pieces) paths.push(...ribbon(q.points.map(local), cfg, q.corners, q.fractions))
  wireCurves.set(l, curves)
  localStrand.set(l, points.map(local))
  l.cells = [{ t: 0, paths }]
  wires.set(l, {
    points,
    parts: pieces.length > 1 ? pieces.map((q) => q.points) : undefined,
    entry: coil?.entry,
    exit: coil?.exit,
    start: points[0],
    end: b && points.at(-1),
    length: pieces.reduce((v, q) => v + polyline(q.points).length, 0),
    taut: pieces.length === 1 && s.distance >= c.length,
    peak: s.peak,
    anchorSpeed: s.top,
    capped: s.limited,
    maxSpeed: c.autoSpeed ? Math.max(c.maxSpeed, 3 * s.top) : c.maxSpeed,
  })
}
