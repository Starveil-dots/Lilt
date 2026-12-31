import { z } from 'zod'
import { retimeNote } from './note-time'
import {
  transport,
  clipSpec,
  idSpec,
  noteSpec,
  uniqueIDs,
  paletteSpec,
  actionMeta,
  expressionSpec,
  colorSpec,
  uid,
  track,
  near,
  poseChannels,
  pinChannels,
  EPS,
  type Pin,
  type PinKind,
  type Layer,
  type Cel,
  type Cue,
  type Track,
  type Channel,
  type PoseChannel,
  type PinChannel,
} from './base'
import { checkRelations, scaleMotion } from './production/relations'
import { productionSpec } from './production/data'
import { expandWindows } from './ink/panel-archive'
import { sheetAssets } from './ink/sprite'
export * from './base'
export const projectSpec = z
  .object({
    version: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5).transform(() => 4 as const),
    ]),
    production: productionSpec.optional(),
    windowArt: z.array(z.string()).optional(),
    name: z.string().min(1),
    width: z.int().positive(),
    height: z.int().positive(),
    background: colorSpec.optional(),
    ...transport,
    assets: z.record(
      idSpec,
      z.string().regex(/^data:image\/(png|webp|jpeg|avif|bmp|gif);base64,[a-zA-Z0-9+/]+=*$/),
    ),
    action: actionMeta.optional(),
    clips: z.array(clipSpec).optional(),
    notes: z.array(noteSpec).refine(uniqueIDs).optional(),
    pixel: paletteSpec.optional(),
    origin: z.tuple([z.number(), z.number()]).optional(),
    tileNames: z.record(idSpec, z.array(z.string())).optional(),
    expressions: z.array(expressionSpec).optional(),
    sounds: z.record(idSpec, z.string().regex(/^data:audio\/wav;base64,[a-zA-Z0-9+/]+=*$/)).optional(),
  })
  .superRefine((p, c) => {
    const all = [p, ...(p.clips ?? [])]
    const issue = (message: string) => c.addIssue({ code: 'custom', message })
    if (p.windowArt)
      try {
        expandWindows(p)
      } catch (e) {
        issue((e as Error).message)
      }
    if (new Set(all.map((a) => a.action?.id ?? 'main')).size !== all.length) issue('动作编号重复')
    for (const n of p.notes ?? []) {
      if (n.to === undefined) continue
      const action = all.find((a) => (a.action?.id ?? 'main') === n.clip)
      if (!action || n.to >= action.frames) issue('批注区间超出所属动作：' + n.id)
    }
    for (const a of p.production?.audio ?? []) {
      if (!p.sounds?.[a.sound]) issue('缺少声音片段：' + a.name)
      if (a.offset + a.duration > a.total + 0.0001) issue('声音出点超出素材：' + a.name)
    }
    for (const anim of all) {
      if (anim.audio && !p.sounds?.[anim.audio.id]) issue('音轨缺失')
      for (const l of anim.layers) {
        if (!validParent(anim, l.id, l.parent)) issue('父层不存在或出现循环关联')
        if (l.image && !Object.hasOwn(p.assets, l.image.asset)) issue('图层丢失原图：' + l.name)
        if (l.image && l.cells.some((cell) => (cell.tile ?? 0) >= l.image!.cols * l.image!.rows))
          issue('图块索引超出范围')
      }
    }
    const prod = p.production
    if (prod) {
      try {
        checkRelations(p)
      } catch (e) {
        issue((e as Error).message)
      }
      for (const clip of all) {
        const id = clip.action?.id ?? 'main',
          rig = prod.rigs?.[id]
        const has = (ref: string) => clip.layers.some((l) => l.id === ref)
        const hasBone = (ref: string) => rig?.bones.some((b) => b.id === ref)
        if (rig) {
          for (const bone of rig.bones) {
            if (
              bone.min > bone.max ||
              Math.hypot(bone.tail[0] - bone.head[0], bone.tail[1] - bone.head[1]) < 1e-6
            )
              issue('关节范围或骨长无效')
            const seen = new Set([bone.id])
            let parent = bone.parent
            while (parent) {
              const b = rig.bones.find((x) => x.id === parent)
              if (seen.has(parent) || !b) {
                issue('骨骼层级无效')
                break
              }
              seen.add(parent)
              parent = b.parent
            }
          }
          for (const m of rig.meshes)
            if (!has(m.layer) || m.vertices.some((v) => Object.keys(v.weights).some((id) => !hasBone(id))))
              issue('网格绑定无效')
          for (const a of rig.bindings)
            if (!has(a.layer) || !hasBone(a.bone) || (a.root && !has(a.root))) issue('部件绑定无效')
          for (const a of rig.seams) if (!hasBone(a.bone) || !a.layers.every(has)) issue('关节轮廓引用无效')
        }
        const edges = new Map<string, string[]>()
        for (const e of prod.effects ?? [])
          if (e.clip === id) {
            if (!e.layers.every(has) || (e.source && !has(e.source))) issue('效果引用的图层不存在')
            if (e.type === 'mask') {
              if (!e.source) issue('遮罩缺少来源')
              else for (const l of e.layers) edges.set(l, [...(edges.get(l) ?? []), e.source])
            }
          }
        const visited = new Set<string>(),
          stack = new Set<string>()
        function walk(id: string) {
          if (stack.has(id)) {
            issue('循环遮罩')
            return
          }
          if (visited.has(id)) return
          stack.add(id)
          for (const next of edges.get(id) ?? []) walk(next)
          stack.delete(id)
          visited.add(id)
        }
        edges.forEach((_, id) => walk(id))
      }
    }
  })
