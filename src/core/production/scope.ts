import { dependencies } from '../ink/exchange'
import { panelInfo } from '../ink/panel-data'
import { mediaInfo } from '../ink/media-data'
import { clockAt } from '../ink/score'
import { type Project, type Layer, type Track, poseChannels, activeCell } from '../model'
import { transform, inverse, value, fields } from '../motion'
import { evaluate } from './evaluate'
import { grids } from './rigmesh'
import { actions, clipProject, layerBy, current } from '../clips'
import { type Query } from './edit'
import { cameraAt, productionView, shotFrame, readyFrame } from './cuts'
import { clipID, type Shot, type Bone } from './data'
import { stripsAt, stripLength } from './mixer'
import { rigOf } from './rig'
import { partTags } from './find'

type Span = { from: number; to: number }
const spans = (item: Span, span: Span) => item.from < span.to && item.to > span.from
function range(q: Query, p: Project) {
  const from = q.from ?? q.time ?? 0
  const to = q.to ?? (q.time !== undefined ? Math.min(p.frames, from + 1) : p.frames)
  if (!(from >= 0 && to <= p.frames && to > from))
    throw Error('查询范围应在 0 到 ' + p.frames + ' 之间，结尾不含该帧')
  return { from, to }
}
function relevant<T extends { t: number }>(items: T[], range: Span, loop: boolean) {
  if (items.length < 2) return items
  const start = items.findLastIndex((k) => k.t <= range.from)
  const end = items.findIndex((k) => k.t >= range.to)
  const result = items.slice(Math.max(0, start), end < 0 ? items.length : end + 1)
  if (loop && end < 0 && !result.includes(items[0])) result.unshift(items[0])
  if (loop && start < 0 && !result.includes(items.at(-1)!)) result.push(items.at(-1)!)
  return result
}
const restrict = <T>(map: Record<string, T>, keep: Set<string>) =>
  Object.fromEntries(Object.entries(map).filter(([id]) => keep.has(id)))
