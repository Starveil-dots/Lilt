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
import { extent, frameFilters, layerFilters } from './frame-fx'
import {
  fxChannel,
  fxInput,
  fxFields,
  fxKeys,
  isScreen,
  fxDefaults,
  screenTypes,
  verifyFx,
} from './effect-data'

export const effectCommand = z.strictObject({
  op: z.literal('effect'),
  id: idSpec.optional(),
  type: z.enum(['mask', 'solid', 'order', 'line', 'blur', ...screenTypes]).optional(),
  ...fxInput,
  target: z.enum(['frame', 'layers']).optional(),
  center: z.tuple([z.number(), z.number()]).optional(),
  channel: fxChannel.optional(),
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
  const target = o.target ?? (o.layers ? 'layers' : old?.target)
  if (target === 'frame' && (o.layers?.length || o.children)) throw Error('整幅效果不同时指定图层')
  const layers = new Set(target === 'frame' ? [] : (o.layers?.map((v) => layerBy(p, v).id) ?? old?.layers))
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
  if (!layers.size && target !== 'frame') throw Error('请选择应用图层')
  if (p.layers.some((l) => layers.has(l.id) && l.locked)) throw Error('效果目标中有锁定层')
  const from = frameNumber(p, o.from ?? old?.from ?? 0),
    to = frameNumber(p, o.to ?? old?.to ?? p.frames)
  if (from < 0 || to <= from || to > p.frames) throw Error('效果帧区间超出动作长度')
  const e: Effect = {
    ...(old?.type === type ? old : undefined),
    ...spanCues(o, old),
    id: o.id ?? uid(),
    type,
    target: target === 'frame' ? 'frame' : undefined,
    clip: key,
    layers: [...layers],
    from,
    to,
  }
  if (isScreen(type)) {
    const opts = { ...o }
    if (o.center) {
      if (o.centerX !== undefined || o.centerY !== undefined)
        throw Error('请用 center 或 centerX / centerY，不能同时指定')
      ;[opts.centerX, opts.centerY] = o.center
    }
    if (
      o.amount !== undefined ||
      o.source !== undefined ||
      o.sourcePart !== undefined ||
      o.line !== undefined ||
      o.color !== undefined ||
      o.relative !== undefined ||
      o.inverted !== undefined ||
      o.follow !== undefined ||
      o.front !== undefined ||
      o.maskOnly !== undefined
    )
      throw Error(type + ' 不接受遮罩、着色或层序参数')
    const allowed = fxFields[type]
    const fields = fxKeys.filter((k) => opts[k] !== undefined)
    for (const k of fields) if (!allowed.includes(k)) throw Error(type + ' 不支持 ' + k)
    if (o.channel && !o.removeKey) throw Error('channel 只用于移除单个参数键')
    if (o.channel && !allowed.includes(o.channel)) throw Error(type + ' 不支持 ' + o.channel)
    if (o.removeKey && fields.length) throw Error('删除关键帧时不能同时写入数值')
    const defaults = fxDefaults(p, type)
    const at = o.frame !== undefined ? stamp(p, o.frame, false, true) : undefined
    if (!at && (o.removeKey || o.ease)) throw Error('请指定参数关键帧 frame')
    if (at && !fields.length && !o.removeKey) throw Error('请指定要打键的效果参数')
    const params = (e.parameters ??= {})
    for (const k of o.removeKey ? (o.channel ? [o.channel] : allowed) : fields) {
      const tr = (params[k] ??= track(defaults[k]))
      if (at) {
        if (o.removeKey) tr.keys = tr.keys.filter((q) => !near(q.t, at.t))
        else saveKnot(tr, at, opts[k]!, o.ease ?? (k === 'seed' ? 'hold' : 'linear'))
      } else {
        if (tr.keys.length) throw Error(k + ' 已有关键帧，请指定 frame 或先删除参数键')
        tr.base = opts[k]!
      }
    }
    verifyFx(e.type, e.target, e.layers, e.parameters)
    upsert(list, e)
    return e.id
  }
  if (target === 'frame' || o.center || o.channel || fxKeys.some((k) => k !== 'radius' && o[k] !== undefined))
    throw Error('该效果不支持整幅目标或此参数')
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
  const sx = width / p.width,
    sy = height / p.height
  for (const l of p.layers)
    if (l.visible)
      max = Math.max(
        max,
        4 * (looks.get(l)?.blur ?? 0) * Math.sqrt(sx * sy) + extent(layerFilters.get(l), sx, sy),
      )
  const sum = max + extent(frameFilters.get(p), sx, sy)
  return sum ? Math.ceil(sum) + 3 : 0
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
