import { z } from 'zod'
import {
  type Layer,
  type Project,
  type Point,
  colorSpec,
  idSpec,
  moment,
  fraction,
  track,
  near,
  easing,
} from '../model'
import { frameNumber, spanCues, saveKnot, stamp } from '../ink/score'
import { layerBy } from '../clips'
import { mul, point, inverse, transform, value, type Matrix } from '../motion'
import { book, clipID, type Effect, type Seam, type Rig, upsert } from './data'
import { uid } from '../model'
import { byBone } from './rig'
import { cropAt } from '../ink/crop'

export const effectCommand = z.strictObject({
  op: z.literal('effect'),
  id: idSpec.optional(),
  type: z.enum(['mask', 'solid', 'order', 'line', 'blur']).optional(),
  radius: z.number().nonnegative().optional(),
  frame: moment.optional(),
  ease: easing.optional(),
  removeKey: z.boolean().optional(),
  layers: z.array(z.string()).optional(),
  children: z.boolean().optional(),
  from: moment.optional(),
  to: moment.optional(),
  source: z.string().optional(),
  sourcePart: z.string().trim().min(1).nullable().optional(),
  inverted: z.boolean().optional(),
  follow: z.boolean().optional(),
  maskOnly: z.boolean().optional(),
  color: colorSpec.optional(),
  amount: fraction.optional(),
  line: z.enum(['normal', 'camera', 'screen']).optional(),
  relative: z.string().optional(),
  front: z.boolean().optional(),
  remove: z.boolean().optional(),
})
export function editEffect(p: Project, o: z.infer<typeof effectCommand>) {
  const b = book(p),
    list = (b.effects ??= []),
    key = clipID(p),
    old = list.find((e) => e.id === o.id)
  if (o.remove) {
    if (!old) throw Error('效果不存在')
    list.splice(list.indexOf(old), 1)
    return
  }
  if (old && old.clip !== key) throw Error('效果不属于此动作')
  const type = o.type ?? old?.type
  if (!type) throw Error('请选择效果类型')
  const layers = new Set(o.layers?.map((v) => layerBy(p, v).id) ?? old?.layers)
  if (o.children)
    for (const l of p.layers) {
      let id = l.parent
      while (id) {
        if (layers.has(id)) {
          layers.add(l.id)
          break
        }
        id = p.layers.find((x) => x.id === id)?.parent
      }
    }
  if (!layers.size) throw Error('请选择应用图层')
  if (p.layers.some((l) => layers.has(l.id) && l.locked)) throw Error('效果目标中有锁定层')
  const from = frameNumber(p, o.from ?? old?.from ?? 0),
    to = frameNumber(p, o.to ?? old?.to ?? p.frames)
  if (from < 0 || to <= from || to > p.frames) throw Error('效果帧区间超出动作长度')
  const e: Effect = {
    ...old,
    ...spanCues(o, old),
    id: o.id ?? uid(),
    type,
    clip: key,
    layers: [...layers],
    from,
    to,
  }
  if (type === 'mask') {
    e.source = layerBy(p, o.source ?? old?.source ?? '').id
    e.sourcePart = o.sourcePart === null ? undefined : (o.sourcePart ?? old?.sourcePart)
    if (e.sourcePart && !layerBy(p, e.source).live) throw Error('指定分件需要程序层、动态画稿或分件图层')
    if (layers.has(e.source)) throw Error('图层不能遮罩自身')
    e.maskOnly = o.maskOnly ?? old?.maskOnly ?? false
    e.inverted = o.inverted ?? old?.inverted ?? false
    e.follow = o.follow ?? old?.follow ?? false
  }
  if (type === 'order') {
    e.relative = o.relative === undefined ? old?.relative : o.relative ? layerBy(p, o.relative).id : undefined
    if (e.relative && layers.has(e.relative)) throw Error('参照层不能在排序选区内')
    e.front = o.front ?? old?.front ?? true
  }
  if (type === 'solid') {
    e.color = o.color ?? old?.color ?? '#000000'
    e.amount = o.amount ?? old?.amount ?? 1
  }
  if (type === 'blur') {
    const radius = (e.radius ??= track(o.frame === undefined ? (o.radius ?? 12) : 0))
    if (o.frame !== undefined) {
      const at = stamp(p, o.frame)
      if (o.removeKey) radius.keys = radius.keys.filter((k) => !near(k.t, at.t))
      else {
        if (o.radius === undefined) throw Error('请指定模糊半径 radius')
        if (!radius.keys.length && at.t > 0) saveKnot(radius, { t: 0 }, radius.base, o.ease ?? 'smooth')
        saveKnot(radius, at, o.radius, o.ease ?? 'smooth')
      }
    } else if (o.removeKey) throw Error('请指定要移除的模糊关键帧')
    else if (o.radius !== undefined) radius.base = o.radius
  } else {
    delete e.radius
    if (o.radius !== undefined || o.frame !== undefined || o.removeKey)
      throw Error('只有模糊效果可用 radius 和 frame')
  }
  if (type === 'line') e.line = o.line ?? old?.line ?? 'camera'
  upsert(list, e)
  return e.id
}

