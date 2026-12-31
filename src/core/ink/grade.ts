import { z } from 'zod'
import {
  type Layer,
  type Project,
  type Shape,
  type Pin,
  idSpec,
  uid,
  colorSpec,
  pathData,
  moment,
} from '../model'
import { tag, remapSpec, rimSpec, type Rim, type Grade } from './schema'
import { flat, frameNumber, spanCues } from './score'
import { layerBy } from '../clips'
import { clipID, upsert, must } from '../production/data'
import { rgba, nearestIndex, outputColors } from '../pixel'
import { type Bitmap, canvas } from '../images'
import { looks } from '../production/look'
import { paintResults } from './stage'
import { timeline } from '../production/cuts'
import { shotMoment } from '../production/shot-clock'
import { easing } from '../model'
import { cropAt, setCrop } from './crop'

export const gradeCommand = z.strictObject({
  op: z.literal('grade'),
  id: idSpec.optional(),
  shot: idSpec.optional(),
  layers: z.array(tag).optional(),
  from: moment.optional(),
  to: moment.optional(),
  map: remapSpec.nullable().optional(),
  invert: z.union([z.boolean(), z.strictObject({ blend: z.boolean() })]).optional(),
  blend: z.boolean().optional(),
  outline: z.number().positive().nullable().optional(),
  color: colorSpec.optional(),
  rim: rimSpec.nullable().optional(),
  clipPath: pathData.nullable().optional(),
  frame: moment.optional(),
  ease: easing.optional(),
  remove: z.boolean().optional(),
})
export function editGrade(p: Project, c: z.infer<typeof gradeCommand>) {
  const b = flat(p),
    old = b.grades.find((g) => g.id === c.id)
  if (c.remove) {
    if (!old) throw Error('找不到外观效果')
    b.grades.splice(b.grades.indexOf(old), 1)
    return
  }
  const shot = c.shot ?? old?.shot
  const node = shot
    ? must(
        p.production?.shots.find((s) => s.id === shot),
        '找不到镜头：' + shot,
      )
    : undefined
  const clip = node?.clip ?? clipID(p)
  if (old && old.clip !== clip) throw Error('请选择效果所属的动作')
  const layers = [...new Set(c.layers?.map((s) => layerBy(p, s).id) ?? old?.layers)]
  if (layers.length && (node?.external || clip !== clipID(p)))
    throw Error('要给指定图层设置外观，请在该镜头的源动作中设置')
  if (layers.some((id) => layerBy(p, id).locked)) throw Error('外观目标中有锁定层')
  const resolve = (v: NonNullable<typeof c.from>) =>
    node && typeof v === 'object'
      ? shotMoment(p, timeline(p).find((r) => r.shot.id === node.id)!, v, false)
      : frameNumber(p, v)
  const from = resolve(c.from ?? old?.from ?? node?.from ?? 0),
    to = resolve(c.to ?? old?.to ?? node?.to ?? p.frames)
  if (from < 0 || from >= to || to > (node?.to ?? p.frames)) throw Error('区间应在镜头或动作内')
  let map = c.map === null ? undefined : (c.map ?? old?.map)
  if (c.invert) {
    if (c.map) throw Error('请选择对调前两色或填写换色表')
    const [a, z] = b.colors.length ? b.colors : p.pixel ? outputColors(p.pixel) : []
    if (!a || !z) throw Error('请先在工程色表中设定明暗两色')
    map = { [a]: z, [z]: a }
  }
  const outline = c.outline === null ? undefined : (c.outline ?? old?.outline)
  const path =
    c.frame !== undefined ? old?.clipPath : c.clipPath === null ? undefined : (c.clipPath ?? old?.clipPath)
  let clipKeys = old?.clipKeys
  if (c.frame !== undefined) {
    if (c.clipPath === undefined) throw Error('给组裁切打键需要 clipPath')
    const t = resolve(c.frame)
    if (t < 0 || t >= (node?.to ?? p.frames)) throw Error('裁切帧超出动作')
    clipKeys = setCrop(
      clipKeys,
      { t, when: typeof c.frame === 'number' ? undefined : c.frame },
      c.clipPath,
      c.ease,
    )
  } else if (c.clipPath !== undefined) clipKeys = undefined
  const palette = b.colors[1] ?? (p.pixel ? outputColors(p.pixel)[1] : undefined)
  let rim = c.rim === null ? undefined : (c.rim ?? old?.rim)
  if (c.rim && rim && !rim.color && palette) rim = { ...rim, color: palette }
  if (rim?.protect?.some((area) => area.layer) && (node?.external || clip !== clipID(p)))
    throw Error('跟随图层的避光区请在源动作中设置')
  const protect = rim?.protect?.map((a) => (a.layer ? { ...a, layer: layerBy(p, a.layer).id } : a))
  if (!rim && !outline && !Object.keys(map ?? {}).length && !path && !clipKeys?.length)
    throw Error('请设置自动亮边、轮廓宽度、换色表或裁切路径')
  const g: Grade = {
    id: c.id ?? uid(),
    clip,
    shot,
    layers,
    ...spanCues(c, old),
    from,
    to,
    map,
    outline,
    rim: rim && { ...rim, protect },
    color: c.color ?? old?.color ?? palette ?? '#ffffff',
    clipPath: path,
    clipKeys,
    blend: typeof c.invert === 'object' ? c.invert.blend : (c.blend ?? old?.blend),
  }
  upsert(b.grades, g)
  return g
}
type Swaps = Map<string, string>
export type OutlineGroup = { id: string; layers: Layer[]; color: string; width: number; cut?: string }
export type RimGroup = { id: string; layers: Layer[]; light: Rim }
type Finish = {
  maps: Swaps[]
  cuts: string[]
  staticCuts?: string[]
  groups: OutlineGroup[]
  rims: RimGroup[]
}
export const finishes = new WeakMap<Layer, Finish>()
const backgrounds = new WeakMap<Project, { before: Project['background']; after: Project['background'] }>()
export function gradedBackground(p: Project, input: string | null | undefined) {
  const bg = backgrounds.get(p)
  return input === undefined ? p.background : bg && input === bg.before ? bg.after : input
}
const maps = new WeakMap<Grade, Swaps>()
function mapping(g: Grade) {
  if (!maps.has(g)) maps.set(g, new Map(Object.entries(g.map!).map(([a, b]) => [expand(a), b])))
  return maps.get(g)!
}
function expand(c: string) {
  const col = c.toLowerCase().slice(1)
  const raw = col.length <= 4 ? [...col].map((a) => a + a).join('') : col
  return raw.endsWith('ff') && raw.length === 8 ? raw.slice(0, 6) : raw
}
function change(col: string, map: Swaps) {
  const k = expand(col)
  return (
    map.get(k) ??
    (k.length === 8 && map.has(k.slice(0, 6))
      ? '#' + expand(map.get(k.slice(0, 6))!).slice(0, 6) + k.slice(6)
      : col)
  )
}
const recolor = (s: Shape, map: Swaps): Shape => ({
  ...s,
  fill: s.fill && change(s.fill, map),
  stroke: s.stroke && change(s.stroke, map),
  strokeGradient: s.strokeGradient && {
    ...s.strokeGradient,
    stops: s.strokeGradient.stops.map(([at, c, ...a]) => [at, change(c, map), ...a]),
  },
  gradient: s.gradient && {
    ...s.gradient,
    stops: s.gradient.stops.map(([at, c, ...a]) => [at, change(c, map), ...a]),
  },
})
const invertMode = <T extends string | undefined>(mode: T) =>
  (mode === 'multiply' ? 'screen' : mode === 'screen' ? 'multiply' : mode) as T