export type Project = z.infer<typeof projectSpec>
export function validParent(p: { layers: Layer[] }, id: string, parent?: string): boolean {
  const visited = new Set([id])
  while (parent) {
    if (visited.has(parent)) return false
    visited.add(parent)
    const l = p.layers.find((l) => l.id === parent)
    if (!l) return false
    parent = l.parent
  }
  return true
}
export function makePin(
  kind: PinKind,
  x: number,
  y: number,
  rx: number,
  ry = rx,
  patch: Partial<Pin> = {},
): Pin {
  return {
    id: uid(),
    name: { warp: '牵引', blink: '眨眼', anchor: '固定' }[kind],
    kind,
    x,
    y,
    rx,
    ry,
    angle: 0,
    dx: track(),
    dy: track(),
    close: track(),
    skin: '#f8ede2',
    lash: '#221d31',
    enabled: true,
    ...patch,
  }
}
export function layer(name: string, width: number, height: number, patch: Partial<Layer> = {}): Layer {
  return {
    id: uid(),
    name,
    visible: true,
    locked: false,
    pivotX: width / 2,
    pivotY: height / 2,
    cells: [{ t: 0, paths: [] }],
    pins: [],
    pixel: false,
    blend: 'source-over',
    x: track(),
    y: track(),
    rotation: track(),
    scaleX: track(100),
    scaleY: track(100),
    opacity: track(100),
    ...patch,
  }
}
export function blank(name = '新建作品', width = 1920, height = 1080, frames = 96, fps = 24): Project {
  return {
    version: 1,
    name,
    width,
    height,
    frames,
    fps,
    loop: false,
    assets: {},
    layers: [layer('图层 1', width, height)],
  }
}
export function allTracks(l: Layer): Track[] {
  return [
    ...poseChannels.map((k) => l[k]),
    ...l.pins.flatMap((pin) => pinChannels.map((k) => pin[k])),
    ...Object.values(l.live?.program?.parameters ?? {}).map((p) => p.track),
    ...Object.values(l.live?.cord?.tracks ?? {}).filter((v): v is Track => !!v),
    ...Object.values(l.live?.text?.chars ?? {}).flatMap((g) => [g.dx, g.dy, g.scale, g.angle]),
  ]
}
export function lookup(l: Layer, pinId: string | undefined, k: Channel): Track {
  if ((pinChannels as readonly string[]).includes(k)) {
    const pin = l.pins.find((p) => p.id === pinId)
    if (!pin) throw Error('请先选择控制点')
    return pin[k as PinChannel]
  }
  return l[k as PoseChannel]
}
export function generatedCells(l: Layer, p: Project) {
  const a = l.live
  if (a?.part) return p.layers.find((s) => s.id === a.part?.owner)?.live?.program?.enabled !== false
  return !!(a?.cards?.length || a?.text || a?.cord?.enabled || a?.program?.enabled || a?.media || a?.panel)
}
export function activeCell(l: Layer, t: number) {
  let lo = 0,
    hi = l.cells.length
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (l.cells[mid].t <= t + EPS) lo = mid
    else hi = mid
  }
  return l.cells[lo]
}
export function insertCell(l: Layer, t: number, duplicate = false) {
  const prev = activeCell(l, t)
  const i = l.cells.findIndex((c) => near(c.t, t))
  const cel: Cel = { t, tile: prev.tile, paths: duplicate ? prev.paths.map((s) => ({ ...s })) : [] }
  if (i >= 0) l.cells[i] = cel
  else {
    l.cells.push(cel)
    l.cells.sort((a, b) => a.t - b.t)
  }
  return cel
}
export function pruneAssets(p: Project) {
  const used = new Set<string>()
  for (const clip of [p, ...(p.clips ?? [])])
    for (const layer of clip.layers) for (const asset of sheetAssets(layer)) used.add(asset)
  for (const key of Object.keys(p.assets))
    if (!used.has(key)) {
      delete p.assets[key]
      if (p.tileNames) delete p.tileNames[key]
    }
  if (p.sounds)
    for (const id of Object.keys(p.sounds))
      if (
        ![p, ...(p.clips ?? [])].some((a) => a.audio?.id === id) &&
        !p.production?.audio?.some((a) => a.sound === id)
      )
        delete p.sounds[id]
}
export function scaleTime(p: Project, frames: number) {
  const ratio = frames / p.frames
  scaleMotion(p, ratio)
  for (const l of p.layers) {
    const info = l.live
    const scale = (k: { t: number; when?: Cue }) => {
      const prev = k.t
      k.t *= ratio
      if (k.when) {
        const delta = k.t - prev
        k.when = {
          ...k.when,
          offset: p.production?.flat?.beats[p.action?.id ?? 'main']
            ? (k.when.offset ?? 0) * ratio
            : (k.when.offset ?? 0) + delta,
        }
      }
    }
    for (const tr of allTracks(l)) for (const k of tr.keys) scale(k)
    l.cells.forEach(scale)
    info?.clipKeys?.forEach(scale)
    const pane = info?.panel
    if (info?.media) {
      const v = info.media
      v.start *= ratio
      if (v.to !== undefined) v.to *= ratio
      if (v.timeKeys?.length) for (const k of v.timeKeys) k.frame *= ratio
      else v.speed /= ratio
    }
    if (pane?.clock === 'action') {
      pane.from *= ratio
      if (pane.to !== undefined) pane.to *= ratio
      for (const k of [...pane.camera, ...pane.timeKeys, ...(pane.paper?.keys ?? []), ...(pane.quad ?? [])])
        k.frame *= ratio
    }
    // A program's own frame tests are not retimed. A previous permission
    // to skip work outside the original appearance window is no longer safe.
    if (ratio !== 1 && info?.program?.appearance?.skipOutside) info.program.appearance.skipOutside = false
    for (const k of info?.cards ?? []) {
      scale(k)
      if (k.lead) k.lead *= ratio
      if (k.settle) k.settle *= ratio
      if (k.route) for (const step of k.route) step[0] *= ratio
    }
    if (info?.cord) {
      const c = info.cord
      const start = { t: c.from, when: c.fromWhen }
      scale(start)
      c.from = start.t
      c.fromWhen = start.when
      if (c.to) {
        const end = { t: c.to, when: c.toWhen }
        scale(end)
        c.to = end.t
        c.toWhen = end.when
      }
      c.pulses?.forEach(scale)
      if (c.break) scale(c.break)
    }
    if (info?.text) {
      info.text.onsets.forEach(scale)
      if (info.text.end) info.text.end *= ratio
      info.text.pop *= ratio
    }
  }
  for (const mark of p.markers ?? []) mark.time *= ratio
  for (const note of p.notes ?? [])
    if (note.clip === (p.action?.id ?? 'main')) retimeNote(note, frames, (t) => t * ratio)
  if (p.range) p.range = [p.range[0] * ratio, p.range[1] * ratio]
  p.frames = frames
}
