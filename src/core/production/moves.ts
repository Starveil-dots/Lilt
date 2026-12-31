import { z } from 'zod'
import {
  type Project,
  type Track,
  activeCell,
  poseChannels,
  uid,
  idSpec,
  at,
  fraction,
  clamp,
  easing,
} from '../model'
import { value, putKey } from '../motion'
import { actions, clipProject, current, layerBy, setTile } from '../clips'
import { book, clipID, type Pose, type Strip, name, must, pos, upsert } from './data'
import { rigOf, byBone, solve } from './rig'
import { match, stripLength, sizeOf, resolveMixer } from './mixer'
import { sampleLayer } from './evaluate'
import { loopSection } from './strip-time'
import { samplingTime } from './timing'
import { aliasImage } from '../images'
const mapping = z.record(idSpec, idSpec)
const targets = { layers: z.array(name).optional(), bones: z.array(name).optional() }
export const poseCommand = z.strictObject({
  op: z.literal('pose'),
  id: idSpec.optional(),
  name: name.optional(),
  frame: at.optional(),
  ...targets,
  remove: z.boolean().optional(),
})
export const applyPoseCommand = z.strictObject({
  op: z.literal('applyPose'),
  pose: name,
  frame: at,
  mirror: z.boolean().optional(),
  weight: fraction.optional(),
  ease: easing.optional(),
  ...targets,
  map: mapping.optional(),
  boneMap: mapping.optional(),
})
export const stripCommand = z.strictObject({
  op: z.literal('strip'),
  id: idSpec.optional(),
  name: name.optional(),
  source: name.optional(),
  at: at.optional(),
  from: at.optional(),
  to: pos.optional(),
  speed: pos.optional(),
  lane: name.optional(),
  repeat: pos.optional(),
  amplitude: at.optional(),
  influence: fraction.optional(),
  reverse: z.boolean().optional(),
  muted: z.boolean().optional(),
  fadeIn: at.optional(),
  fadeOut: at.optional(),
  blend: z.enum(['replace', 'add']).optional(),
  content: z.enum(['motion', 'cells', 'both']).optional(),
  map: mapping.optional(),
  boneMap: mapping.optional(),
  ...targets,
  channels: z.array(z.enum(poseChannels)).optional(),
  remove: z.boolean().optional(),
  unique: z.boolean().optional(),
  crossfade: z.strictObject({ after: idSpec, frames: pos }).optional(),
  split: z.boolean().optional(),
  resetClock: z.boolean().optional(),
  duplicate: z.boolean().optional(),
  extend: z.boolean().optional(),
  index: z.int().nonnegative().optional(),
})
type SavePose = z.infer<typeof poseCommand>
type Stamp = z.infer<typeof applyPoseCommand>
type StripEdit = z.infer<typeof stripCommand>
const choices = (p: Project, layers?: string[]) => (layers ? layers.map((id) => layerBy(p, id)) : p.layers)
function capture(p: Project, c: SavePose) {
  const b = book(p),
    list = (b.poses ??= []),
    t = c.frame ?? 0
  if (t >= p.frames) throw Error('姿势帧超出动作范围')
  if (c.remove) {
    if (!list.some((a) => a.id === c.id)) throw Error('姿势不存在')
    b.poses = list.filter((a) => a.id !== c.id)
    return
  }
  const layers = choices(p, c.layers).map((l) => sampleLayer(l, p, samplingTime(p, l, t)))
  const rig = resolveMixer(p, layers, t, rigOf(p)),
    solved = rig ? solve(rig, p, t) : undefined
  const bones = rig ? (c.bones ? c.bones.map((id) => byBone(rig, id)) : rig.bones) : []
  if (!bones.length && !layers.length) throw Error('请至少选择一个部件')
  const pose: Pose = {
    id: c.id ?? uid(),
    name: c.name ?? '姿势 ' + (list.length + 1),
    clip: clipID(p),
    frame: t,
    layers: layers.map((l) => {
      const tile = l.image ? (activeCell(l, t).tile ?? 0) : undefined
      return {
        id: l.id,
        name: l.name,
        values: {
          x: value(l.x, t, p),
          y: value(l.y, t, p),
          rotation: value(l.rotation, t, p),
          scaleX: value(l.scaleX, t, p),
          scaleY: value(l.scaleY, t, p),
          opacity: value(l.opacity, t, p),
        },
        tile,
        tileName: tile !== undefined ? p.tileNames?.[l.image!.asset]?.[tile] : undefined,
        pins: l.pins.map((q) => ({
          id: q.id,
          name: q.name,
          dx: value(q.dx, t, p),
          dy: value(q.dy, t, p),
          close: value(q.close, t, p),
        })),
      }
    }),
    bones: bones.map((b) => {
      const j = solved!.get(b.id)!
      return {
        id: b.id,
        name: b.name,
        size: sizeOf(b),
        rotation: j.angle,
        x: value(b.x, t, p),
        y: value(b.y, t, p),
        length: value(b.length, t, p),
        goal: j.target ? [j.target.x - b.tail[0], j.target.y - b.tail[1]] : undefined,
      }
    }),
  }
  upsert(list, pose)
  return pose.id
}
function stamp(p: Project, c: Stamp) {
  const pose = must(
    p.production?.poses?.find((v) => v.id === c.pose || v.name === c.pose),
    '姿势不存在',
  )
  const t = c.frame,
    w = c.weight ?? 1,
    sign = c.mirror ? -1 : 1,
    rig = rigOf(p)
  if (t >= p.frames) throw Error('姿势帧超出动作范围')
  const set = (tr: Track, v: number) => {
    const prev = value(tr, t, p)
    if (!tr.keys.length && t > 0) putKey(tr, 0, tr.base, 'hold')
    putKey(tr, t, prev + (v - prev) * w, c.ease ?? 'hold')
  }
  if (!w) return 0
  let n = 0
  for (const l of choices(p, c.layers)) {
    if (l.locked) continue
    const id = c.map?.[l.id]
    const src = id ? pose.layers.find((q) => q.id === id || q.name === id) : match(pose.layers, l, !!c.mirror)
    if (!src) continue
    n++
    for (const k of poseChannels) set(l[k], src.values[k] * (k === 'x' || k === 'rotation' ? sign : 1))
    if (l.image && src.tile !== undefined && w >= 0.5) {
      const ix = src.tileName ? p.tileNames?.[l.image.asset]?.indexOf(src.tileName) : undefined
      const pos = ix !== undefined && ix >= 0 ? ix : src.tile
      if (pos < l.image.rows * l.image.cols) setTile(p, l, t, pos)
    }
    for (const pin of l.pins) {
      const q = match(src.pins, pin, !!c.mirror)
      if (!q) continue
      set(pin.dx, q.dx * sign)
      set(pin.dy, q.dy)
      set(pin.close, q.close)
    }
  }
  if (rig)
    for (const b of c.bones ? c.bones.map((id) => byBone(rig, id)) : rig.bones) {
      const id = c.boneMap?.[b.id]
      const src = id ? pose.bones.find((q) => q.id === id || q.name === id) : match(pose.bones, b, !!c.mirror)
      if (!src) continue
      n++
      const ratio = sizeOf(b) / src.size
      set(b.rotation, clamp(src.rotation * sign, b.min, b.max))
      set(b.length, src.length)
      set(b.x, src.x * sign * ratio)
      set(b.y, src.y * ratio)
      if (src.goal && b.ik) {
        set(b.ik.x, b.tail[0] + src.goal[0] * sign * ratio)
        set(b.ik.y, b.tail[1] + src.goal[1] * ratio)
      }
    }
  if (!n) throw Error('找不到同名部件或骨骼，请先配对')
  return n
}
import { mapSheets } from '../ink/sprite'
function isolate(p: Project, source: Project) {
  const b = book(p),
    id = uid(),
    old = clipID(source),
    src = current(source)
  const aliases = new Map<string, string>()
  const rename = (original: string) => {
    if (!aliases.has(original)) {
      const key = uid()
      aliases.set(original, key)
      p.assets[key] = p.assets[original]
      const labels = p.tileNames?.[original]
      if (labels) (p.tileNames ??= {})[key] = labels.slice()
      aliasImage(original, key)
    }
    return aliases.get(original)!
  }
  const layers = src.layers.map((l) =>
    mapSheets(l.image ? { ...l, image: { ...l.image, asset: rename(l.image.asset) } } : { ...l }, rename),
  )
  const extra = actions(p)
  const label = src.action.name + ' · 独立 ' + (extra.length + 1)
  ;(p.clips ??= []).push({
    ...src,
    layers,
    action: { id, name: label, order: Math.max(...extra.map((c) => c.action.order)) + 1 },
  })
  if (b.rigs?.[old]) b.rigs[id] = JSON.parse(JSON.stringify(b.rigs[old]))
  return id
}

