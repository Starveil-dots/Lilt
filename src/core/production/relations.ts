import { verifyInk } from '../ink/validate'
import { verifyFx } from './effect-data'
import { shiftVoices } from './live-time'
import type { Project, Track, Cue } from '../model'
import type { Production, Rig, Camera, Instance } from './data'
export const localClips = (l: Instance) => [...Object.values(l.clips), ...Object.keys(l.takes ?? {})]
export const masters = (l: Instance) => [
  ...Object.entries(l.clips),
  ...Object.entries(l.takes ?? {}).map(([id, source]) => [source, id]),
]
export const sourceClip = (l: Instance, clip: string) =>
  l.takes?.[clip] ?? Object.entries(l.clips).find(([, id]) => id === clip)?.[0]

// Called both on disk reads and on edits. Avoid re-parsing every SVG path on
// every pointer move: relationships only depend on ids and time bounds.
export function checkRelations(p: Project) {
  const b = p.production
  if (!b) return
  verifyInk(p)
  const list = [p, ...(p.clips ?? [])]
  const clips = new Map(list.map((c) => [c.action?.id ?? 'main', c]))
  const get = (id: string) => {
    const c = clips.get(id)
    if (!c) throw Error('找不到仍被引用的动作：' + id)
    return c
  }
  const layers = new Map(list.map((c) => [c.action?.id ?? 'main', new Map(c.layers.map((l) => [l.id, l]))]))
  const has = (clip: string, id: string | undefined, where: string) => {
    if (id && !layers.get(clip)?.has(id)) throw Error(where + ' 仍在引用图层：' + id)
  }
  for (const q of b.flat?.grades ?? []) {
    if (q.to <= q.from) throw Error('整组外观时间段无效')
    if (q.shot) {
      const shot = b.shots.find((s) => s.id === q.shot)
      if (!shot) throw Error('整组外观仍在引用镜头：' + q.shot)
      if (shot.external) continue
    }
    get(q.clip)
    for (const layer of q.layers) has(q.clip, layer, '整组外观')
    for (const area of q.rim?.protect ?? []) has(q.clip, area.layer, '亮边避光区')
  }
  for (const sub of b.flat?.subtitles ?? []) if (sub.clip !== '@film') get(sub.clip)
  for (const id of Object.keys(b.flat?.beats ?? {})) get(id)
  const cam = (clip: string, c?: Camera) => {
    if (!c) return
    has(clip, c.follow, '摄影机跟随')
    for (const id of Object.keys(c.depth)) has(clip, id, '视差')
  }
  for (const [id, c] of Object.entries(b.cameras)) {
    get(id)
    cam(id, c)
  }
  for (const id of Object.keys(b.rigs ?? {})) get(id)
  for (const s of b.shots) {
    if (s.external?.embedded && !b.packed?.[s.external.embedded]) throw Error('找不到内嵌镜头：' + s.name)
    if (s.external && (s.external.width !== p.width || s.external.height !== p.height))
      throw Error('请先将镜头与总工程的画布尺寸统一：' + s.name)
    const source = s.external ?? get(s.clip)
    if (s.from >= s.to || s.to > source.frames + 1e-7) throw Error('镜头范围超出动作：' + s.name)
    if (s.external) continue
    cam(s.clip, s.camera)
    for (const id of [...(s.hidden ?? []), ...Object.keys(s.overrides ?? {})])
      has(s.clip, id, '镜头「' + s.name + '」')
  }
  if (b.music && !['none', 'shots'].includes(b.music)) {
    if (!get(b.music).audio) throw Error('请先解除全片的原声锁定')
  }
  for (const a of b.audio ?? []) if (a.clip !== '@film') get(a.clip)
  for (const v of b.mouths ?? []) has(v.clip, v.layer, '口型设置')
  for (const v of b.voices ?? []) get(v.clip)
  for (const fx of b.effects ?? []) {
    get(fx.clip)
    verifyFx(fx.type, fx.target, fx.layers, fx.parameters)
    if (fx.type === 'solid' && !fx.color) throw Error('单色效果缺少颜色')
    for (const id of [...fx.layers, fx.relative, fx.source]) has(fx.clip, id, '合成效果')
  }
  for (const e of b.exposures) {
    get(e.clip)
    if (e.to <= e.from) throw Error('无效曝光区间')
    for (const id of e.layers) has(e.clip, id, '曝光表')
  }
  for (const a of b.angles ?? []) {
    get(a.clip)
    get(a.source)
    for (const [id, source] of Object.entries(a.layers)) {
      has(a.clip, id, '角度「' + a.name + '」')
      has(a.source, source, '角度「' + a.name + '」')
    }
  }
  for (const t of b.turns ?? []) {
    get(t.clip)
    if (t.angle && !b.angles?.some((a) => a.id === t.angle && a.clip === t.clip && a.group === t.group))
      throw Error('朝向键引用的角度不存在')
  }
  for (const s of b.strips ?? []) {
    get(s.clip)
    if (s.to > get(s.source).frames + 1e-7 || s.from >= s.to) throw Error('动作片段引用或范围无效：' + s.name)
    for (const [id, ref] of Object.entries(s.map)) {
      has(s.clip, id, '动作片段「' + s.name + '」')
      has(s.source, ref, '动作片段「' + s.name + '」')
    }
    for (const [id, ref] of Object.entries(s.bones)) {
      if (
        !b.rigs?.[s.source]?.bones.some((b) => b.id === ref) ||
        !b.rigs?.[s.clip]?.bones.some((b) => b.id === id)
      )
        throw Error('动作片段仍在使用该骨骼：' + s.name)
    }
  }
  for (const l of b.links ?? []) {
    if (l.clips[l.source] !== l.target) throw Error('资产映射丢失：' + l.name)
    const refs = localClips(l)
    for (const id of refs) has(id, l.id, '角色根层「' + l.name + '」，请先断开引用')
    for (const key of Object.values(l.layers))
      if (!refs.some((id) => layers.get(id)?.has(key)))
        throw Error('不能直接移除「' + l.name + '」的源部件，可以隐藏它或先断开资产引用')
  }
}
export function rigTracks(r: Rig): Track[] {
  return [
    ...r.bones.flatMap((b) => [
      b.rotation,
      b.x,
      b.y,
      b.length,
      ...(b.follow ? [b.follow.offset] : []),
      ...(b.ik ? [b.ik.x, b.ik.y] : []),
    ]),
    ...r.meshes.flatMap((m) => m.vertices.flatMap((v) => [v.x, v.y])),
  ]
}
export const cameraTracks = (c: Camera) => [c.x, c.y, c.zoom, c.rotation]

