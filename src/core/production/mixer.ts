import {
  type Project,
  type Layer,
  activeCell,
  poseChannels,
  track,
  clamp,
  mod,
  type Pin,
  type PoseChannel,
} from '../model'
import { type Rig, type Bone, type Strip, clipID } from './data'
import { value } from '../motion'
import { nominal, stripLength, phase } from './strip-time'
export { stripLength } from './strip-time'
import { localPaths } from '../morph'
import { clipProject } from '../clips'
import { solve, rigOf } from './rig'

export const slotName = (s: string) =>
  s
    .toLocaleLowerCase()
    .split(' · ')
    .at(-1)!
    .replace(/[\s_.\-]/gu, '')
export function twin(n: string) {
  return n.replace(
    /左|右|left|right|\.l\b|\.r\b/gi,
    (s) => ({ 左: '右', 右: '左', left: 'right', right: 'left', '.l': '.r', '.r': '.l' })[s.toLowerCase()] ?? s,
  )
}
export function match<T extends { id: string; name: string }>(
  a: T[],
  src: { id: string; name: string },
  mirror = false,
) {
  const label = slotName(mirror ? twin(src.name) : src.name)
  if (mirror && label !== slotName(src.name)) {
    const swapped = a.find((x) => slotName(x.name) === label)
    if (swapped) return swapped
  }
  return a.find((x) => x.id === src.id) ?? a.find((x) => slotName(x.name) === label)
}
export const sizeOf = (b: Bone) => Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1])
export function sampleStrip(p: Project, s: Strip, t: number) {
  const source = clipProject(p, s.source)
  const elapsed = t - s.at,
    len = nominal(p, s)
  if (elapsed < 0 || elapsed >= stripLength(p, s) - 1e-8 || s.muted || s.influence === 0) return
  const d = phase(s, elapsed, len)
  const step = mod((d * source.fps * s.speed) / p.fps, s.to - s.from)
  const pos = Math.abs(step - (s.to - s.from)) < 1e-8 ? 0 : step
  const raw = s.reverse ? Math.max(s.from, s.to - 1 - pos) : s.from + pos
  const at = Math.abs(raw - Math.round(raw)) < 1e-10 ? Math.round(raw) : raw
  const w = clamp(Math.min(s.fadeIn ? d / s.fadeIn : 1, s.fadeOut ? (len - d) / s.fadeOut : 1), 0, 1)
  return { source, t: at, weight: s.influence * (w * w * (3 - 2 * w)) }
}
function blend(base: number, next: number, neutral: number, s: Strip, w: number) {
  const delta = (next - neutral) * s.amplitude
  return s.blend === 'add' ? base + delta * w : base + (neutral + delta - base) * w
}
const neutral = (ch: PoseChannel) => (['scaleX', 'scaleY', 'opacity'].includes(ch) ? 100 : 0)
function blendPin(a: Pin, b: Pin, s: Strip, src: Project, t: number, w: number) {
  for (const k of ['dx', 'dy', 'close'] as const) a[k] = track(blend(a[k].base, value(b[k], t, src), 0, s, w))
}
function blendLayer(p: Project, l: Layer, donor: Layer, s: Strip, src: Project, t: number, w: number) {
  if (s.content !== 'cells') {
    for (const ch of s.channels ?? poseChannels) {
      l[ch] = track(blend(l[ch].base, value(donor[ch], t, src), neutral(ch), s, w))
    }
    if (!s.channels)
      for (const pin of l.pins) {
        const other = match(donor.pins, pin)
        if (other) blendPin(pin, other, s, src, t, w)
      }
  }
  if (s.content !== 'motion' && w >= 0.5) {
    const cell = activeCell(donor, t)
    if (donor.image && l.image) {
      const n = cell.tile ?? 0,
        label = p.tileNames?.[donor.image.asset]?.[n]
      const mapped = label ? p.tileNames?.[l.image.asset]?.indexOf(label) : undefined
      const tile = mapped !== undefined && mapped >= 0 ? mapped : n
      if (tile < l.image.rows * l.image.cols) l.cells = [{ ...l.cells[0], tile }]
    } else if (!donor.image && !l.image) {
      l.cells = [{ ...l.cells[0], paths: localPaths(donor, src, t, cell) }]
    }
  }
}
export function stripsAt(p: Project) {
  return p.production?.strips?.filter((s) => s.clip === clipID(p)) ?? []
}
export function resolveMixer(p: Project, layers: Layer[], t: number, rig?: Rig) {
  const strips = stripsAt(p)
  if (!strips.length) return rig
  let mixed = rig
  for (const s of strips) {
    const hit = sampleStrip(p, s, t)
    if (!hit || hit.weight <= 0) continue
    const { source: src, t: at, weight } = hit
    for (const [dest, source] of Object.entries(s.map)) {
      const l = layers.find((l) => l.id === dest),
        donor = src.layers.find((l) => l.id === source)
      if (l && donor) blendLayer(p, l, donor, s, src, at, weight)
    }
    const orig = rigOf(src)
    if (mixed && orig && s.content !== 'cells' && Object.keys(s.bones).length) {
      if (mixed === rig) mixed = { ...rig, bones: rig.bones.map((b) => ({ ...b })) }
      const sourcePose = solve(orig, src, at)
      for (const [dest, id] of Object.entries(s.bones)) {
        const bone = mixed.bones.find((b) => b.id === dest),
          donor = orig.bones.find((b) => b.id === id)
        if (!bone || !donor) continue
        const factor = sizeOf(bone) / sizeOf(donor)
        const target = sourcePose.get(donor.id)!
        for (const ch of ['x', 'y', 'rotation', 'length'] as const) {
          if (s.channels && !s.channels.includes(ch === 'length' ? 'scaleX' : ch)) continue
          const n =
            ch === 'rotation' ? target.angle : value(donor[ch], at, src) * (ch === 'length' ? 1 : factor)
          bone[ch] = track(blend(value(bone[ch], t, p), n, ch === 'length' ? 100 : 0, s, weight))
        }
        if (weight >= 0.5 && (!s.channels || s.channels.includes('rotation'))) bone.ik = undefined
      }
    }
  }
  return mixed
}