function associate(p: Project, source: Project, c: StripEdit) {
  const map: Record<string, string> = {},
    bones: Record<string, string> = {}
  if (c.map) for (const [dst, src] of Object.entries(c.map)) map[layerBy(p, dst).id] = layerBy(source, src).id
  else
    for (const l of choices(p, c.layers)) {
      if (l.locked) continue
      const other = match(source.layers, l)
      if (other) map[l.id] = other.id
    }
  const r = rigOf(p),
    from = rigOf(source)
  if (r && from) {
    if (c.boneMap)
      for (const [dst, src] of Object.entries(c.boneMap)) bones[byBone(r, dst).id] = byBone(from, src).id
    else if (!c.layers || c.bones)
      for (const bone of c.bones ? c.bones.map((id) => byBone(r, id)) : r.bones) {
        const other = match(from.bones, bone)
        if (other) bones[bone.id] = other.id
      }
  }
  if (!Object.keys(map).length && !Object.keys(bones).length)
    throw Error('没有同名图层或骨骼。可设置目标到来源的 map / boneMap。')
  return { map, bones }
}
function strips(p: Project, c: StripEdit) {
  const b = book(p),
    clip = clipID(p),
    list = (b.strips ??= [])
  const old = list.find((s) => s.id === c.id)
  if (old && old.clip !== clip) throw Error('动作片段不属于此动作')
  if (c.remove) {
    if (!old) throw Error('片段不存在')
    list.splice(list.indexOf(old), 1)
    return
  }
  if (c.duplicate && !old) throw Error('请选择要复制的动作片段')
  if (c.split) {
    if (!old || old.repeat <= 1) throw Error('请选择有多次循环的片段')
    if (old.repeat > Math.max(1, p.frames) && stripLength(p, old) > p.frames + 1)
      throw Error('拆分会超出时间轴，请先延长动作或减少循环次数')
    const duration = stripLength(p, old) / old.repeat
    if (duration < 1 && old.repeat > p.frames) throw Error('循环周期不足一帧，请先放慢速度再拆分')
    const pieces: Strip[] = []
    for (let i = 0; i < old.repeat; i++) {
      const section = loopSection(p, old, i)
      if (!section) continue
      pieces.push({
        ...old,
        ...section,
        id: pieces.length ? uid() : old.id,
        name: old.name + ' · ' + (i + 1),
        repeat: Math.min(1, old.repeat - i),
        fadeIn: i ? 0 : old.fadeIn,
        fadeOut: i + 1 >= old.repeat ? old.fadeOut : 0,
      })
    }
    if (!pieces.length) throw Error('该片段没有独立循环')
    const position = list.indexOf(old)
    list.splice(position, 1)
    for (let i = 0; i < pieces.length; i += 4096) list.splice(position + i, 0, ...pieces.slice(i, i + 4096))
    return pieces.map((s) => s.id)
  }
  const src = clipProject(p, c.source ?? old?.source)
  const different = clipID(src) !== old?.source
  const matching =
    !old || different || c.layers || c.map || c.boneMap || c.bones
      ? associate(p, src, c)
      : { map: old.map, bones: old.bones }
  const ref = c.unique ? isolate(p, src) : clipID(src)
  const s: Strip = {
    id: c.duplicate ? uid() : (c.id ?? uid()),
    clip,
    source: ref,
    name: c.name ?? old?.name ?? current(src).action.name,
    lane: c.lane ?? old?.lane ?? '动作',
    clock: c.resetClock || different ? undefined : old?.clock,
    at: c.at ?? (old ? old.at + (c.duplicate ? stripLength(p, old) : 0) : 0),
    from: c.from ?? (!different && old ? old.from : 0),
    to: c.to ?? (!different && old ? old.to : src.frames),
    speed: c.speed ?? old?.speed ?? 1,
    repeat: c.repeat ?? old?.repeat ?? 1,
    amplitude: c.amplitude ?? old?.amplitude ?? 1,
    influence: c.influence ?? old?.influence ?? 1,
    fadeIn: c.fadeIn ?? old?.fadeIn ?? 0,
    fadeOut: c.fadeOut ?? old?.fadeOut ?? 0,
    reverse: c.reverse ?? old?.reverse ?? false,
    blend: c.blend ?? old?.blend ?? 'replace',
    muted: c.muted ?? old?.muted ?? false,
    content: c.content ?? old?.content ?? 'both',
    channels: c.channels ?? old?.channels,
    ...matching,
  }
  if (s.to <= s.from || s.to > src.frames) throw Error('源动作裁切范围无效')
  if (c.crossfade) {
    const prev = list.find((a) => a.id === c.crossfade!.after && a.clip === clip)
    if (!prev || prev.id === s.id || prev.muted) throw Error('请选择本动作中已启用的前一片段')
    if (old && !c.duplicate && list.indexOf(prev) > list.indexOf(old)) throw Error('接续片段应在前一片段上方')
    const frames = c.crossfade.frames,
      duration = stripLength(p, prev)
    if (frames > Math.min(duration, stripLength(p, s))) throw Error('交叠区间不能长于任一动作片段')
    if (!Object.keys(s.map).some((id) => prev.map[id]) && !Object.keys(s.bones).some((id) => prev.bones[id]))
      throw Error('两段动作没有共同的部件或骨骼')
    // Crossfade once: fade B into a full-strength A. Also fading A out
    // would mix the unanimated rest pose into the centre of the transition.
    s.at = prev.at + duration - frames
    s.blend = 'replace'
    s.fadeIn = frames
    prev.fadeOut = 0
  }
  const end = s.at + stripLength(p, s)
  if (!Number.isSafeInteger(Math.ceil(end))) throw Error('片段时长超出精确帧号范围，请检查速度与循环次数')
  if (c.extend) p.frames = Math.max(p.frames, Math.ceil(end))
  if (s.at >= p.frames) throw Error('起点超出目标片长，请启用延长动作')
  upsert(list, s)
  if (c.index !== undefined) {
    const i = list.findIndex((a) => a.id === s.id)
    list.splice(i, 1)
    list.splice(c.index, 0, s)
  }
  return s.id
}
export function editMoves(p: Project, c: Stamp | SavePose | StripEdit) {
  if (c.op === 'pose') return capture(p, c)
  if (c.op === 'applyPose') return stamp(p, c)
  return strips(p, c)
}
