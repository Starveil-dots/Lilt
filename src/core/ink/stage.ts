import { type Layer, type Project, type Point, type Shape, clamp } from '../model'
import { point, fields, mul, identity, inverse, warp, type Matrix } from '../motion'
import { type Drawing, type Contact, type Vec } from './schema'
import { grids, bend, skin } from '../production/rigmesh'
import { runProgram, retainedPaths, type Recipe } from './program'
import { drawCord, wireCurves, wires } from './cord'
import { polyline } from './string-motion'
import { traceLayer } from './trace'
import { flattenPath } from './letters'
import { normalize } from '../art'
import { z } from 'zod'

export type Locator = { name: string; local: Point; world: Point; rigid: Point }
export type PartFrame = {
  art?: string
  points: Map<string, Locator>
  error?: string
  stats?: Record<string, unknown>
  curves?: Point[][]
  guides?: Map<string, Point[][]>
  axes?: Map<string, Matrix>
  matrix?: Matrix
}
export const paintResults = new WeakMap<Layer, Recipe>()
export const partFrames = new WeakMap<Layer, PartFrame>()
const matricesSpec = z.record(z.string(), z.array(z.number()).length(6))
const guidesSpec = z.record(
  z.string(),
  z.union([
    z.string().max(500000),
    z
      .array(z.tuple([z.number(), z.number()]))
      .min(2)
      .max(100000),
  ]),
)
export const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]
const mix = (a: number, b: number, u: number) => a + (b - a) * u
const zero: Vec = [0, 0]
function travel(k: NonNullable<NonNullable<Layer['live']>['cards']>[number], t: number) {
  const route = k.route
  if (!route?.length) return [0, 0, 0, 1, 1]
  const at = Math.max(0, t - k.t)
  const i = Math.max(
    0,
    route.findLastIndex((v) => v[0] <= at),
  )
  const a = route[i],
    b = route[i + 1] ?? a
  const u = b[0] > a[0] ? clamp((at - a[0]) / (b[0] - a[0]), 0, 1) : 0
  return [1, 2, 3, 4, 5].map((n) => mix(a[n] ?? (n > 3 ? 1 : 0), b[n] ?? (n > 3 ? 1 : 0), u))
}
type Actor = { art?: Drawing; matrix: Matrix; rigid: Matrix }
function action(p: Project, l: Layer, t: number): Actor {
  const list = l.live?.cards
  if (!list?.length) return { matrix: identity, rigid: identity }
  const byId = (id: string) => p.production!.flat!.drawings.find((d) => d.id === id)!
  // A change of drawing is discrete. Only the carriage and stretch offset
  // animate, so a drawing's paths never get copied into its exposure keys.
  const i = list.findLastIndex((k) => k.t <= t + 1e-8)
  const next = list[i + 1]
  const windUp = i >= 0 && !next?.still && next?.lead && next.t - t <= next.lead && (next.force ?? 0) > 0
  if (i < 0) return { matrix: identity, rigid: identity }
  let prev: Vec = zero,
    goal: Vec = zero,
    pin: Vec = zero
  const until = i + Number(!!windUp)
  let art = byId(list[i].art)
  for (let j = 0; j <= until; j++) {
    const key = list[j],
      a = byId(key.art)
    const at = key.align ? (a.points[key.align] ?? l.live?.points?.[key.align] ?? zero) : zero
    if (j > 0) {
      const k = list[j - 1]
      const last = byId(k.art)
      const before = key.align ? (last.points[key.align] ?? l.live?.points?.[key.align] ?? pin) : at
      // Use the actual landing transform rather than a translation delta.
      // A turn, a flipped figure or a path before this cut can all move a
      // *different* contact (for example a hand after turning on the foot).
      const [tx, ty, r, sx, sy] = k.still ? [0, 0, 0, 1, 1] : travel(k, key.t)
      const angle = (((k.rotation ?? 0) + r) * Math.PI) / 180,
        scale = (k.size ?? 100) / 100
      const x = (before[0] - pin[0]) * (k.flip ? -1 : 1) * sx * scale,
        y = (before[1] - pin[1]) * sy * scale
      prev = [
        goal[0] + tx + x * Math.cos(angle) - y * Math.sin(angle),
        goal[1] + ty + x * Math.sin(angle) + y * Math.cos(angle),
      ]
    } else prev = at
    pin = at
    goal = key.position ?? prev
  }
  let x = goal[0],
    y = goal[1],
    s = 0,
    lean = 0,
    key = list[i]
  if (windUp && next) {
    const u = clamp(
      (t - Math.max(next.t - next.lead!, list[i].t)) / Math.max(1e-8, Math.min(next.lead!, next.t - list[i].t)),
      0,
      1,
    )
    if (u < 0.3) {
      const home = next.align ? (art.points[next.align] ?? l.live?.points?.[next.align]) : undefined
      pin = home ?? pin
      x = prev[0]
      y = prev[1]
      s = 0.085 * Math.sin((Math.PI * u) / 0.3) * next.force!
    } else {
      art = byId(next.art)
      key = next
      const v = (u - 0.3) / 0.7,
        progress = v * v * (3 - 2 * v)
      x = mix(prev[0], goal[0], progress)
      y = mix(prev[1], goal[1], progress) - 4 * v * (1 - v) * (next.lift ?? 0) * next.force!
      s = -0.08 * Math.sin(Math.PI * v) * next.force!
      lean = -0.12 * Math.sin(Math.PI * v) * next.force! * (next.dir ?? Math.sign(goal[0] - prev[0]))
    }
  } else {
    const d = t - key.t
    const f = key.force ?? 0
    if (f && key.settle && d < key.settle) {
      const u = d / key.settle
      s = f * 0.16 * Math.cos(3 * Math.PI * u) * (1 - u) ** 2
      lean = 0.45 * s * (key.dir ?? Math.sign(goal[0] - prev[0]))
    }
  }
  const [dx1, dy1, turn, sx, sy] = key.still ? [0, 0, 0, 1, 1] : travel(key, t)
  const angle = (((key.rotation ?? 0) + turn) * Math.PI) / 180
  const size = (key.size ?? 100) / 100
  const axis: Matrix = [
    size * Math.cos(angle),
    size * Math.sin(angle),
    -size * Math.sin(angle),
    size * Math.cos(angle),
    x + dx1,
    y + dy1,
  ]
  const flip = key.flip ? -1 : 1
  const center = translate(-pin[0], -pin[1])
  const rigid = mul(axis, mul([flip, 0, 0, 1, 0, 0], center))
  const matrix = key.still
    ? rigid
    : mul(axis, mul([flip * sx * (1 + s * 0.8), 0, lean, sy * (1 - s), 0, 0], center))
  return { art, matrix, rigid }
}
function basis(m: Matrix, angle: boolean, scale: boolean): Matrix {
  const mirror = angle && m[0] * m[3] < m[1] * m[2] ? -1 : 1
  const r = angle ? Math.atan2(m[1] * mirror, m[0] * mirror) : 0
  const k = scale ? Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) : 1
  return [Math.cos(r) * k * mirror, Math.sin(r) * k * mirror, -Math.sin(r) * k, Math.cos(r) * k, 0, 0]
}
export function attachArt(
  scene: Project,
  frame: Project,
  t: number,
  world: Map<string, Matrix>,
  times: Map<string, number>,
  driversOnly = false,
  drivers?: string[],
  earlier?: (at: number, layers: string[]) => Map<string, PartFrame>,
  view?: unknown,
  physics?: { root: Project; clip: string; shot?: string; from: number },
) {
  const source = new Map(frame.layers.map((l) => [l.id, l]))
  const raw = new Map(world),
    resolved = new Set<string>(),
    visiting = new Set<string>()
  const controls = new Map<string, PartFrame>()
  const parts = new Map<string, Record<string, Shape[]>>()
  const separate = new Map<string, Set<string>>()
  for (const item of frame.layers) {
    const part = item.live?.part
    if (!part) continue
    if (!separate.has(part.owner)) separate.set(part.owner, new Set())
    separate.get(part.owner)!.add(part.name)
  }
  const install = (l: Layer, paths: Shape[], pieces?: Record<string, Shape[]>) => {
    if (pieces) parts.set(l.id, pieces)
    const shown = Object.entries(pieces ?? {})
      .filter(([name]) => !separate.get(l.id)?.has(name))
      .flatMap(([, items]) => items)
    l.cells = [{ t: 0, paths: shown.length ? [...paths, ...shown] : paths }]
    const owner = l.live?.part?.owner
    const painted = paintResults.get(owner ? source.get(owner)! : l)
    traceLayer(l, {
      visible: l.cells[0].paths,
      emitted: painted?.all ?? l.cells[0].paths,
      letters: painted?.stats?.letters,
      parts: painted?.parts ?? pieces ?? (owner ? parts.get(owner) : undefined),
      owner,
    })
  }
  const physical = new Map<string, Matrix>()
  const driverIds = new Set<string>()
  if (driversOnly) {
    const link = (id?: string) => {
      if (!id || driverIds.has(id)) return
      driverIds.add(id)
      const l = source.get(id)
      link(l?.parent)
      link(l?.live?.dock?.source.layer)
      link(l?.live?.part?.owner)
      for (const r of Object.values(l?.live?.program?.inputs ?? {})) link(r.layer)
      const cord = l?.live?.cord
      link(cord?.start.layer)
      link(cord?.end?.layer)
      link(cord?.groundLayer)
      link(cord?.wrap?.layer)
    }
    if (drivers) drivers.forEach(link)
    else
      for (const l of frame.layers) {
        link(l.live?.cord?.start.layer)
        link(l.live?.cord?.end?.layer)
      }
  }
  function apply(l: Layer) {
    if (resolved.has(l.id)) return
    if (visiting.has(l.id)) throw Error('接点与父层形成循环：' + l.name)
    visiting.add(l.id)
    const info = l.live,
      at = times.get(l.id) ?? t
    const out: PartFrame = { points: new Map() }
    const actor = action(scene, l, at)
    const named = { ...l.cells[0]?.points, ...info?.points, ...actor.art?.points }
    if (info?.cards?.length) {
      install(l, actor.art?.paths ?? [], actor.art?.parts)
      if (!actor.art) l.visible = false
      out.art = actor.art?.id
    }
    if (info?.program?.enabled && (!driversOnly || driverIds.has(l.id))) {
      try {
        const inputs = Object.entries(info.program.inputs ?? {})
        const read = (table: Map<string, PartFrame>) => {
          const anchors: Record<string, Vec> = Object.create(null)
          let cords: Record<string, Vec[][]> | undefined
          const axes: Record<string, Matrix> = Object.create(null)
          for (const [key, ref] of inputs) {
            const pos = anchorAt(table, ref)?.world
            const owner = table.get(ref.layer)
            const axis = owner?.axes?.get(ref.point) ?? owner?.matrix
            if (axis) axes[key] = axis
            const curves = owner?.guides?.get(ref.point) ?? owner?.curves
            if (curves) {
              cords ??= Object.create(null) as Record<string, Vec[][]>
              cords[key] = curves.map((path) => path.map((q) => [q.x, q.y]))
            }
            if (pos) {
              anchors[key] = [pos.x, pos.y]
              anchors[ref.layer + '.' + ref.point] = anchors[key]
            }
          }
          return { anchors, cords, axes: inputs.length ? axes : undefined }
        }
        for (const [, ref] of inputs) apply(source.get(ref.layer)!)
        const past =
          inputs.length && earlier
            ? (n: number) =>
                read(
                  earlier(
                    n,
                    inputs.map(([, ref]) => ref.layer),
                  ),
                )
            : undefined
        const painted = runProgram(scene, l, at, info.program, read(controls), past, view)
        paintResults.set(l, painted)
        parts.set(l.id, painted.parts)
        install(l, retainedPaths(painted, separate.get(l.id)))
        out.stats = painted.stats
        Object.assign(named, painted.points)
      } catch (e) {
        out.error = (e as Error).message
        l.cells = [{ t: 0, paths: [] }]
      }
    }
    let base = raw.get(l.id)!,
      soft = base
    if (info?.part) {
      const owner = source.get(info.part.owner)!
      apply(owner)
      if (owner.live?.program?.enabled !== false) install(l, parts.get(owner.id)?.[info.part.name] ?? [])
      if (!owner.visible) l.visible = false
      base = mul(world.get(owner.id)!, base)
      soft = mul(physical.get(owner.id)!, soft)
    } else if (l.parent) {
      const parent = source.get(l.parent)!
      apply(parent)
      const relative = mul(inverse(raw.get(parent.id)!), base)
      base = mul(world.get(parent.id)!, relative)
      soft = mul(physical.get(parent.id)!, relative)
    }
    const mesh = grids.get(l),
      pins = fields(l, frame, t)
    if (mesh && (actor.art || info?.program?.enabled) && !driversOnly) skin(l, mesh)
    const warped = (xy: Vec) => {
      const q = mesh ? bend(mesh, ...xy) : { x: xy[0], y: xy[1] }
      return pins.length ? warp(pins, q.x, q.y) : q
    }
    const dock = info?.dock
    let m = mul(base, actor.matrix),
      rigid = mul(soft, actor.rigid)
    if (dock) {
      const anchor = source.get(dock.source.layer)
      if (!anchor) throw Error('接点来源不存在：' + dock.source.layer)
      apply(anchor)
      const aim = controls.get(anchor.id)?.points.get(dock.source.point)
      const ref = dock.own ? named[dock.own] : ([l.pivotX, l.pivotY] as Vec)
      if (!aim || !ref || !anchor.visible) l.visible = false
      else {
        const origin = warped(ref)
        const mount = (parent: Matrix, own: Matrix, q: Point) => {
          const axis = basis(parent, dock.orient, dock.scale)
          const offset = point(axis, ...dock.offset)
          const delta = point(own, origin.x, origin.y)
          const place = mul(translate(q.x + offset.x, q.y + offset.y), axis)
          return mul(place, mul(translate(-delta.x, -delta.y), own))
        }
        m = mount(world.get(anchor.id)!, m, aim.world)
        rigid = mount(physical.get(anchor.id)!, rigid, aim.rigid)
      }
    }
    world.set(l.id, m)
    physical.set(l.id, rigid)
    out.matrix = m
    if (out.stats?.$axes) {
      try {
        const axes = matricesSpec.parse(out.stats.$axes)
        const guides = guidesSpec.parse(out.stats.$guides ?? {})
        const [sx, sy] = info?.program?.outputScale ?? [1, 1]
        out.axes = new Map()
        out.guides = new Map()
        for (const [key, basis] of Object.entries(axes)) {
          const project = (x: number, y: number) => {
            const a = point(basis as Matrix, x, y),
              b = warped([a.x * sx, a.y * sy])
            return point(m, b.x, b.y)
          }
          const o = project(0, 0),
            u = project(1, 0),
            v = project(0, 1)
          out.axes.set(key, [u.x - o.x, u.y - o.y, v.x - o.x, v.y - o.y, o.x, o.y])
          const guide = guides[key]
          if (!guide) continue
          const parts =
            typeof guide === 'string'
              ? normalize(guide)
                  .toString()
                  .split(/(?=M)/)
                  .filter(Boolean)
                  .map((d) => flattenPath(d).map((p) => project(p.x, p.y)))
              : [guide.map(([x, y]) => project(x, y))]
          if (!parts.length || parts.some((a) => a.length < 2)) throw Error('曲线至少需要两个点：' + key)
          out.guides.set(key, parts)
        }
      } catch (e) {
        out.error = '无法读取 ' + l.name + ' 的动态曲线或变换：' + (e as Error).message
      }
    }
    for (const [name, pos] of Object.entries(named)) {
      const local = warped(pos)
      out.points.set(name, {
        name,
        local,
        world: point(m, local.x, local.y),
        rigid: point(rigid, local.x, local.y),
      })
    }
    if (info?.cord?.enabled && physics && earlier) {
      const c = info.cord
      const refs = [c.start.layer, c.end?.layer, c.wrap?.layer, c.groundLayer].filter((v): v is string => !!v)
      for (const id of refs) apply(source.get(id)!)
      const history = new Map<number, Map<string, PartFrame>>()
      const table = (v: number) => {
        if (v >= scene.frames) v = Math.max(0, scene.frames - 1)
        if (v === t) return controls
        if (!history.has(v)) history.set(v, earlier(v, refs))
        return history.get(v)!
      }
      drawCord(
        physics.root,
        [physics.clip, physics.shot, l.id].join('/'),
        l,
        c,
        Math.max(physics.from, c.from),
        at,
        scene.fps,
        m,
        (v, ref) => anchorAt(table(v), ref),
        (v, id) => table(v).get(id)?.matrix,
      )
      const wire = wires.get(l),
        curves = wireCurves.get(l)
      if (wire && curves) {
        out.curves = curves
        const inv = inverse(m)
        const add = (name: string, w: Point) =>
          out.points.set(name, { name, world: w, rigid: w, local: point(inv, w.x, w.y) })
        add('起点', curves[0][0])
        add('尾端', curves.at(-1)!.at(-1)!)
        add('终点', curves.at(-1)!.at(-1)!)
        const lines = curves.map(polyline)
        let mid = lines.reduce((sum, q) => sum + q.length, 0) / 2
        for (const line of lines) {
          if (mid <= line.length) {
            add('中点', line.at(mid / (line.length || 1)))
            break
          }
          mid -= line.length
        }
        if (c.break) {
          const cut = lines[0].at(c.break.at)
          add('断口A', curves.length === 2 ? curves[0].at(-1)! : cut)
          add('断口B', curves.length === 2 ? curves[1][0] : cut)
        }
        if (wire.entry) add('入线', wire.entry)
        if (wire.exit) {
          add('出线', wire.exit)
          add('出线点', wire.exit)
        }
      }
    }
    partFrames.set(l, out)
    controls.set(l.id, out)
    visiting.delete(l.id)
    resolved.add(l.id)
  }
  for (const item of frame.layers) if (!driversOnly || driverIds.has(item.id)) apply(item)
  return controls
}
export function anchorAt(table: Map<string, PartFrame>, ref: Contact) {
  return table.get(ref.layer)?.points.get(ref.point)
}
export function programErrors(p: Project) {
  return p.layers.flatMap((l) => {
    const error = partFrames.get(l)?.error
    return error ? [error] : []
  })
}
