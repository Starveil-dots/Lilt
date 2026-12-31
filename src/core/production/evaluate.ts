import { type Project, type Layer, activeCell, type Track, track, poseChannels } from '../model'
import { value, transform, projected, type Matrix } from '../motion'
import { hex, rgba } from '../pixel'
import { localPaths } from '../morph'
import { lettering, captionAt } from '../ink/letters'
import { clipID, type Shot } from './data'
import { attachArt, programErrors, type PartFrame } from '../ink/stage'
import { finishFrame } from '../ink/grade'
import { wrapBack, forgetPhysics } from '../ink/cord'
import { cameraAt, lens, shotFrame, viewOf } from './cuts'
import { samplingTime } from './timing'
import { applyViews } from './angles'
import { solve, bindPose, rigOf } from './rig'
import { skin, gridAt } from './rigmesh'
import { beforeLens, afterLens } from './look'
import { resolveMixer } from './mixer'
import { attachPanel } from './panel-state'
import { attachMedia } from './media-state'
import { attachEffects, frameFilters } from './frame-fx'

// The compositor works with a transient frame; no baking into authored tracks.
// Raw, unmodified projects deliberately use the old fast path.
type Frame = { p: Project; t: number }
const evaluated = new WeakSet<Project>()
const cache = new WeakMap<Project, { at: number; frame: Frame }>()
export function invalidate(p: Project) {
  cache.delete(p)
  forgetPhysics(viewOf(p)?.root ?? p)
}
export function sampleLayer(l: Layer, p: Project, t: number): Layer {
  const fixed = (tr: Track) => (tr.keys.length ? track(value(tr, t, p)) : tr)
  const cel = activeCell(l, t)
  const copy = {
    ...l,
    cells: [{ ...cel, t: 0, paths: localPaths(l, p, t, cel) }],
    pins: l.pins.map((q) => ({ ...q, dx: fixed(q.dx), dy: fixed(q.dy), close: fixed(q.close) })),
  }
  for (const k of poseChannels) copy[k] = fixed(l[k])
  return copy
}
export function evaluate(source: Project, at: number): Frame {
  if (!source.production || evaluated.has(source)) return { p: source, t: at }
  const cached = cache.get(source)
  if (cached?.at === at) return cached.frame
  const { p, t, local, shot, filmTime } = shotFrame(source, at)
  const result = compose(source, p, t, local, shot, undefined, undefined, filmTime)
  const caption = captionAt(source, result.p, at, result.t)
  if (caption) {
    const post = frameFilters.get(result.p)
    result.p = { ...result.p, layers: [...result.p.layers, caption] }
    if (post) frameFilters.set(result.p, post)
    evaluated.add(result.p)
  }
  if ((Object.isFrozen(source) || viewOf(source)) && !programErrors(result.p).length)
    cache.set(source, { at, frame: result })
  return result
}
export function requireFrame(source: Project, t: number) {
  const frame = evaluate(source, t)
  const errors = programErrors(frame.p)
  if (errors.length) throw Error(errors.join('；'))
  return frame
}
function compose(
  source: Project,
  p: Project,
  t: number,
  local: number,
  shot?: Shot,
  drivers?: Map<number, Map<string, PartFrame>>,
  only?: string[],
  filmTime = t,
): Frame {
  const b = p.production,
    id = clipID(p)
  const cam = cameraAt(p, shot)
  const stepped = b?.exposures.some((e) => e.clip === id)
  const angled = b?.turns?.some((k) => k.clip === id)
  const rig = rigOf(p)
  const effects = b?.effects?.filter((e) => e.clip === id && timeIn(e.from, e.to, t)) ?? []
  const grades = b?.flat?.grades.filter((g) => !g.shot && g.clip === id && timeIn(g.from, g.to, t)) ?? []
  if (shot)
    grades.push(
      ...(viewOf(source)?.root.production?.flat?.grades.filter(
        (g) => g.shot === shot.id && timeIn(g.from, g.to, t),
      ) ?? []),
    )
  const custom = p.layers.some((l) => !!l.live)
  const advanced =
    grades.length > 0 ||
    custom ||
    angled ||
    !!shot?.overrides ||
    !!rig ||
    effects.length > 0 ||
    b?.strips?.some((s) => s.clip === id && !s.muted)
  if (!stepped && !cam?.enabled && !advanced && !shot?.hidden?.length) return { p, t }
  const groups = new Map<number, Layer[]>()
  const times = new Map<string, number>()
  const frame: Project = {
    ...p,
    layers: p.layers.map((l) => {
      const time = stepped ? samplingTime(p, l, t) : t
      const item = advanced || time !== t ? sampleLayer(l, p, time) : { ...l }
      if (shot?.hidden?.includes(item.id)) item.visible = false
      if (custom) times.set(l.id, time)
      if (!groups.has(time)) groups.set(time, [])
      groups.get(time)!.push(item)
      return item
    }),
  }
  const samples = [...groups].map(([at, layers]) => {
    const driven = resolveMixer(p, layers, at, rig)
    const turn = angled ? applyViews(p, layers, at) : undefined
    return { at, layers, driven, turn, pose: driven && solve(driven, p, at) }
  })
  if (shot?.overrides)
    for (const l of frame.layers) {
      const o = shot.overrides[l.id]
      if (o) {
        if (o.x !== undefined) l.x = track(l.x.base + o.x)
        if (o.y !== undefined) l.y = track(l.y.base + o.y)
        if (o.rotation !== undefined) l.rotation = track(l.rotation.base + o.rotation)
        if (o.opacity !== undefined) l.opacity = track(o.opacity)
        if (o.scale !== undefined) {
          l.scaleX = track((l.scaleX.base * o.scale) / 100)
          l.scaleY = track((l.scaleY.base * o.scale) / 100)
        }
        if (o.tile !== undefined && l.image) l.cells = [{ ...l.cells[0], tile: o.tile }]
      }
    }
  const original = new Map(frame.layers.map((l) => [l.id, transform(l, frame, t)]))
  const matrices = new Map<string, Matrix>()
  for (const { at, layers, driven, turn, pose } of samples)
    for (const l of layers) {
      const m = driven && pose ? bindPose(l, p, original, driven, pose) : original.get(l.id)!
      const mesh = driven?.meshes.find((a) => a.layer === l.id)
      if (mesh && pose) skin(l, gridAt(mesh, pose, p, at))
      matrices.set(l.id, turn ? turn(l.id, m) : m)
    }
  if (custom) {
    const earlier = (at: number, layers: string[]) => {
      const prior = new Map<number, Map<string, PartFrame>>()
      compose(source, p, at, at, shot, prior, layers)
      return prior.get(at)!
    }
    const attached = attachArt(p, frame, t, matrices, times, !!drivers, only, earlier, shot, {
      root: viewOf(source)?.root ?? source,
      clip: id,
      shot: shot?.id,
      from: shot?.from ?? 0,
    })
    if (drivers) {
      drivers.set(t, attached)
      return { p: frame, t }
    }
    for (const l of frame.layers.filter((l) => wrapBack.has(l))) {
      const arm = frame.layers.find((row) => row.id === l.live!.cord!.wrap!.layer)!
      const back = { ...l, id: '@wrap:' + l.id, live: undefined, cells: [{ t: 0, paths: wrapBack.get(l)! }] }
      matrices.set(back.id, matrices.get(l.id)!)
      if (frame.layers.indexOf(l) < frame.layers.indexOf(arm)) {
        frame.layers.splice(frame.layers.indexOf(l), 1)
        frame.layers.splice(frame.layers.indexOf(arm) + 1, 0, l)
      }
      frame.layers.splice(frame.layers.indexOf(arm), 0, back)
    }
    for (const l of frame.layers) {
      if (l.live?.text) lettering(frame, l, times.get(l.id) ?? t, matrices)
      if (l.live?.media) attachMedia(p, l, t)
      if (l.live?.panel) {
        attachPanel(l, l.live.panel, times.get(l.id) ?? t, p.fps, filmTime, source.fps)
      }
    }
  }
  // Deliberate impact-frame ink is a post-palette colour. Include it in
  // the temporary frame only; the user's locked source palette stays intact.
  if (frame.pixel) {
    const colors = [
      ...new Set(
        effects
          .filter((e) => e.type === 'solid' && e.color && (e.amount ?? 1) === 1)
          .map((e) => hex(rgba(e.color!))),
      ),
    ].filter((v) => !frame.pixel!.colors.includes(v))
    if (colors.length)
      frame.pixel = {
        ...frame.pixel,
        colors: frame.pixel.colors.concat(colors),
        variants: frame.pixel.variants.map((v) => ({ ...v, colors: v.colors.concat(colors) })),
      }
  }
  beforeLens(frame, p, matrices, effects)
  const world = (l: Layer) => matrices.get(l.id)!
  const project = cam?.enabled ? lens(cam, frame, t, shot?.camera ? local : t, world) : world
  for (const l of frame.layers) projected.set(l, project(l))
  // Wrapped halves must share the same camera parallax as the strand.
  for (const l of frame.layers)
    if (l.id.startsWith('@wrap:')) {
      const front = frame.layers.find((q) => q.id === l.id.slice(6))!
      projected.set(l, projected.get(front)!)
    }
  afterLens(frame, matrices, t, effects, rig)
  if (grades.length) finishFrame(frame, grades, t)
  if (effects.length || frame.layers.some((l) => l.live?.program?.images))
    attachEffects(source, p, frame, t, local, shot, effects)
  evaluated.add(frame)
  return { p: frame, t }
}
const timeIn = (from: number, to: number, t: number) => t >= from && t < to
