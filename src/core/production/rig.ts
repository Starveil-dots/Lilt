import { z } from 'zod'
import {
  type Project,
  type Layer,
  type Point,
  type Ease,
  type Track,
  idSpec,
  at,
  track,
  uid,
  fraction,
  clamp,
  near,
  mod,
  easing,
  colorSpec,
} from '../model'
import { type Matrix, mul, inverse, point, vector, value, putKey, dropKey, identity } from '../motion'
import { layerBy } from '../clips'
import { type Rig, type Bone, book, clipID, name, pair, pos, must, upsert } from './data'

const keyControls = { frame: at.optional(), ease: easing.optional(), deleteKey: z.boolean().optional() }
export const boneCommand = z.strictObject({
  op: z.literal('bone'),
  id: idSpec.optional(),
  name: name.optional(),
  parent: idSpec.nullable().optional(),
  head: pair.optional(),
  tail: pair.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  rotation: z.number().optional(),
  length: pos.optional(),
  ...keyControls,
  remove: z.boolean().optional(),
})
export const ikCommand = z.strictObject({
  op: z.literal('ik'),
  bone: idSpec,
  chain: z.int().positive().optional(),
  target: pair.optional(),
  bend: z.enum(['left', 'right']).optional(),
  weight: fraction.optional(),
  enabled: z.boolean().optional(),
  ...keyControls,
  remove: z.boolean().optional(),
})
export const bindCommand = z.strictObject({
  op: z.literal('attach'),
  layers: z.array(z.string()).min(1),
  bone: idSpec.nullable(),
  mode: z.enum(['rigid', 'socket']).optional(),
  weight: fraction.optional(),
  offset: pair.optional(),
  rotate: z.boolean().optional(),
})
export const seamCommand = z.strictObject({
  op: z.literal('joint'),
  id: idSpec.optional(),
  bone: idSpec.optional(),
  layers: z.array(z.string()).min(2).optional(),
  radius: pos.optional(),
  fill: colorSpec.optional(),
  stroke: colorSpec.optional(),
  width: pos.optional(),
  remove: z.boolean().optional(),
})
export const dynamicCommand = z.strictObject({
  op: z.literal('dynamics'),
  bones: z.array(idSpec).min(1),
  from: at.optional(),
  to: pos.optional(),
  gravity: z.number().optional(),
  drag: fraction.optional(),
  wind: z.number().optional(),
  stiffness: fraction.optional(),
  step: z.int().positive().optional(),
  inertia: at.optional(),
  preRoll: at.optional(),
  maxSpeed: pos.optional(),
  remove: z.boolean().optional(),
  enabled: z.boolean().optional(),
  frame: at.optional(),
  offset: z.number().optional(),
})
export type RigCommand =
  | z.infer<typeof boneCommand>
  | z.infer<typeof ikCommand>
  | z.infer<typeof bindCommand>
  | z.infer<typeof seamCommand>
  | z.infer<typeof dynamicCommand>
export function rigOf(p: Project) {
  return p.production?.rigs?.[clipID(p)]
}
export function ensureRig(p: Project): Rig {
  const b = book(p)
  return ((b.rigs ??= {})[clipID(p)] ??= { bones: [], bindings: [], meshes: [], seams: [] })
}
export const byBone = (r: Rig, ref: string) =>
  must(r.bones.find((b) => b.id === ref) ?? r.bones.find((b) => b.name === ref), '骨骼不存在：' + ref)