const distinct = <T>(items: T[]) => [...new Set(items)]
const chain = (bones: Bone[], tip: Bone) => {
  const ids = [tip.id]
  let n: Bone | undefined = tip
  while (n?.parent && ids.length < (tip.ik?.chain ?? 1)) {
    ids.push(n.parent)
    const id: string = n.parent
    n = bones.find((b) => b.id === id)
  }
  return ids
}
function addParents(bones: Bone[], include: Set<string>) {
  for (const id of include) {
    const bone = bones.find((b) => b.id === id)
    if (bone?.parent) include.add(bone.parent)
  }
}
function requiredBones(p: Project, keep: Set<string>) {
  const r = rigOf(p)
  const ids = new Set<string>()
  if (!r) return ids
  for (const link of r.bindings) if (keep.has(link.layer)) ids.add(link.bone)
  for (const m of r.meshes)
    if (keep.has(m.layer)) for (const v of m.vertices) for (const ref of Object.keys(v.weights)) ids.add(ref)
  for (const seam of r.seams) if (seam.layers.some((id) => keep.has(id))) ids.add(seam.bone)
  addParents(r.bones, ids)
  for (const b of r.bones) if (b.ik?.enabled && chain(r.bones, b).some((id) => ids.has(id))) ids.add(b.id)
  addParents(r.bones, ids)
  return ids
}
function scopedData(p: Project, shot: Shot | undefined, q: Query, input: Span, span: Span, focus?: string) {
  const b = p.production,
    clip = clipID(p),
    rig = rigOf(p),
    cam = cameraAt(p, shot)
  const requests = q.layers?.length ? q.layers : [p.layers.find((l) => l.id === focus)?.id ?? p.layers[0].id]
  const ids = distinct(requests.map((ref) => layerBy(p, ref).id)),
    keep = new Set(ids)
  const effects = (b?.effects ?? []).filter((e) => e.clip === clip && spans(e, span))
  const reasons: Record<string, string[]> = {}
  const add = (id: string | undefined, why: string) => {
    if (!id || !p.layers.some((l) => l.id === id)) return
    if (!ids.includes(id)) (reasons[id] ??= []).push(why)
    keep.add(id)
  }
  if (cam?.enabled) add(cam.follow, '镜头跟随')
  for (const id of keep) {
    const owner = p.layers.find((l) => l.id === id)
    add(owner?.parent, '父层')
    if (owner) for (const source of dependencies(owner)) add(source, '演出接点')
    for (const fx of effects)
      if (fx.layers.includes(id)) {
        add(fx.source, '遮罩')
        add(fx.relative, '层序参照')
      }
    for (const j of rig?.seams ?? [])
      if (j.layers.includes(id)) for (const ref of j.layers) if (ref !== id) add(ref, '关节轮廓')
  }
  const bones = requiredBones(p, keep)
  const tr = (t: Track, rg = span, loop = p.loop) => ({ base: t.base, keys: relevant(t.keys, rg, loop) })
  function part(l: Layer) {
    const selected = ids.includes(l.id)
    const layers = Object.fromEntries(poseChannels.map((k) => [k, tr(l[k])]))
    // Do not duplicate full path strings for transform-only parents.
    const drawing = selected || reasons[l.id]?.some((v) => v === '遮罩' || v === '关节轮廓')
    const cells = drawing
      ? relevant(l.cells, span, p.loop && !!l.morph).map((c) =>
          q.full ? c : { t: c.t, tile: c.tile, paths: c.paths.length },
        )
      : undefined
    const pins = drawing
      ? l.pins.map(({ dx, dy, close, mask, retouch, ...pin }) => ({
          ...pin,
          dx: tr(dx),
          dy: tr(dy),
          close: tr(close),
          ...(q.full ? { mask, retouch } : { masked: !!mask }),
        }))
      : undefined
    const a = l.live
    const live = a
      ? {
          points: a.points,
          part: a.part,
          panel: a.panel && panelInfo(a.panel),
          media: a.media && mediaInfo(a.media),
          dock: a.dock,
          clip: a.clip,
          clipKeys: a.clipKeys && relevant(a.clipKeys, span, false),
          cards: a.cards && relevant(a.cards, span, false),
          cord: a.cord && {
            ...a.cord,
            tracks: Object.fromEntries(Object.entries(a.cord.tracks ?? {}).map(([k, row]) => [k, tr(row)])),
          },
          program: a.program && {
            ...a.program,
            code: q.full && selected ? a.program.code : undefined,
            parameters: Object.fromEntries(
              Object.entries(a.program.parameters).map(([k, n]) => [k, { ...n, track: tr(n.track) }]),
            ),
          },
          text: a.text && { ...a.text, glyphs: a.text.glyphs.length },
        }
      : undefined
    return {
      id: l.id,
      name: l.name,
      live,
      role: selected ? 'selected' : 'reference',
      why: reasons[l.id] ? distinct(reasons[l.id]) : undefined,
      parent: l.parent,
      tags: partTags(p, l),
      locked: l.locked,
      visible: l.visible,
      pivot: [l.pivotX, l.pivotY],
      tracks: layers,
      cells,
      pins,
      blend: l.blend,
      image: drawing ? l.image : undefined,
      tiles: drawing && l.image ? p.tileNames?.[l.image.asset] : undefined,
    }
  }
  const controls = rig
    ? {
        bones: rig.bones
          .filter((b) => bones.has(b.id))
          .map((b) => ({
            ...b,
            x: tr(b.x),
            y: tr(b.y),
            length: tr(b.length),
            rotation: tr(b.rotation),
            ik: b.ik && { ...b.ik, x: tr(b.ik.x), y: tr(b.ik.y) },
          })),
        bindings: rig.bindings.filter((v) => keep.has(v.layer)),
        seams: rig.seams.filter((j) => j.layers.some((id) => keep.has(id))),
        meshes: rig.meshes
          .filter((v) => keep.has(v.layer))
          .map(({ vertices, ...m }) => ({
            ...m,
            vertices: q.full ? vertices.map((v) => ({ ...v, x: tr(v.x), y: tr(v.y) })) : vertices.length,
          })),
      }
    : undefined
  const keys = b?.turns?.filter((t) => t.clip === clip && t.at < span.to) ?? []
  const angles =
    b?.angles?.filter((a) => a.clip === clip && Object.keys(a.layers).some((id) => keep.has(id))) ?? []
  const turns = keys.filter(
    (t, i) =>
      angles.some((a) => a.group === t.group) &&
      (t.at >= span.from || !keys.slice(i + 1).some((v) => v.group === t.group && v.at <= span.from)),
  )
  const strips = stripsAt(p)
    .filter((s) => !s.muted && s.at < span.to && s.at + stripLength(p, s) > span.from)
    .map((s) => ({ ...s, map: restrict(s.map, keep), bones: restrict(s.bones, bones) }))
    .filter((s) => Object.keys(s.map).length || Object.keys(s.bones).length)
  const lensTime = shot?.camera ? input : span
  return {
    action: current(p).action,
    range: span,
    frames: p.frames,
    fps: p.fps,
    size: [p.width, p.height],
    shot: shot && {
      id: shot.id,
      name: shot.name,
      external: shot.external,
      range: input,
      hidden: shot.hidden?.filter((id) => keep.has(id)),
      overrides: restrict(shot.overrides ?? {}, keep),
    },
    camera: cam && {
      ...cam,
      depth: restrict(cam.depth, keep),
      x: tr(cam.x, lensTime, false),
      y: tr(cam.y, lensTime, false),
      rotation: tr(cam.rotation, lensTime, false),
      zoom: tr(cam.zoom, lensTime, false),
    },
    layers: p.layers.filter((l) => keep.has(l.id)).map(part),
    style: b?.flat?.style || undefined,
    colors: b?.flat?.colors.length ? b.flat.colors : undefined,
    beat: b?.flat ? clockAt(p, span.from) : undefined,
    grades: b?.flat?.grades.filter(
      (g) =>
        (g.shot ? g.shot === shot?.id : g.clip === clip) &&
        spans(g, span) &&
        (!g.layers.length || g.layers.some((id) => keep.has(id))),
    ),
    rig: controls,
    effects: effects
      .filter((e) => e.target === 'frame' || e.layers.some((id) => keep.has(id)))
      .map((e) => ({ ...e, layers: e.layers.filter((id) => keep.has(id)) })),
    exposures: b?.exposures
      .filter((v) => v.clip === clip && spans(v, span) && v.layers.some((id) => keep.has(id)))
      .map((v) => ({ ...v, layers: v.layers.filter((id) => keep.has(id)) })),
    strips,
    angles: angles.map((a) => ({ ...a, layers: restrict(a.layers, keep) })),
    turns,
    links: b?.links
      ?.filter((l) => keep.has(l.id) || Object.values(l.layers).some((id) => keep.has(id)))
      .map(({ id, asset, version, locked, name }) => ({ id, asset, version, locked, name })),
    notes: p.notes
      ?.filter(
        (n) =>
          n.clip === clip && keep.has(n.layer) && (n.to ?? n.time) >= span.from && (n.from ?? n.time) < span.to,
      )
      .map(({ before, after, ...n }) => n),
  }
}
export async function readContext(source: Project, q: Query, focus?: string) {
  const view = q.shot ? productionView(source, { shot: q.shot }) : clipProject(source, q.action)
  const input = range(q, view)
  await readyFrame(view, input.from)
  const { p, shot, t } = shotFrame(view, input.from)
  const last = shotFrame(view, Math.max(input.from, input.to - 1)).t
  const span = shot ? { from: Math.min(t, last), to: Math.min(p.frames, Math.max(t, last) + 1) } : input
  const result = scopedData(p, shot, q, input, span, focus)
  if (q.time === undefined) return result
  const drawn = evaluate(view, input.from)
  const projected = result.layers
    .filter((l) => l.role === 'selected')
    .map((l) => {
      const i = drawn.p.layers.findIndex((v) => v.id === l.id),
        layer = drawn.p.layers[i]
      const matrix = transform(layer, drawn.p, drawn.t)
      const invertible = Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) >= 1e-16
      return {
        id: l.id,
        order: i,
        visible: layer.visible,
        opacity: value(layer.opacity, drawn.t, drawn.p),
        tile: activeCell(layer, drawn.t).tile,
        matrix,
        inverse: invertible ? inverse(matrix) : undefined,
        nonlinear: grids.has(layer) || fields(layer, drawn.p, drawn.t).length > 0,
      }
    })
  return { ...result, sample: { time: input.from, sourceTime: t, projected } }
}

