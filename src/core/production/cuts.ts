import { z } from 'zod'
import {
  type Project,
  type Track,
  type Layer,
  idSpec,
  track,
  keySpec,
  moment,
  clamp,
  fraction,
  at,
  uid,
  near,
} from '../model'
import { actions, clipProject, layerBy } from '../clips'
import { type Matrix, point, mul, transform, putKey, dropKey, value } from '../motion'
import { book, clipID, must, name, pos, type Camera, type Shot, overrideSpec } from './data'
import { filmScored, frameNumber } from '../ink/score'
import { shotMoment } from './shot-clock'
import { splitAt, cropTrack } from './curves'
import { loadExternal, sourceScene, editingScene } from './external'
import { needMedia } from './media-state'

export const shotCommand = z.strictObject({
  op: z.literal('shot'),
  songStart: z.number().nullable().optional(),
  inheritBeat: z.boolean().optional(),
  id: idSpec.optional(),
  name: name.optional(),
  source: z.string().optional(),
  from: at.optional(),
  to: pos.optional(),
  speed: pos.optional(),
  reverse: z.boolean().optional(),
  muted: z.boolean().optional(),
  index: z.int().nonnegative().optional(),
  hidden: z.array(z.string()).optional(),
  duplicate: z.boolean().optional(),
  remove: z.boolean().optional(),
  overrides: z.record(idSpec, overrideSpec.nullable()).optional(),
})
export const filmCommand = z.strictObject({
  op: z.literal('film'),
  fps: pos.optional(),
  music: z.string().optional(),
})
const cameraValues = {
  x: z.number().optional(),
  y: z.number().optional(),
  zoom: pos.optional(),
  rotation: z.number().optional(),
}
export const cameraCommand = z.strictObject({
  op: z.literal('camera'),
  shot: idSpec.optional(),
  frame: moment.optional(),
  ...cameraValues,
  ease: keySpec.shape.ease.optional(),
  curve: keySpec.shape.curve,
  follow: z.string().nullable().optional(),
  strength: fraction.optional(),
  depth: z.record(idSpec, z.number()).optional(),
  enabled: z.boolean().optional(),
  reset: z.boolean().optional(),
  deleteKey: z.boolean().optional(),
  shake: z
    .strictObject({
      strength: z.number().nonnegative(),
      decay: z.int().positive(),
      hz: pos.optional(),
      seed: z.int().min(-2147483648).max(2147483647).optional(),
      rotation: z.number().optional(),
      zoom: z.number().optional(),
      angle: z.number().optional(),
    })
    .optional(),
})
export type CutCommand =
  | z.infer<typeof shotCommand>
  | z.infer<typeof filmCommand>
  | z.infer<typeof cameraCommand>
