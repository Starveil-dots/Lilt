import { z } from 'zod'
import { type Layer, type Project, type Point, activeCell, clamp } from '../model'
import { canvas } from '../images'
import { value, point, transform } from '../motion'
import { actions, layerBy } from '../clips'
import { deviceBox } from '../art'
import { localPaths } from '../morph'
import { partFrames } from '../ink/stage'
import { strokeInfo, type InkFilter } from '../ink/trace'
import { renderView as render, snapshot } from '../render'
import { layerFilters, shutterSamples } from './frame-fx'
import { requireFrame } from './evaluate'
import { looks } from './look'
import { atSegment, readyFrame, shotFrame } from './cuts'
import { clipID } from './data'
import type { Receipt } from './revert'
import { waitFrame } from '../png'

export const inkPick = z.object({
  layer: z.string().min(1),
  part: z.string().min(1).optional(),
  stroke: z.int().nonnegative().optional(),
  glyph: z.int().nonnegative().optional(),
  mode: z.enum(['only', 'hide', 'fade']).default('only'),
})
export type Hit = {
  layer: string
  name: string
  opacity: number
  action: string
  shot?: string
  sourceFrame: number
  part?: string
  stroke?: number
  glyph?: number
  order?: number
  within?: number
  owner?: string
  kind: 'program' | 'path' | 'image' | 'composite' | 'sprite'
  sprite?: { name: string; tile: number }
  lastEdit?: { agent: string; revision: number; id: string }
}
export function scopedImage(
  p: Project,
  t: number,
  max: number,
  layer?: string,
  region?: number[],
  raw?: unknown,
) {
  const ink = raw === undefined ? undefined : inkPick.parse(raw)
  if (ink) ink.layer = layerBy(p, ink.layer).id
  return snapshot(p, t, max, ink?.mode === 'only' ? ink.layer : layer, region, ink)
}
export function screenAnchor(p: Project, l: Layer, t: number, key: string) {
  const a = partFrames.get(l)?.points.get(key)
  if (!a) return
  return { stage: a.world, screen: point(transform(l, p, t), a.local.x, a.local.y) }
}
function attribution(records: Receipt[], action: string, id: string) {
  const item = records.findLast((r) => {
    if (r.reverted) return false
    if (r.layers.some((c) => c.clip === action && c.layer === id)) return true
    const layer = (s: Project) =>
      actions(s)
        .find((c) => c.action.id === action)
        ?.layers.find((l) => l.id === id)
    return r.action === action && layer(r.before) !== layer(r.after)
  })
  if (item) return { id: item.id, agent: item.agent, revision: item.revision }
}
const pickSpec = z.object({
  x: z.number(),
  y: z.number(),
  limit: z.int().positive().max(512).default(96),
  layer: z.string().optional(),
})
// One physical pixel at the scene's resolution, through the same lens,
// clipping and matte chain as the output. Never change a layer to solo it.
export async function hitStack(
  view: Project,
  frame: number,
  target: unknown,
  records: Receipt[] = [],
  cancelled = () => false,
) {
  const { x, y, limit, layer } = pickSpec.parse(target)
  if (!Number.isFinite(frame) || frame < 0 || frame >= view.frames) throw Error('取样帧超出范围')
  if (x < 0 || x >= view.width || y < 0 || y >= view.height) throw Error('请在画布内取点')
  await readyFrame(view, frame)
  const source = shotFrame(view, frame),
    { p, t } = requireFrame(view, frame)
  const action = clipID(source.p),
    shot = atSegment(view, frame)?.shot.id
  const focus = layer ? layerBy(p, layer).id : undefined
  const hits: Hit[] = []
  const px = Math.floor(x),
    py = Math.floor(y)
  const measure = (l: Layer, stroke?: number) => {
    const radius = Math.max(1, Math.min(256, Math.ceil((looks.get(l)?.blur ?? 0) * 4 + 1)))
    const edge = radius * 2 + 1
    if (tile.width !== edge) tile.width = tile.height = edge
    const ink: InkFilter | undefined = stroke === undefined ? undefined : { layer: l.id, stroke, mode: 'only' }
    render(g, p, t, { layerOnly: l.id, ink, background: null, view: [1, 0, 0, 1, radius - px, radius - py] })
    return g.getImageData(radius, radius, 1, 1).data[3] / 255
  }
  const tile = canvas(3, 3)
  const g = tile.getContext('2d', { willReadFrequently: true })!
  let last = performance.now()
  for (const l of [...p.layers].reverse()) {
    if (focus ? focus !== l.id : !l.visible) continue
    if (value(l.opacity, t, p) <= 0) continue
    const opacity = measure(l)
    if (!opacity) continue
    const lastEdit = source.shot?.external
      ? undefined
      : attribution(records, action, l.live?.part?.owner ?? l.id)
    const base = { layer: l.id, name: l.name, shot, action, sourceFrame: source.t, opacity, lastEdit }
    const paths = localPaths(l, p, t, activeCell(l, t)),
      m = transform(l, p, t)
    const initial = hits.length
    for (let i = paths.length - 1; i >= 0; i--) {
      if (performance.now() - last > 40) {
        await waitFrame()
        if (cancelled()) throw Error('取样已取消')
        last = performance.now()
      }
      if (
        !l.pins.length &&
        !looks.get(l)?.lineScale &&
        !looks.get(l)?.blur &&
        !layerFilters.has(l) &&
        !shutterSamples.has(l)
      ) {
        const b = deviceBox(paths[i], m)
        if (b && (b.x > px + 1 || b.right < px || b.y > py + 1 || b.bottom < py)) continue
      }
      const alpha = measure(l, i)
      if (!alpha) continue
      const { part, order, within, owner, glyph } = strokeInfo(l, i)
      hits.push({
        ...base,
        stroke: i,
        order,
        within,
        glyph,
        part,
        owner,
        opacity: alpha,
        kind: paths[i].sprite ? 'sprite' : l.live?.program ? 'program' : 'path',
        sprite: paths[i].sprite && { name: paths[i].sprite!.name, tile: paths[i].sprite!.tile },
      })
      if (hits.length >= limit) break
    }
    if (hits.length === initial) hits.push({ ...base, kind: l.image || l.live?.media ? 'image' : 'composite' })
    if (hits.length >= limit) break
  }
  return { x: px, y: py, frame, shot, hits, truncated: hits.length >= limit }
}