export function influence(p: Project, ref: string, action?: string) {
  const b = p.production,
    all = actions(p),
    root = clipProject(p, action)
  const layer = root.layers.some((l) => l.id === ref || l.name === ref) ? layerBy(root, ref) : undefined
  const art = b?.flat?.drawings.find((v) => v.id === ref || v.name === ref)?.id
  const module = b?.flat?.modules?.find((v) => v.id === ref || v.name === ref)?.id
  const link = b?.links?.find(
    (l) => l.id === ref || l.asset === ref || Object.values(l.layers).includes(layer?.id ?? ref),
  )
  const asset = link?.asset ?? b?.shots.find((s) => s.id === ref && s.external)?.external?.asset ?? ref
  const sheet = layer?.image?.asset ?? (Object.hasOwn(p.assets, ref) ? ref : undefined)
  const isAsset = !!b?.links?.some((v) => v.asset === ref)
  const targets = new Set(
    b?.links
      ?.filter((l) => (isAsset ? l.asset === ref : l.id === ref))
      .flatMap((l) => [l.id, ...Object.values(l.layers)]),
  )
  const rows = []
  for (const c of all) {
    const clip = c.action.id,
      r = b?.rigs?.[clip]
    const base = clip === clipID(root)
    const selected = c.layers.filter(
      (l) =>
        targets.has(l.id) ||
        (art &&
          (l.live?.cards?.some((k) => k.art === art) ||
            Object.values(l.live?.program?.uses ?? {}).includes(art) ||
            l.pins.some((q) => q.half === art || q.closed === art))) ||
        (module && l.live?.program?.modules?.includes(module)) ||
        (!action && ref === clip) ||
        (base && l.id === layer?.id) ||
        (!!sheet &&
          (l.image?.asset === sheet ||
            Object.values(l.live?.program?.images ?? {}).some((ref) => ref.asset === sheet))),
    )
    const keep = new Set(selected.map((l) => l.id)),
      bones = new Set<string>()
    if (base) for (const bone of r?.bones ?? []) if (bone.id === ref || bone.name === ref) bones.add(bone.id)
    for (const id of bones) for (const bone of r?.bones ?? []) if (bone.parent === id) bones.add(bone.id)
    for (const link of r?.bindings ?? []) if (bones.has(link.bone)) keep.add(link.layer)
    for (const m of r?.meshes ?? [])
      if (m.vertices.some((v) => Object.keys(v.weights).some((k) => bones.has(k)))) keep.add(m.layer)
    const refs = new Set<string>()
    for (const s of b?.strips ?? [])
      if (s.clip === clip && s.source === clipID(root)) {
        for (const [to, from] of Object.entries(s.map))
          if (from === layer?.id || targets.has(from)) {
            keep.add(to)
            refs.add(s.id)
          }
        for (const [to, from] of Object.entries(s.bones))
          if (from === ref || r?.bones.some((v) => v.id === to && bones.has(v.id))) {
            bones.add(to)
            refs.add(s.id)
          }
      }
    for (const ang of b?.angles ?? [])
      if (ang.clip === clip && ang.source === clipID(root))
        for (const [to, from] of Object.entries(ang.layers))
          if (from === layer?.id || targets.has(from)) {
            keep.add(to)
            refs.add(ang.id)
          }
    for (const id of keep) {
      for (const l of c.layers) if (l.parent === id || dependencies(l).includes(id)) keep.add(l.id)
      for (const g of b?.flat?.grades ?? [])
        if (
          g.clip === clip &&
          (!g.layers.length || g.layers.includes(id) || g.rim?.protect?.some((a) => a.layer === id))
        )
          refs.add(g.id)
      for (const e of b?.effects ?? [])
        if (e.clip === clip) {
          if (e.layers.includes(id) || e.relative === id || e.source === id) refs.add(e.id)
          if (e.source === id) for (const l of e.layers) keep.add(l)
        }
    }
    if (!keep.size && !bones.size && !refs.size) continue
    const shots =
      b?.shots
        .filter((s) => !s.external && s.clip === clip)
        .map((s) => ({
          id: s.id,
          name: s.name,
          overrides: Object.keys(s.overrides ?? {}).filter((id) => keep.has(id)),
        })) ?? []
    const camera = b?.cameras[clip]
    const boneIds = requiredBones(clipProject(p, clip), keep)
    rows.push({
      id: clip,
      name: c.action.name,
      direct: selected.map((l) => l.id),
      layers: c.layers.filter((l) => keep.has(l.id)).map((l) => ({ id: l.id, name: l.name, locked: l.locked })),
      bones: r?.bones.filter((v) => boneIds.has(v.id) || bones.has(v.id)).map((v) => v.name),
      uses: [...refs],
      shots,
      camera: !!camera?.follow && keep.has(camera.follow),
      expressions: p.expressions
        ?.filter((e) => (e.head && keep.has(e.head)) || Object.keys(e.tiles).some((id) => keep.has(id)))
        .map((e) => e.name),
    })
  }
  return { id: ref, asset, sheet, actions: rows }
}