export function validateRig(r: Rig, layers: Layer[]) {
  const has = (id: string) => {
    if (!layers.some((l) => l.id === id)) throw Error('骨骼仍关联图层：' + id)
  }
  for (const b of r.bones) {
    if (b.min > b.max) throw Error('关节最小角度不能大于最大角度')
    if (Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1]) < 1e-6) throw Error('骨骼不能为零长度')
    const seen = new Set([b.id])
    let v = b
    while (v.parent) {
      if (seen.has(v.parent)) throw Error('骨骼父子关系不能成环')
      seen.add(v.parent)
      v = byBone(r, v.parent)
    }
  }
  for (const bind of r.bindings) {
    byBone(r, bind.bone)
    has(bind.layer)
    if (bind.root) has(bind.root)
  }
  for (const m of r.meshes) {
    has(m.layer)
    for (const v of m.vertices) for (const id of Object.keys(v.weights)) byBone(r, id)
  }
  const joints = new Set<string>()
  for (const s of r.seams) {
    byBone(r, s.bone)
    for (const id of s.layers) {
      has(id)
      if (joints.has(id)) throw Error('同一肢体请合并进一组连续轮廓')
      joints.add(id)
    }
  }
}
const D = Math.PI / 180
const wrap = (n: number) => mod(n + 180, 360) - 180
function rotation(deg: number): Matrix {
  const c = Math.cos(deg * D),
    s = Math.sin(deg * D)
  return [c, s, -s, c, 0, 0]
}
const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]
const angle = (p: Point, q: Point) => Math.atan2(q.y - p.y, q.x - p.x) / D
export type BonePose = {
  id: string
  head: Point
  tail: Point
  rest: number
  delta: number
  length: number
  angle: number
  m: Matrix
  target?: Point
}
export function solve(r: Rig, p: Pick<Project, 'frames' | 'loop'>, time: number) {
  const poses = new Map<string, BonePose>(),
    rot = new Map<string, number>()
  const bones = new Map(r.bones.map((b) => [b.id, b]))
  for (const b of r.bones) {
    const f = b.follow
    const delta =
      f?.enabled && time >= f.from && time < f.to ? value(f.offset, time, { frames: p.frames, loop: false }) : 0
    rot.set(b.id, clamp(value(b.rotation, time, p) + delta, b.min, b.max))
  }
  const solveBone = (b: Bone): BonePose => {
    if (poses.has(b.id)) return poses.get(b.id)!
    const parent = b.parent ? solveBone(bones.get(b.parent)!) : undefined
    const at = parent?.m ?? identity
    const d = vector(rotation(parent?.delta ?? 0), value(b.x, time, p), value(b.y, time, p))
    const h = point(at, ...b.head),
      head = { x: h.x + d.x, y: h.y + d.y }
    const dx = b.tail[0] - b.head[0],
      dy = b.tail[1] - b.head[1]
    const rest = Math.atan2(dy, dx) / D
    const delta = (parent?.delta ?? 0) + rot.get(b.id)!
    const stretch = Math.max(0.000001, value(b.length, time, p) / 100)
    const length = Math.hypot(dx, dy) * stretch
    const m = mul(
      translate(head.x, head.y),
      mul(
        rotation(rest + delta),
        mul([stretch, 0, 0, 1, 0, 0], mul(rotation(-rest), translate(-b.head[0], -b.head[1]))),
      ),
    )
    const result: BonePose = {
      id: b.id,
      head,
      tail: point(m, ...b.tail),
      rest,
      length,
      delta,
      angle: rot.get(b.id)!,
      m,
    }
    if (b.ik?.enabled) result.target = { x: value(b.ik.x, time, p), y: value(b.ik.y, time, p) }
    poses.set(b.id, result)
    return result
  }
  const turn = (b: Bone, diff: number) => {
    rot.set(b.id, clamp(rot.get(b.id)! + wrap(diff), b.min, b.max))
    poses.clear()
  }
  for (const end of r.bones) {
    const ik = end.ik
    if (!ik?.enabled || !ik.weight) continue
    const tip = solveBone(end),
      target = tip.target!
    const goal = {
      x: tip.tail.x + (target.x - tip.tail.x) * ik.weight,
      y: tip.tail.y + (target.y - tip.tail.y) * ik.weight,
    }
    const chain = [end]
    while (chain.length < ik.chain && chain.at(-1)!.parent) chain.push(bones.get(chain.at(-1)!.parent!)!)
    // Closed-form two-link solution chooses a definite elbow/knee side even
    // from a perfectly straight bind pose. Then respect all angular stops.
    if (chain.length === 2) {
      const upper = chain[1],
        a = solveBone(upper),
        b = tip
      const d = clamp(Math.hypot(goal.x - a.head.x, goal.y - a.head.y), 1e-7, a.length + b.length)
      const cosine = (d * d + a.length * a.length - b.length * b.length) / (2 * d * a.length)
      const off = Math.acos(clamp(cosine, -1, 1)) / D
      turn(upper, angle(a.head, goal) - ik.bend * off - a.rest - a.delta)
      const q = solveBone(end)
      turn(end, angle(q.head, goal) - q.rest - q.delta)
    } else if (chain.length > 2 && near(Math.sin((angle(tip.head, goal) - angle(tip.head, tip.tail)) * D), 0)) {
      turn(end, 12 * ik.bend)
    }
    for (let i = 0; i < 32; i++) {
      const t = solveBone(end).tail
      if (Math.hypot(t.x - goal.x, t.y - goal.y) < 0.0001) break
      for (const b of chain) {
        const root = solveBone(b).head,
          e = solveBone(end).tail
        if (Math.hypot(e.x - root.x, e.y - root.y) > 1e-8) turn(b, angle(root, goal) - angle(root, e))
      }
    }
  }
  r.bones.forEach(solveBone)
  return poses
}
export function bindPose(
  l: Layer,
  p: Project,
  world: Map<string, Matrix>,
  rig: Rig,
  pose: Map<string, BonePose>,
) {
  let target: Layer | undefined = l
  while (target) {
    const link = rig.bindings.find((b) => b.layer === target!.id)
    const mesh = rig.meshes.find((m) => m.layer === target!.id)
    if (link && !mesh) {
      const solved = pose.get(link.bone)!
      const root =
        link.root ?? p.production?.links?.find((v) => Object.values(v.layers).includes(target!.id))?.id
      const base = root ? (world.get(root) ?? identity) : identity
      const original = world.get(target.id)!
      let m: Matrix
      if (link.mode === 'socket') {
        const pivot = point(original, target.pivotX, target.pivotY)
        const q = point(base, solved.tail.x, solved.tail.y)
        const rot = rotation(link.rotate ? solved.delta : 0),
          d = vector(rot, ...link.offset)
        m = mul(translate(q.x + d.x, q.y + d.y), mul(rot, translate(-pivot.x, -pivot.y)))
      } else m = mul(base, mul(solved.m, inverse(base)))
      const mixed = identity.map((v, i) => v + (m[i] - v) * link.weight) as Matrix
      return mul(mixed, world.get(l.id)!)
    }
    target = target.parent ? p.layers.find((a) => a.id === target!.parent) : undefined
  }
  return world.get(l.id)!
}
export function setControl(
  p: Project,
  tr: Track,
  n: number | undefined,
  o: { frame?: number; ease?: Ease; deleteKey?: boolean },
) {
  if (o.frame !== undefined && (o.frame > p.frames || o.frame < 0)) throw Error('控制帧超出动作范围')
  if (o.deleteKey) {
    if (o.frame === undefined) throw Error('请指定关键帧')
    dropKey(tr, o.frame)
  } else if (n !== undefined) {
    if (o.frame === undefined) {
      tr.base = n
      tr.keys = []
    } else {
      if (!tr.keys.length && o.frame > 0) putKey(tr, 0, tr.base, o.ease ?? 'hold')
      putKey(tr, o.frame, n, o.ease ?? 'hold')
    }
  }
}