export function scaleMotion(p: Project, ratio: number) {
  const b = p.production,
    clip = p.action?.id ?? 'main'
  if (!b) return
  const scaled = (cue: Cue, t: number) => ({
    ...cue,
    offset: b.flat?.beats[clip] ? (cue.offset ?? 0) * ratio : (cue.offset ?? 0) + t * (ratio - 1),
  })
  const remap = (tr: { keys: { t: number; when?: Cue }[] }) => {
    for (const k of tr.keys) {
      if (k.when) k.when = scaled(k.when, k.t)
      k.t *= ratio
    }
  }
  const rig = b.rigs?.[clip]
  if (rig) {
    rigTracks(rig).forEach(remap)
    for (const bone of rig.bones)
      if (bone.follow) {
        bone.follow.from *= ratio
        bone.follow.to *= ratio
      }
  }
  if (b.cameras[clip]) cameraTracks(b.cameras[clip]).forEach(remap)
  for (const e of b.effects ?? [])
    if (e.clip === clip) {
      if (e.radius) remap(e.radius)
      for (const tr of Object.values(e.parameters ?? {})) remap(tr)
    }
  for (const e of [...b.exposures, ...(b.effects ?? []), ...(b.flat?.grades ?? []), ...(b.flat?.ignores ?? [])])
    if (e.clip === clip) {
      if ('fromWhen' in e && e.fromWhen) e.fromWhen = scaled(e.fromWhen, e.from)
      if ('toWhen' in e && e.toWhen) e.toWhen = scaled(e.toWhen, e.to)
      if ('clipKeys' in e && e.clipKeys) remap({ keys: e.clipKeys })
      e.from *= ratio
      e.to *= ratio
    }
  if (b.flat) {
    const grid = b.flat.beats[clip]
    if (grid) {
      grid.beats = grid.beats.map((at) => at * ratio)
      grid.offset *= ratio
    }
    for (const c of b.flat.subtitles)
      if (c.clip === clip)
        for (const item of c.items) {
          item.from *= ratio
          item.to *= ratio
        }
  }
  for (const k of b.turns ?? []) if (k.clip === clip) k.at *= ratio
  shiftVoices(p, clip, (t) => t * ratio, ratio)
  for (const a of b.audio ?? [])
    if (a.clip === clip) {
      a.start *= ratio
      if (a.gainKeys) remap({ keys: a.gainKeys })
      a.fadeIn *= ratio
      a.fadeOut *= ratio
    }
  for (const s of b.strips ?? []) {
    if (s.source === clip) {
      s.from *= ratio
      s.to *= ratio
      s.speed *= ratio
    }
    if (s.clip === clip) {
      s.at *= ratio
      s.fadeIn *= ratio
      s.fadeOut *= ratio
      s.speed /= ratio
    }
  }
  for (const s of b.shots)
    if (!s.external && s.clip === clip) {
      s.from *= ratio
      s.to *= ratio
      if (s.camera) cameraTracks(s.camera).forEach(remap)
    }
  for (const pose of b.poses ?? []) if (pose.clip === clip) pose.frame *= ratio
}