export const defaultCamera = (p: Project): Camera => ({
  x: track(p.width / 2),
  y: track(p.height / 2),
  rotation: track(0),
  zoom: track(100),
  depth: {},
  strength: 1,
  enabled: true,
})
export function cameraAt(p: Project, shot?: Shot) {
  return shot?.camera ?? p.production?.cameras[shot?.clip ?? clipID(p)]
}
export function shotCamera(p: Project, shot: Shot, fps: number) {
  if (shot.camera) return shot.camera
  const camera = cameraAt(p, shot)
  if (!camera) return
  const local = (tr: Track) =>
    cropTrack(tr, shot.from, shot.to, fps / p.fps / shot.speed, shot.reverse, { frames: p.frames, loop: false })
  return {
    ...camera,
    x: local(camera.x),
    y: local(camera.y),
    rotation: local(camera.rotation),
    zoom: local(camera.zoom),
  }
}
export function cameraPose(cam: Camera, p: Project, t: number, shot?: Shot) {
  const clock = { frames: p.frames, loop: false }
  // Shot keys use local output frames. They deliberately don't loop back at cuts.
  return {
    x: value(cam.x, t, clock),
    y: value(cam.y, t, clock),
    rotation: value(cam.rotation, t, clock),
    zoom: Math.max(0.001, value(cam.zoom, t, clock)),
    follow: cam.follow,
    shot: shot?.id,
  }
}
export function lens(
  cam: Camera,
  p: Project,
  t: number,
  keyTime: number,
  world: (l: Layer) => Matrix = (l) => transform(l, p, t),
) {
  const pose = cameraPose(cam, p, keyTime)
  const cx = p.width / 2,
    cy = p.height / 2
  let x = pose.x,
    y = pose.y
  const target = cam.follow && p.layers.find((l) => l.id === cam.follow)
  if (target) {
    const q = point(world(target), target.pivotX, target.pivotY)
    x += (q.x - cx) * cam.strength
    y += (q.y - cy) * cam.strength
  }
  return (l: Layer) => {
    let link: Layer | undefined = l
    while (link?.parent && cam.depth[link.id] === undefined) link = p.layers.find((v) => v.id === link!.parent)
    const depth = cam.depth[link?.id ?? l.id] ?? 1
    const a = ((-pose.rotation * Math.PI) / 180) * depth,
      mag = Math.max(0.0001, 1 + (pose.zoom / 100 - 1) * depth)
    const c = Math.cos(a) * mag,
      s = Math.sin(a) * mag
    const px = cx + (x - cx) * depth,
      py = cy + (y - cy) * depth
    return mul([c, s, -s, c, cx - c * px + s * py, cy - s * px - c * py], world(l))
  }
}
export type Scope = { shot?: string; film?: boolean; raw?: boolean; language?: 'zh' | 'en' | 'none' }
export type Segment = { shot: Shot; start: number; end: number; frames: number; fps: number; sourceFps: number }
export function timeline(p: Project): Segment[] {
  const fps = p.production?.filmFps ?? p.fps
  const list = actions(p)
  let start = 0
  return (p.production?.shots ?? []).map((shot) => {
    const scene =
      shot.external ??
      must(
        list.find((a) => a.action.id === shot.clip),
        '镜头动作已丢失：' + shot.name,
      )
    if (shot.to <= shot.from || shot.to > scene.frames + 1e-7) throw Error('镜头区间超出动作：' + shot.name)
    const frames = Math.max(1, Math.round(((shot.to - shot.from) * fps) / scene.fps / shot.speed))
    const segment = { start, end: start + frames, frames, fps, sourceFps: scene.fps, shot }
    start += frames
    return segment
  })
}
type View = { root: Project; segments: Segment[]; scope: Scope }
const views = new WeakMap<Project, View>()
// A shot from another action or file can play at a different output rate.
// Keep the parent clock on this view, never on the saved asset.
const outputRates = new WeakMap<Shot, number>()
export const cameraRate = (p: Project, shot?: Shot) =>
  (shot && outputRates.get(shot)) ?? p.production?.filmFps ?? p.fps