function simulate(p: Project, r: Rig, c: z.infer<typeof dynamicCommand>) {
  const bones = c.bones.map((id) => byBone(r, id))
  if (bones.some((b, i) => i > 0 && b.parent !== bones[i - 1].id)) throw Error('请选择一条由根到末端的连续骨链')
  if (c.remove) {
    for (const b of bones) delete b.follow
    return 0
  }
  if (c.enabled !== undefined || c.offset !== undefined) {
    for (const b of bones) {
      const f = must(b.follow, '请先烘焙跟随')
      if (c.enabled !== undefined) f.enabled = c.enabled
      if (c.offset !== undefined) {
        const at = must(c.frame, '请指定修改跟随键的帧号')
        if (at < f.from || at >= f.to) throw Error('超出跟随区间')
        putKey(f.offset, at, c.offset, 'linear')
      }
    }
    return bones.length
  }
  const restRig: Rig = {
    ...r,
    bones: r.bones.map((b) => (bones.includes(b) ? { ...b, follow: undefined } : b)),
  }
  const preRoll = c.preRoll ?? 0,
    maxSpeed = c.maxSpeed ?? 1440
  if (preRoll > 60 * p.fps) throw Error('预跑请控制在一分钟内')
  p.version = 4
  const first = c.from ?? 0,
    end = c.to ?? p.frames,
    step = c.step ?? 1
  if (first >= end || end > p.frames) throw Error('模拟范围超出当前动作')
  const drag = c.drag ?? 0.24,
    wind = c.wind ?? 0,
    gravity = c.gravity ?? 480,
    stiffness = c.stiffness ?? 0.32
  const dt = 1 / p.fps,
    scale = Math.min(2, 24 * dt)
  let start = solve(restRig, p, first)
  const tails = bones.map((b) => start.get(b.id)!.tail)
  const previous = tails.map((q) => ({ ...q }))
  const result = bones.map(() => [] as [number, number][])
  for (let t = first - Math.round(preRoll); t < end; t++) {
    const rest = solve(restRig, p, Math.max(first, t))
    let base = rest.get(bones[0].id)!.head
    let parentDelta = bones[0].parent ? (rest.get(bones[0].parent)?.delta ?? 0) : 0
    for (const [i, b] of bones.entries()) {
      const q = tails[i],
        old = previous[i],
        nominal = rest.get(b.id)!
      const previousHead = i ? start.get(bones[i - 1].id)!.tail : start.get(b.id)!.head
      const follow = 1 - (c.inertia ?? 0.9)
      const air = (0.7 + 0.3 * Math.cos(t * dt * 3.3 + i * 0.61)) * wind
      const carry = Math.pow(1 - drag, scale)
      const desired = nominal.rest + parentDelta + nominal.angle
      const free = {
        x: q.x + (q.x - old.x) * carry + air * dt * dt + (base.x - previousHead.x) * follow,
        y: q.y + (q.y - old.y) * carry + gravity * dt * dt + (base.y - previousHead.y) * follow,
      }
      const limit = wrap(angle(base, free) - desired)
      const previousAngle = wrap(angle(base, q) - nominal.rest - parentDelta)
      const desiredAngle = nominal.angle + limit * Math.pow(1 - stiffness, scale)
      const angleNow = clamp(
        previousAngle + clamp(wrap(desiredAngle - previousAngle), -maxSpeed * dt, maxSpeed * dt),
        b.min,
        b.max,
      )
      const theta = nominal.rest + parentDelta + angleNow
      const tail = {
        x: base.x + Math.cos(theta * D) * nominal.length,
        y: base.y + Math.sin(theta * D) * nominal.length,
      }
      previous[i] = q
      tails[i] = tail
      base = tail
      parentDelta += angleNow
      if (t >= first && ((t - first) % step === 0 || t + 1 >= end))
        result[i].push([t, angleNow - nominal.angle])
    }
    start = rest
  }
  for (const [i, b] of bones.entries()) {
    const offset = track(
      0,
      result[i].map(([t, v]) => [t, v, 'linear']),
    )
    b.follow = {
      root: bones[0].id,
      from: first,
      to: end,
      drag,
      stiffness,
      step,
      gravity,
      wind,
      preRoll,
      maxSpeed,
      inertia: c.inertia ?? 0.9,
      enabled: true,
      offset,
    }
  }
  return result.reduce((n, v) => n + v.length, 0)
}
export function editRig(p: Project, c: RigCommand) {
  const r = ensureRig(p)
  if (c.op === 'dynamics') return simulate(p, r, c)
  if (c.op === 'bone') {
    const existing = r.bones.find((b) => b.id === c.id)
    if (c.remove) {
      if (!existing) throw Error('骨骼不存在')
      if (r.bones.some((b) => b.parent === existing.id)) throw Error('请先解除子骨骼的绑定')
      r.bones.splice(r.bones.indexOf(existing), 1)
      r.bindings = r.bindings.filter((v) => v.bone !== existing.id)
      r.seams = r.seams.filter((v) => v.bone !== existing.id)
      for (const m of r.meshes) for (const v of m.vertices) delete v.weights[existing.id]
      return
    }
    const parent = c.parent ? byBone(r, c.parent) : undefined
    const head = c.head ?? parent?.tail
    const bone: Bone = existing ?? {
      id: c.id ?? uid(),
      name: c.name ?? '骨骼 ' + (r.bones.length + 1),
      head: must(head, '请指定骨骼起点'),
      tail: must(c.tail, '请指定骨骼末端'),
      min: -180,
      max: 180,
      x: track(),
      y: track(),
      rotation: track(),
      length: track(100),
    }
    if (c.name) bone.name = c.name
    if (c.head) bone.head = c.head
    if (c.tail) bone.tail = c.tail
    if (c.parent !== undefined) bone.parent = parent?.id
    if (c.min !== undefined) bone.min = c.min
    if (c.max !== undefined) bone.max = c.max
    for (const k of ['x', 'y', 'rotation', 'length'] as const) setControl(p, bone[k], c[k], c)
    if (!existing) r.bones.push(bone)
    validateRig(r, p.layers)
    return bone.id
  }
  if (c.op === 'ik') {
    const b = byBone(r, c.bone)
    if (c.remove) {
      delete b.ik
      return
    }
    const origin = solve(r, p, c.frame ?? 0).get(b.id)!.tail
    const ik = b.ik ?? {
      enabled: true,
      weight: 1,
      chain: b.parent ? 2 : 1,
      bend: 1 as const,
      x: track(origin.x),
      y: track(origin.y),
    }
    if (c.enabled !== undefined) ik.enabled = c.enabled
    if (c.bend) ik.bend = c.bend === 'left' ? -1 : 1
    if (c.chain) ik.chain = c.chain
    if (c.weight !== undefined) ik.weight = c.weight
    setControl(p, ik.x, c.target?.[0], c)
    setControl(p, ik.y, c.target?.[1], c)
    b.ik = ik
    return b.id
  }
  if (c.op === 'attach') {
    for (const ref of c.layers) {
      const l = layerBy(p, ref)
      if (l.locked) throw Error('请先解锁图层：' + l.name)
      r.bindings = r.bindings.filter((b) => b.layer !== l.id)
      if (c.bone) {
        const b = byBone(r, c.bone)
        if (r.meshes.some((m) => m.layer === l.id)) throw Error('该层已用网格蒙皮，请在网格中设置权重')
        r.bindings.push({
          layer: l.id,
          bone: b.id,
          root: p.production?.links?.find((v) => Object.values(v.layers).includes(l.id))?.id,
          mode: c.mode ?? 'rigid',
          weight: c.weight ?? 1,
          offset: c.offset ?? [0, 0],
          rotate: c.rotate ?? true,
        })
      }
    }
    return
  }
  if (c.remove) {
    r.seams = r.seams.filter((a) => a.id !== c.id)
    return
  }
  const b = byBone(r, must(c.bone, '请选择关节骨骼'))
  const seam = {
    id: c.id ?? uid(),
    bone: b.id,
    layers: must(c.layers, '需要两层以上').map((n) => layerBy(p, n).id),
    radius: c.radius ?? 8,
    width: c.width ?? 3,
    stroke: c.stroke ?? '#16151c',
    fill: c.fill ?? '#fff0c5',
  }
  upsert(r.seams, seam)
  validateRig(r, p.layers)
  return seam.id
}
