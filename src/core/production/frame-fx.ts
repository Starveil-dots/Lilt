import { type Layer, type Project, type Shape, type Track, near, activeCell, clamp } from '../model'
import { fxDefaults, isScreen, type FXKey } from './effect-data'
import { value, transform, type Matrix, inverse, mul } from '../motion'
import { cameraAt, lens, shotFrame } from './cuts'
import { clipID, type Effect, type Shot } from './data'

export type Filter =
  | { type: 'split'; distance: number; angle: number }
  | { type: 'tear'; amplitude: number; bandHeight: number; density: number; seed: number; frame: number }
  | { type: 'glow'; radius: number; threshold: number; strength: number }
  | { type: 'zoom'; centerX: number; centerY: number; strength: number; samples: number }
type Motion = { type: 'motion'; shutter: number; samples: number }
export const frameFilters = new WeakMap<Project, Filter[]>()
export const layerFilters = new WeakMap<Layer, Filter[]>()
type Tap = { matrix: Matrix; dt: number }
export const shutterSamples = new WeakMap<Layer, Tap[]>()
export function sampledFx(e: Effect, p: Project, t: number): Filter | Motion | undefined {
  const type = e.type
  if (!isScreen(type)) return
  const d = fxDefaults(p, type)
  const get = (k: FXKey) => {
    const tr = e.parameters?.[k]
    return tr ? value(tr, t, { frames: p.frames, loop: false }) : d[k]
  }
  if (type === 'split') {
    const distance = get('distance')
    if (distance !== 0) return { type, distance, angle: get('angle') }
  } else if (type === 'tear') {
    const amplitude = get('amplitude'),
      density = clamp(get('density'), 0, 1)
    if (amplitude > 0 && density > 0)
      return {
        type,
        amplitude,
        bandHeight: get('bandHeight'),
        density,
        seed: Math.round(get('seed')),
        frame: Math.floor(t + 1e-8),
      }
  } else if (type === 'glow') {
    const strength = get('strength')
    if (strength > 0) return { type, radius: get('radius'), strength, threshold: get('threshold') }
  } else if (type === 'zoom') {
    const strength = get('strength'),
      samples = clamp(Math.round(get('samples')), 1, 64)
    if (strength > 0 && samples > 1)
      return { type, strength, samples, centerX: get('centerX'), centerY: get('centerY') }
  } else return { type, shutter: get('shutter'), samples: clamp(Math.round(get('samples')), 1, 64) }
}
function stepCut(tr: Track, a: number, b: number) {
  const from = Math.min(a, b),
    to = Math.max(a, b)
  return tr.keys.some(
    (k, i, list) =>
      i > 0 &&
      list[i - 1].ease === 'hold' &&
      k.t > from + 1e-8 &&
      k.t <= to + 1e-8 &&
      !near(k.v, list[i - 1].v),
  )
}
const axes = ['x', 'y', 'rotation', 'scaleX', 'scaleY'] as const
// Only sample authored transform curves. The current cel, program output,
// sequence VM and physics state are reused for every shutter sample.
function motionTaps(
  scene: Project,
  l: Layer,
  t: number,
  local: number,
  shot: Shot | undefined,
  rate: number,
  final: Matrix,
  blur: Motion | undefined,
  stamps: boolean,
): Tap[] | undefined {
  if (local < 1 - 1e-8) return
  const count = blur?.samples ?? 8,
    span = (blur?.shutter ?? 180) / 360
  if (span <= 0 || count < 2) return
  const delta = shot ? (scene.fps / rate) * shot.speed * (shot.reverse ? -1 : 1) : 1
  if (!blur && !stamps) return
  const cam = cameraAt(scene, shot)
  const before = t - delta * span
  const jumps = (node: Layer) => {
    let parent: Layer | undefined = node
    while (parent) {
      for (const key of axes) if (stepCut(parent[key], before, t)) return true
      const id: string | undefined = parent.parent
      parent = id ? scene.layers.find((a) => a.id === id) : undefined
    }
    return false
  }
  if (blur) {
    if (jumps(l)) return
    if (cam?.enabled) {
      for (const tr of [cam.x, cam.y, cam.rotation, cam.zoom])
        if (stepCut(tr, shot?.camera ? local - span : before, shot?.camera ? local : t)) return
      const follow = cam.follow && scene.layers.find((a) => a.id === cam.follow)
      if (follow && jumps(follow)) return
    }
  }
  function projected(at: number, elapsed: number) {
    return cam?.enabled ? lens(cam, scene, at, shot?.camera ? elapsed : at)(l) : transform(l, scene, at)
  }
  const now = blur ? projected(t, local) : final
  if (Math.abs(now[0] * now[3] - now[1] * now[2]) < 1e-12) return
  const residual = mul(inverse(now), final)
  let moving = stamps
  const taps: Tap[] = [{ matrix: final, dt: 0 }]
  for (let i = 1; i < count; i++) {
    const phase = (i * span) / (count - 1),
      dt = -phase * delta
    let m = final
    if (blur) {
      const earlier = projected(t + dt, local - phase)
      if (earlier.some((v, i) => !near(v, now[i]))) {
        moving = true
        m = mul(earlier, residual)
      }
    }
    taps.push({ matrix: m, dt })
  }
  return moving ? taps : undefined
}
export function attachEffects(
  source: Project,
  scene: Project,
  frame: Project,
  t: number,
  local: number,
  shot: Shot | undefined,
  list: Effect[],
) {
  const whole: Filter[] = []
  const motion = new Map<string, Motion>()
  for (const e of list) {
    const op = sampledFx(e, scene, t)
    if (!op) continue
    if (op.type === 'motion') {
      for (const id of e.layers) motion.set(id, op)
    } else if (e.target === 'frame') whole.push(op)
    else
      for (const id of e.layers) {
        const l = frame.layers.find((l) => l.id === id)
        if (!l) continue
        if (!layerFilters.has(l)) layerFilters.set(l, [])
        layerFilters.get(l)!.push(op)
      }
  }
  if (whole.length) frameFilters.set(frame, whole)
  for (const l of frame.layers) {
    const setting = motion.get(l.id)
    const stamps =
      !!(l.live?.program?.images || l.live?.part) &&
      activeCell(l, t).paths.some((s) => (s as Shape).sprite?.motion)
    if (!setting && !stamps) continue
    const raw = scene.layers.find((a) => a.id === l.id)
    if (!raw) continue
    const frames = motionTaps(scene, raw, t, local, shot, source.fps, transform(l, frame, t), setting, stamps)
    if (frames) shutterSamples.set(l, frames)
  }
}
// Encode only the evaluated numeric fields inside this segment. A key off
// the cut can still change interpolation, so comparing key times is unsafe.
export function fxIdentity(view: Project, base: Project, frames: number, when: (i: number) => number) {
  const b = base.production
  if (!b?.effects?.some((e) => e.clip === clipID(base) && isScreen(e.type))) return
  const entries: unknown[] = []
  for (let i = 0; i < frames; i++) {
    const { p, t } = shotFrame(view, when(i))
    for (const e of p.production?.effects ?? []) {
      if (e.clip !== clipID(p) || t < e.from || t >= e.to || !isScreen(e.type)) continue
      const op = sampledFx(e, p, t)
      if (op) entries.push([i, e.target ?? 'layers', e.layers, op])
    }
  }
  return entries.length ? entries : undefined
}
export function supportsScreenEffects(p: Project) {
  return frameFilters.has(p) || p.layers.some((l) => layerFilters.has(l) || shutterSamples.has(l))
}
export function fullPlane(p: Project) {
  return (
    frameFilters.get(p)?.some((f) => f.type === 'zoom') ||
    p.layers.some((l) => l.visible && layerFilters.get(l)?.some((f) => f.type === 'zoom'))
  )
}
export function extent(passes: Filter[] | undefined, w: number, h: number) {
  let pad = 0
  for (const op of passes ?? []) {
    switch (op.type) {
      case 'glow':
        pad += Math.ceil(op.radius * Math.max(w, h)) + 2
        break
      case 'split':
        pad += Math.ceil(Math.abs(op.distance) * Math.max(w, h)) + 2
        break
      case 'tear':
        pad += Math.ceil(op.amplitude * w) + 2
        break
      case 'zoom':
        break // full plane; never crop a radial sample footprint
    }
  }
  return pad
}
export function verifyPlane(w: number, h: number, sample: number) {
  if (Math.max(w, h) * sample > 32767 || w * h * sample * sample > 67108864)
    throw Error('径向模糊需要完整取样画面，当前尺寸超过单帧预算；请调整输出尺寸或超采样，不会分块拼接径向效果')
}