export function productionView(source: Project, scope: Scope = {}): Project {
  if (scope.raw && (scope.shot || scope.film)) throw Error('原画视图不能同时指定镜头')
  if (scope.raw) return { ...source, production: undefined }
  if (!scope.shot && !scope.film) {
    if (scope.language && source.production?.flat)
      return {
        ...source,
        production: { ...source.production, flat: { ...source.production.flat, language: scope.language } },
      }
    return source
  }
  if (scope.shot && scope.film) throw Error('请选择单个镜头或整片')
  let segments = timeline(source)
  if (scope.shot) {
    const s = must(
      segments.find((s) => s.shot.id === scope.shot || s.shot.name === scope.shot),
      '找不到镜头：' + scope.shot,
    )
    segments = [{ ...s, start: 0, end: s.frames }]
  }
  if (!segments.length) throw Error('请先添加镜头')
  for (const row of segments)
    if (row.shot.camera) {
      row.shot = { ...row.shot }
      outputRates.set(row.shot, row.fps)
    }
  const start = segments[0],
    master = source.production?.music
  const music = master && !['none', 'shots'].includes(master) ? clipProject(source, master).audio : undefined
  const audio =
    music ??
    (master !== 'none' &&
    segments.some(
      (s) =>
        !s.shot.muted &&
        (s.shot.external
          ? s.shot.external.audible
          : clipProject(source, s.shot.clip).audio && !clipProject(source, s.shot.clip).audio?.muted),
    )
      ? { id: 'mix', name: '镜头原声', duration: segments.at(-1)!.end / start.fps, offset: 0, muted: false }
      : undefined)
  const output = {
    ...source,
    frames: segments.at(-1)!.end,
    fps: start.fps,
    name: source.name + ' · ' + (scope.shot ? start.shot.name : '全片'),
    loop: false,
    range: undefined,
    markers: undefined,
    audio,
  }
  views.set(output, {
    root: source,
    segments,
    scope: { film: scope.film, shot: scope.shot, language: scope.language },
  })
  return output
}
export const viewOf = (p: Project) => views.get(p)
export function atSegment(p: Project, time: number) {
  const v = viewOf(p)
  return v?.segments.find((s) => time < s.end) ?? v?.segments.at(-1)
}
export async function readyFrame(p: Project, time: number, geometryOnly = false) {
  const row = atSegment(p, time)
  const external = row?.shot.external
  if (external) await loadExternal(external, viewOf(p)!.root)
  if (geometryOnly) return
  const scene = row ? sourceScene(viewOf(p)!.root, row.shot) : p
  if (scene.layers.some((l) => l.live?.media)) await needMedia(scene, row ? shotFrame(p, time).t : time)
}
export function shotFrame(p: Project, time: number) {
  const v = views.get(p)
  if (!v) return { p, t: time, shot: undefined, local: time, filmTime: time }
  const row = v.segments.find((s) => time < s.end) ?? v.segments.at(-1)!
  const { shot } = row,
    local = clamp(time - row.start, 0, row.frames - 1e-6)
  const delta = (local * row.sourceFps * shot.speed) / row.fps
  const t = clamp(
    shot.reverse ? shot.to - 1 - delta : shot.from + delta,
    shot.from,
    Math.max(shot.from, shot.to - 1e-6),
  )
  const globalStart = v.scope.shot ? timeline(v.root).find((q) => q.shot.id === shot.id)!.start : row.start
  const scene = filmScored(v.root, sourceScene(v.root, shot), shot, globalStart / row.fps)
  return { p: scene, t, local, shot, filmTime: globalStart + local }
}
export function editCut(p: Project, cmd: CutCommand) {
  const b = book(p)
  b.filmFps ??= p.fps
  if (cmd.op === 'film') {
    if (cmd.fps !== undefined) b.filmFps = cmd.fps
    if (cmd.music !== undefined) {
      if (['shots', 'none'].includes(cmd.music)) b.music = cmd.music
      else {
        const c = clipProject(p, cmd.music)
        if (!c.audio) throw Error('指定动作没有可以用作全片音乐的音轨')
        b.music = clipID(c)
      }
    }
    return
  }
  if (cmd.op === 'shot') {
    const i = b.shots.findIndex((s) => s.id === cmd.id),
      prev = b.shots[i]
    if (cmd.remove) {
      if (i < 0) throw Error('镜头不存在')
      b.shots.splice(i, 1)
      if (b.flat) b.flat.grades = b.flat.grades.filter((g) => g.shot !== prev.id)
      const key = prev.external?.embedded
      if (key && b.packed && !b.shots.some((s) => s.external?.embedded === key)) delete b.packed[key]
      return
    }
    if (cmd.duplicate && !prev) throw Error('请选择要复制的镜头')
    const external = !cmd.source && prev?.external
    const scene = external
      ? cmd.hidden || cmd.overrides
        ? editingScene(p, prev)
        : p
      : clipProject(p, cmd.source ?? prev?.clip)
    const same = !!external || (!prev?.external && prev?.clip === clipID(scene))
    const shot: Shot = {
      id: cmd.duplicate ? uid() : (cmd.id ?? uid()),
      songStart: cmd.songStart === null ? undefined : (cmd.songStart ?? prev?.songStart),
      inheritBeat: cmd.inheritBeat ?? prev?.inheritBeat,
      name: cmd.name ?? (cmd.duplicate ? prev.name + ' · 副本' : prev?.name) ?? '镜头 ' + (b.shots.length + 1),
      clip: external ? prev.clip : clipID(scene),
      from: cmd.from ?? (same ? prev.from : 0),
      to: cmd.to ?? (same ? prev.to : scene.frames),
      external: external || undefined,
      overrides: same && prev.overrides ? { ...prev.overrides } : undefined,
      speed: cmd.speed ?? prev?.speed ?? 1,
      reverse: cmd.reverse ?? prev?.reverse ?? false,
      muted: cmd.muted ?? prev?.muted ?? false,
      hidden: cmd.hidden?.map((ref) => layerBy(scene, ref).id) ?? (same ? prev.hidden : undefined),
      camera: same ? prev.camera : undefined,
    }
    for (const [ref, patch] of Object.entries(cmd.overrides ?? {})) {
      const l = layerBy(scene, ref)
      shot.overrides ??= {}
      if (patch === null) delete shot.overrides[l.id]
      else {
        if (patch.tile !== undefined && (!l.image || patch.tile >= l.image.rows * l.image.cols))
          throw Error('镜头覆盖的图块不存在')
        shot.overrides[l.id] = { ...shot.overrides[l.id], ...patch }
      }
    }
    if (b.flat && prev && cmd.duplicate)
      b.flat.grades.push(
        ...b.flat.grades
          .filter((g) => g.shot === prev.id)
          .map((g) => ({ ...g, id: uid(), shot: shot.id, clip: shot.clip })),
      )
    if (i >= 0 && b.flat && !same && !cmd.duplicate)
      for (const g of b.flat.grades)
        if (g.shot === shot.id) {
          if (g.layers.length || g.rim?.protect?.some((a) => a.layer))
            throw Error('先解除该镜头上指定图层的外观效果，再更换动作')
          g.clip = shot.clip
        }
    if (i >= 0 && !cmd.duplicate) b.shots.splice(i, 1)
    b.shots.splice(cmd.index ?? (i < 0 ? b.shots.length : i + Number(!!cmd.duplicate)), 0, shot)
    timeline(p)
    return shot.id
  }
  const shot = cmd.shot
    ? must(
        b.shots.find((s) => s.id === cmd.shot),
        '找不到镜头',
      )
    : undefined
  const scene = shot ? editingScene(p, shot) : p
  const id = clipID(scene)
  if (cmd.reset) {
    if (shot) delete shot.camera
    else delete b.cameras[id]
    return
  }
  const src = (shot ? shotCamera(scene, shot, b.filmFps) : cameraAt(scene)) ?? defaultCamera(scene)
  const cam: Camera = { ...src, depth: { ...src.depth } }
  if (cmd.follow !== undefined) cam.follow = cmd.follow === null ? undefined : layerBy(scene, cmd.follow).id
  if (cmd.strength !== undefined) cam.strength = cmd.strength
  if (cmd.enabled !== undefined) cam.enabled = cmd.enabled
  if (cmd.depth) for (const [ref, d] of Object.entries(cmd.depth)) cam.depth[layerBy(scene, ref).id] = d
  const segment = shot ? timeline(p).find((x) => x.shot.id === shot.id) : undefined
  const cue = typeof cmd.frame === 'object' ? cmd.frame : undefined
  const frame = cue
    ? segment
      ? shotMoment(p, segment, cue, true)
      : frameNumber(p, cue)
    : (cmd.frame as number | undefined)
  const bind = (tr: Track, t: number) => {
    const key = tr.keys.find((k) => near(k.t, t))!
    if (cue) key.when = near(frame!, t) ? cue : { ...cue, offset: (cue.offset ?? 0) + t - frame! }
    else delete key.when
  }
  if (frame !== undefined) {
    if (frame < 0 || frame > (segment?.frames ?? p.frames)) throw Error('摄影机关键帧超出片段')
  }
  for (const k of ['x', 'y', 'zoom', 'rotation'] as const) {
    const n = cmd[k]
    if (n === undefined && !cmd.deleteKey) continue
    const tr: Track = { ...src[k], keys: src[k].keys.map((key) => ({ ...key })) }
    if (cmd.deleteKey) {
      if (frame === undefined) throw Error('请指定要删除的帧')
      if (tr.keys.some((key) => near(key.t, frame))) dropKey(tr, frame)
    } else if (frame !== undefined) {
      putKey(tr, frame, n!, cmd.ease ?? 'hold', cmd.curve)
      bind(tr, frame)
    } else {
      tr.base = n!
      tr.keys = []
    }
    cam[k] = tr
  }
  if (cmd.shake) {
    const { strength, decay, seed = 0, rotation = 0, zoom = 0, angle = 0 } = cmd.shake
    const freq = segment?.fps ?? p.fps
    const hz = cmd.shake.hz ?? Math.min(8, freq * 0.4)
    if (hz >= freq / 2) throw Error('震动频率必须小于当前帧率的一半：' + freq / 2 + ' Hz')
    const dir = (angle * Math.PI) / 180
    let mixed = seed | 0
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d)
    mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b)
    const phase = ((mixed >>> 0) / 4294967296) * Math.PI * 2
    const cosine = Math.cos(dir),
      sine = Math.sin(dir)
    const t = frame ?? 0
    const last = shot ? timeline(p).find((r) => r.shot.id === shot.id)!.frames : p.frames
    if (t + decay > last) throw Error('震动超出镜头，请缩短衰减时间')
    for (const axis of ['x', 'y', 'rotation', 'zoom'] as const) {
      if (!(axis === 'zoom' ? zoom : axis === 'rotation' ? rotation : strength)) continue
      const orig = cam[axis],
        clock = { frames: last, loop: false },
        finish = t + decay
      const tr: Track = { base: orig.base, keys: orig.keys.map((k) => ({ ...k })) }
      if (t > 0) splitAt(tr, Math.max(0, t - 1), clock)
      splitAt(tr, finish, clock)
      tr.keys = tr.keys.filter((k) => k.t < t || k.t >= finish)
      if (t > 0) {
        const lead = Math.max(0, t - 1)
        putKey(tr, lead, value(orig, lead, clock), 'linear')
        if (cue && !orig.keys.some((k) => near(k.t, lead))) bind(tr, lead)
      }
      for (let i = 0; i <= decay; i++) {
        const beat = (2 * Math.PI * hz * i) / freq
        const main = Math.cos(beat + phase)
        const side = 0.24 * Math.sin(beat + phase * 1.59)
        const wave =
          axis === 'x'
            ? strength * (main * cosine - side * sine)
            : axis === 'y'
              ? strength * (main * sine + side * cosine)
              : axis === 'rotation'
                ? rotation * Math.sin(beat + phase + 0.67)
                : zoom * main
        const before = value(orig, t + i, clock)
        const next = i === decay ? before : before + wave * (1 - i / decay) ** 2
        putKey(
          tr,
          t + i,
          axis === 'zoom' && i !== decay ? Math.max(0.001, next) : next,
          i === decay ? undefined : 'linear',
        )
        if (cue) bind(tr, t + i)
      }
      cam[axis] = tr
    }
  }
  if (shot) shot.camera = cam
  else b.cameras[id] = cam
}