export function validateEffects(layers: Layer[], list: Effect[]) {
  const have = new Set(layers.map((l) => l.id))
  const edges = new Map<string, Set<string>>()
  for (const e of list) {
    if (e.to <= e.from) throw Error('效果时间无效')
    for (const id of [...e.layers, e.source, e.relative])
      if (id && !have.has(id)) throw Error('此图层仍被效果引用：' + id)
    if (e.type === 'mask') {
      if (!e.source) throw Error('遮罩缺少来源')
      for (const id of e.layers) {
        if (!edges.has(id)) edges.set(id, new Set())
        edges.get(id)!.add(e.source)
      }
    }
  }
  const visiting = new Set<string>(),
    seen = new Set<string>()
  const visit = (id: string) => {
    if (visiting.has(id)) throw Error('不能循环遮罩')
    if (seen.has(id)) return
    visiting.add(id)
    for (const child of edges.get(id) ?? []) visit(child)
    visiting.delete(id)
    seen.add(id)
  }
  edges.forEach((_, id) => visit(id))
}

type Join = Seam & { center: Point; zoom: number }
export type Look = {
  crop?: string
  blur?: number
  lineScale?: number
  inks?: { color: string; amount: number }[]
  masks?: { id: string; inverted: boolean; part?: string }[]
  joint?: Join
}
export const looks = new WeakMap<Layer, Look>()
// A tile must include all contributing neighbouring samples before the
// Gaussian is evaluated. The radius is in stage pixels, not device pixels.
export function blurBleed(p: Project, width: number, height: number) {
  let max = 0
  for (const l of p.layers) if (l.visible) max = Math.max(max, looks.get(l)?.blur ?? 0)
  if (!max) return 0
  return Math.ceil(4 * max * Math.sqrt((width * height) / (p.width * p.height))) + 3
}
function style(l: Layer) {
  if (!looks.has(l)) looks.set(l, {})
  return looks.get(l)!
}
function order(p: Project, e: Effect) {
  const set = new Set(e.layers)
  const moved = p.layers.filter((l) => set.has(l.id)),
    rest = p.layers.filter((l) => !set.has(l.id))
  const at = e.relative
    ? rest.findIndex((l) => l.id === e.relative) + (e.front ? 1 : 0)
    : e.front
      ? rest.length
      : 0
  rest.splice(at, 0, ...moved)
  p.layers = rest
}
export function beforeLens(frame: Project, original: Project, mats: Map<string, Matrix>, effects: Effect[]) {
  const follow = new Map<string, string>()
  for (const e of effects) {
    if (e.type === 'order') order(frame, e)
    else if (e.type === 'solid')
      for (const id of e.layers)
        (style(layerBy(frame, id)).inks ??= []).push({ color: e.color!, amount: e.amount ?? 1 })
    else if (e.type === 'mask') {
      const source = layerBy(frame, e.source!)
      if (e.maskOnly) source.visible = false
      for (const id of e.layers) {
        const l = layerBy(frame, id)
        ;(style(l).masks ??= []).push({ id: source.id, inverted: !!e.inverted, part: e.sourcePart })
        if (e.follow) follow.set(id, source.id)
      }
    }
  }
  // Apply a matte's relative change once. Sibling shadows and highlights
  // already share the character/root movement; nested mattes resolve upstream.
  const parents = (id: string) => {
    const result: string[] = []
    let l = layerBy(frame, id)
    while (l.parent) {
      result.push(l.parent)
      l = layerBy(frame, l.parent)
    }
    return result
  }
  const rest = (id: string) => transform(layerBy(original, id), original, 0)
  const apply = (id: string) => {
    const source = follow.get(id)
    if (!source) return
    follow.delete(id)
    apply(source)
    const root = parents(id)
    if (root.includes(source)) return
    const chain = parents(source)
    const common = root.find((item) => chain.includes(item))
    let basis = mats.get(id)!
    if (common) basis = mul(rest(common), mul(inverse(mats.get(common)!), basis))
    const links = original.production?.rigs?.[clipID(original)]?.bindings
    const owner = links?.find((v) => v.layer === source)?.bone
    if (owner && owner === links?.find((v) => v.layer === id)?.bone) return
    mats.set(id, mul(mats.get(source)!, mul(inverse(rest(source)), basis)))
  }
  for (const id of follow.keys()) apply(id)
}
const mag = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
export function afterLens(frame: Project, world: Map<string, Matrix>, t: number, fx: Effect[], rig?: Rig) {
  const zoom = (l: Layer) => mag(transform(l, frame, t)) / Math.max(0.000001, mag(world.get(l.id)!))
  for (const l of frame.layers) {
    const crop = cropAt(l.live?.clipKeys, t, l.live?.clip)
    if (crop) style(l).crop = crop
    const blur = fx.findLast((e) => e.type === 'blur' && e.layers.includes(l.id))?.radius
    if (blur) {
      const radius = value(blur, t, frame)
      if (radius > 0) style(l).blur = radius
    }
    const mode = fx.findLast((e) => e.type === 'line' && e.layers.includes(l.id))?.line
    const deform = rig?.bindings.some((b) => b.layer === l.id) || rig?.meshes.some((m) => m.layer === l.id)
    if (mode === 'screen') style(l).lineScale = 1
    else if (mode === 'camera' || (!mode && deform)) style(l).lineScale = zoom(l)
  }
  if (!rig) return
  for (const seam of rig.seams) {
    const b = byBone(rig, seam.bone),
      bind = rig.bindings.find((r) => r.bone === b.id && seam.layers.includes(r.layer))
    const l = layerBy(frame, bind?.layer ?? seam.layers.at(-1)!)
    const baseScale = bind?.root ? mag(world.get(bind.root) ?? [1, 0, 0, 1, 0, 0]) : 1
    const joint = {
      ...seam,
      radius: seam.radius * baseScale,
      center: point(transform(l, frame, t), ...b.head),
      zoom: zoom(l),
    }
    for (const id of seam.layers) style(layerBy(frame, id)).joint = joint
  }
}