export type Trail = { layer: string; name: string; samples: (Point | undefined)[] }
export async function trajectories(
  view: Project,
  from: number,
  to: number,
  layer: string | undefined,
  names: string[],
  cancelled: () => boolean,
  progress?: (frame: number) => void,
) {
  const rows = new Map<string, Trail>()
  const wanted = new Set(names)
  const match = (k: string) =>
    wanted.size ? wanted.has(k) : /肩|髋|胯|骨盆|脚|足|踝|hip|shoulder|ankle|foot/i.test(k)
  for (let at = from; at < to; at++) {
    if (cancelled()) return []
    await readyFrame(view, at)
    const { p, t } = requireFrame(view, at)
    for (const l of p.layers) {
      if (!l.visible || (layer && l.id !== layer && l.name !== layer)) continue
      for (const key of partFrames.get(l)?.points.keys() ?? []) {
        if (!match(key)) continue
        const id = JSON.stringify([l.id, key])
        if (!rows.has(id)) rows.set(id, { layer: l.id, name: key, samples: Array(to - from).fill(undefined) })
        rows.get(id)!.samples[at - from] = screenAnchor(p, l, t, key)?.screen
      }
    }
    if ((at - from) % 3 === 0) {
      progress?.(at)
      await waitFrame()
    }
  }
  return [...rows.values()]
}
export function cropAround(view: Project, at: Point, size: number) {
  const w = Math.min(size, view.width),
    h = Math.min(size, view.height)
  return [clamp(at.x - w / 2, 0, view.width - w), clamp(at.y - h / 2, 0, view.height - h), w, h]
}