export function resizeMotion(p: Project, sx: number, sy: number) {
  const b = p.production
  if (!b) return
  const size = Math.sqrt(sx * sy)
  const scale = (track: Track, amount: number) => {
    track.base *= amount
    for (const k of track.keys) k.v *= amount
  }
  const point = (q: [number, number]) => {
    q[0] *= sx
    q[1] *= sy
  }
  for (const camera of [...Object.values(b.cameras), ...b.shots.flatMap((s) => (s.camera ? [s.camera] : []))]) {
    scale(camera.x, sx)
    scale(camera.y, sy)
  }
  for (const r of Object.values(b.rigs ?? {})) {
    for (const bone of r.bones) {
      point(bone.head)
      point(bone.tail)
      scale(bone.x, sx)
      scale(bone.y, sy)
      if (bone.ik) {
        scale(bone.ik.x, sx)
        scale(bone.ik.y, sy)
      }
    }
    for (const link of r.bindings) point(link.offset)
    for (const seam of r.seams) {
      seam.radius *= size
      seam.width *= size
    }
    for (const mesh of r.meshes) {
      const rect = mesh.bounds
      rect.x *= sx
      rect.w *= sx
      rect.y *= sy
      rect.h *= sy
      for (const v of mesh.vertices) {
        scale(v.x, sx)
        scale(v.y, sy)
      }
    }
  }
  for (const shot of b.shots)
    for (const v of Object.values(shot.overrides ?? {})) {
      if (v.x !== undefined) v.x *= sx
      if (v.y !== undefined) v.y *= sy
    }
  for (const t of b.turns ?? []) t.axis *= sx
  for (const fx of b.effects ?? [])
    for (const [k, tr] of Object.entries(fx.parameters ?? {})) {
      if (['centerX', 'amplitude'].includes(k)) scale(tr, sx)
      if (['centerY', 'bandHeight'].includes(k)) scale(tr, sy)
      if (['radius', 'distance'].includes(k)) scale(tr, size)
    }
  for (const pose of b.poses ?? []) {
    for (const l of pose.layers) {
      l.values.x *= sx
      l.values.y *= sy
      for (const pin of l.pins) {
        pin.dx *= sx
        pin.dy *= sy
      }
    }
    for (const v of pose.bones) {
      v.x *= sx
      v.y *= sy
      v.size *= size
      if (v.goal) point(v.goal)
    }
  }
}
export function dropMotion(p: Project, id: string) {
  const b = p.production
  if (!b) return
  if (
    b.shots.some((s) => !s.external && s.clip === id) ||
    b.music === id ||
    b.links?.some((l) => Object.values(l.clips).includes(id)) ||
    b.strips?.some((s) => s.source === id && s.clip !== id) ||
    b.angles?.some((a) => a.source === id && a.clip !== id)
  )
    throw Error('动作仍在使用中，请先解除镜头、资产、角度或片段引用')
  for (const l of b.links ?? []) if (l.takes) delete l.takes[id]
  if (b.flat) {
    delete b.flat.beats[id]
    if (b.flat.ignores) b.flat.ignores = b.flat.ignores.filter((e) => e.clip !== id)
    if (b.flat.songStarts) delete b.flat.songStarts[id]
    b.flat.subtitles = b.flat.subtitles.filter((v) => v.clip !== id)
    b.flat.grades = b.flat.grades.filter(
      (g) => g.clip !== id || (g.shot && b.shots.some((s) => s.id === g.shot && s.external)),
    )
  }
  delete b.cameras[id]
  if (b.rigs) delete b.rigs[id]
  b.exposures = b.exposures.filter((v) => v.clip !== id)
  b.audio = b.audio?.filter((v) => v.clip !== id)
  b.mouths = b.mouths?.filter((v) => v.clip !== id)
  b.voices = b.voices?.filter((v) => v.clip !== id)
  b.angles = b.angles?.filter((v) => v.clip !== id)
  b.turns = b.turns?.filter((v) => v.clip !== id)
  b.effects = b.effects?.filter((v) => v.clip !== id)
  b.strips = b.strips?.filter((v) => v.clip !== id)
  // Poses contain a snapshot, not a live dependency on the deleted clip.
}
type CopyOpts = {
  old: string
  next: string
  uid: () => string
  frames: number
  still?: number
  sample?: (tr: Track, t: number) => number
}
export function duplicateMotion(b: Production, o: CopyOpts) {
  const q = { ...b }
  const { old, next, uid, still } = o
  if (b.links)
    q.links = b.links.map((l) => {
      const source = sourceClip(l, old)
      return source ? { ...l, takes: { ...l.takes, [next]: source } } : l
    })
  const stillFrame = (tracks: Track[]) => {
    if (still === undefined) return
    for (const tr of tracks) {
      tr.base = o.sample!(tr, still)
      tr.keys = []
    }
  }
  if (b.cameras[old]) {
    const c = structuredClone(b.cameras[old])
    stillFrame(cameraTracks(c))
    q.cameras = { ...b.cameras, [next]: c }
  }
  if (b.rigs?.[old]) {
    const r = structuredClone(b.rigs[old])
    stillFrame(rigTracks(r))
    q.rigs = { ...b.rigs, [next]: r }
  }
  const active = <T extends { clip: string }>(a: T) => a.clip === old
  const copy = <T extends { id: string; clip: string }>(list: T[]) =>
    list.map((a) => ({ ...a, id: uid(), clip: next }))
  const sounds = new Map<string, string>()
  if (still === undefined) {
    q.exposures = [...b.exposures, ...b.exposures.filter(active).map((e) => ({ ...e, clip: next }))]
    if (b.audio)
      q.audio = [
        ...b.audio,
        ...b.audio.filter(active).map((a) => {
          const id = uid()
          sounds.set(a.id, id)
          return { ...a, clip: next, id }
        }),
      ]
    if (b.strips)
      q.strips = [
        ...b.strips,
        ...copy(b.strips.filter(active)).map((s) => ({ ...s, source: s.source === old ? next : s.source })),
      ]
  }
  if (b.flat) {
    const f = (q.flat = { ...b.flat, beats: { ...b.flat.beats }, songStarts: { ...b.flat.songStarts } })
    if (f.beats[old]) f.beats[next] = structuredClone(f.beats[old])
    if (f.ignores && still === undefined) f.ignores = [...f.ignores, ...copy(f.ignores.filter(active))]
    if (f.songStarts[old] !== undefined) f.songStarts[next] = f.songStarts[old]
    f.grades = [
      ...f.grades,
      ...copy(
        f.grades.filter(
          (g) => !g.shot && active(g) && (still === undefined || (g.from <= still && g.to > still)),
        ),
      ).map((g) => (still === undefined ? g : { ...g, from: 0, to: o.frames })),
    ]
    if (still === undefined)
      f.subtitles = [...f.subtitles, ...f.subtitles.filter(active).map((s) => ({ ...s, clip: next }))]
  }
  if (b.effects)
    q.effects = [
      ...b.effects,
      ...copy(
        b.effects.filter(active).filter((e) => still === undefined || (e.from <= still && e.to > still)),
      ).map((e) => {
        if (e.radius) {
          e.radius = structuredClone(e.radius)
          stillFrame([e.radius])
        }
        if (e.parameters) {
          e.parameters = structuredClone(e.parameters)
          stillFrame(Object.values(e.parameters))
        }
        return still === undefined ? e : { ...e, from: 0, to: o.frames }
      }),
    ]
  if (b.mouths)
    q.mouths = [
      ...b.mouths,
      ...b.mouths.filter(active).map((v) => ({ ...v, clip: next, source: v.source && sounds.get(v.source) })),
    ]
  if (b.voices)
    q.voices = [
      ...b.voices,
      ...b.voices.filter(active).map((v) => {
        const base = { ...v, id: uid(), clip: next, source: v.source && sounds.get(v.source) }
        if (still === undefined) return base
        const shut = v.closed.some((r) => r.from <= still && still < r.to)
        return {
          ...base,
          recording: undefined,
          from: 0,
          closed: [],
          values: Array(o.frames).fill(shut ? 0 : (v.values[Math.floor(still) - v.from] ?? 0)),
        }
      }),
    ]
  const angles = b.angles?.filter(active) ?? [],
    aliases = new Map(angles.map((a) => [a.id, uid()]))
  if (angles.length)
    q.angles = [...b.angles!, ...angles.map((a) => ({ ...a, id: aliases.get(a.id)!, clip: next }))]
  const turns = b.turns?.filter(active) ?? []
  if (turns.length)
    q.turns = [
      ...b.turns!,
      ...turns
        .filter(
          (t, i) =>
            still === undefined ||
            (t.at <= still && !turns.slice(i + 1).some((v) => v.group === t.group && v.at <= still)),
        )
        .map((t) => ({
          ...t,
          clip: next,
          at: still === undefined ? t.at : 0,
          angle: t.angle ? aliases.get(t.angle) : undefined,
        })),
    ]
  return q
}