export function finishFrame(p: Project, list: Grade[], t = 0) {
  const ensure = (l: Layer) => {
    if (!finishes.has(l)) finishes.set(l, { maps: [], cuts: [], groups: [], rims: [] })
    return finishes.get(l)!
  }
  const before = p.background
  for (const g of list) {
    const layers = g.layers.length
      ? p.layers.filter(
          (l) => g.layers.includes(l.id) || (l.id.startsWith('@wrap:') && g.layers.includes(l.id.slice(6))),
        )
      : p.layers
    if (g.map) {
      const map = mapping(g)
      if (!g.layers.length && p.background) p.background = change(p.background, map)
      for (const l of layers) {
        ensure(l).maps.push(map)
        if (g.blend) l.blend = invertMode(l.blend)
        l.cells = l.cells.map((c) => ({
          ...c,
          paths: c.paths.map((s) => {
            const copy = recolor(s, map)
            if (g.blend && s.blend) copy.blend = invertMode(s.blend)
            return copy
          }),
        }))
        const fx = looks.get(l)
        if (fx?.inks) fx.inks = fx.inks.map((k) => ({ ...k, color: change(k.color, map) }))
        if (fx?.joint)
          fx.joint = { ...fx.joint, stroke: change(fx.joint.stroke, map), fill: change(fx.joint.fill, map) }
      }
    }
    const crop = cropAt(g.clipKeys, t, g.clipPath)
    if (crop)
      for (const l of layers) {
        const f = ensure(l)
        f.cuts.push(crop)
        if (!g.clipKeys?.length) (f.staticCuts ??= []).push(crop)
      }
    const visible = layers.filter((l) => l.visible)
    if (g.rim && visible.length) {
      // Read the marker from this evaluated pose, so costume changes
      // and impact frames use the same clock as the drawing itself.
      const signals = g.rim.signals ?? (g.rim.signal ? [g.rim.signal] : [])
      const signal = signals.find((s) => visible.some((l) => paintResults.get(l)?.stats[s.mark] === true))
      if (signal?.color !== null) {
        const light = signal ? { ...g.rim, color: signal.color! } : g.rim
        ensure(visible.at(-1)!).rims.push({ id: g.id, layers: visible, light })
      }
    }
    if (g.outline && visible.length)
      ensure(visible[0]).groups.push({
        id: g.id,
        layers: visible,
        color: g.color ?? '#ffffff',
        width: g.outline,
        cut: crop,
      })
  }
  if (before !== p.background) backgrounds.set(p, { before, after: p.background })
}
const rasterCache = new WeakMap<Bitmap | ImageBitmap, { maps: Swaps[]; im: Bitmap }>()
export function gradeImage<T extends Bitmap | ImageBitmap>(l: Layer, source: T, cache: boolean): T | Bitmap {
  const maps = finishes.get(l)?.maps
  if (!maps?.length) return source
  const previous = cache ? rasterCache.get(source) : undefined
  if (previous && previous.maps.length === maps.length && maps.every((m, i) => previous.maps[i] === m))
    return previous.im
  const im = canvas(source.width, source.height)
  const ctx = im.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(source, 0, 0)
  const pixels = ctx.getImageData(0, 0, im.width, im.height),
    words = new Uint32Array(pixels.data.buffer)
  for (const m of maps) {
    const rgb = new Map([...m].map(([a, b]) => [rgba('#' + a) & 0xffffff, rgba(b) & 0xffffff]))
    for (let i = 0; i < words.length; i++) {
      const color = rgb.get(words[i] & 0xffffff)
      if (color !== undefined) words[i] = color | (words[i] & 0xff000000)
    }
  }
  ctx.putImageData(pixels, 0, 0)
  if (cache) rasterCache.set(source, { maps, im })
  return im
}

export function blinkColors(p: Project, l: Layer, pin: Pin) {
  const colors = p.production?.flat?.colors.length
    ? p.production.flat.colors
    : p.pixel
      ? outputColors(p.pixel)
      : []
  const table = colors.map(rgba),
    maps = finishes.get(l)?.maps ?? []
  const ink = (c: string) =>
    maps.reduce((v, m) => change(v, m), table.length ? colors[nearestIndex(rgba(c), table)] : c)
  const path = (s: Shape): Shape => ({
    ...s,
    fill: s.fill && ink(s.fill),
    stroke: s.stroke && ink(s.stroke),
    strokeGradient: s.strokeGradient && {
      ...s.strokeGradient,
      stops: s.strokeGradient.stops.map(([at, c, ...a]) => [at, ink(c), ...a]),
    },
    gradient: s.gradient && {
      ...s.gradient,
      stops: s.gradient.stops.map(([a, c, ...rest]) => [a, ink(c), ...rest]),
    },
  })
  return { skin: ink(pin.skin), lash: ink(pin.lash), locked: !!table.length || !!pin.flatInk, path }
}
