import { z } from 'zod'
import { colorSpec, celSpec, idSpec, pathData, shapeSpec, trackSpec, sorted } from './primitives'
import { liveSpec } from './ink/schema'
export * from './primitives'
const imageSpec = z.object({
  asset: idSpec,
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  rows: z.int().positive(),
  cols: z.int().positive(),
  inset: z.number().nonnegative().optional(),
})
export type ImageRef = z.infer<typeof imageSpec>
export const pinKinds = z.enum(['warp', 'blink', 'anchor'])
export type PinKind = z.infer<typeof pinKinds>
const pinSpec = z.object({
  id: idSpec,
  name: z.string(),
  kind: pinKinds,
  x: z.number(),
  y: z.number(),
  rx: z.number().positive(),
  ry: z.number().positive(),
  angle: z.number(),
  dx: trackSpec,
  dy: trackSpec,
  close: trackSpec,
  skin: colorSpec,
  lash: colorSpec,
  flatInk: z.boolean().optional(),
  closed: idSpec.optional(),
  half: idSpec.optional(),
  mask: pathData.optional(),
  retouch: z.array(shapeSpec).optional(),
  flip: z.boolean().optional(),
  enabled: z.boolean(),
})
export type Pin = z.infer<typeof pinSpec>
export const blendModes = [
  'source-over',
  'multiply',
  'screen',
  'overlay',
  'lighter',
  'soft-light',
  'darken',
  'lighten',
  'difference',
] as const
export const blendNames = ['正常', '正片叠底', '滤色', '叠加', '相加', '柔光', '变暗', '变亮', '差值']
export const uniqueIDs = (arr: { id: string }[]) => new Set(arr.map((p) => p.id)).size === arr.length
export const layerSpec = z.object({
  live: liveSpec.optional(),
  id: idSpec,
  name: z.string(),
  visible: z.boolean(),
  locked: z.boolean(),
  parent: idSpec.optional(),
  pivotX: z.number(),
  pivotY: z.number(),
  image: imageSpec.optional(),
  blend: z.enum(blendModes),
  cells: z.array(celSpec).min(1).refine(sorted, '画格时间重复或未排序'),
  pins: z.array(pinSpec).refine(uniqueIDs),
  pixel: z.boolean(),
  morph: z.enum(['hold', 'linear', 'smooth']).optional(),
  x: trackSpec,
  y: trackSpec,
  scaleX: trackSpec,
  scaleY: trackSpec,
  rotation: trackSpec,
  opacity: trackSpec,
})
export type Layer = z.infer<typeof layerSpec>
const png = z.string().regex(/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/)
export const rectSpec = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
})
export type Rect = z.infer<typeof rectSpec>
export const at = z.number().nonnegative()
export const noteSpec = z
  .object({
    id: idSpec,
    clip: idSpec,
    layer: idSpec,
    layerName: z.string(),
    time: at,
    // Inclusive endpoints. time is always the reference image, even for
    // notes drawn part way through an interval.
    from: at.optional(),
    to: at.optional(),
    rect: rectSpec,
    text: z.string().min(1),
    status: z.enum(['open', 'review', 'done']),
    before: png,
    after: png.optional(),
    reply: z.string().optional(),
    created: z.string(),
    resolved: z.string().optional(),
    submitted: z.string().optional(),
  })
  .refine(
    (n) =>
      (n.from === undefined && n.to === undefined) ||
      (n.from !== undefined && n.to !== undefined && n.from <= n.time && n.time <= n.to),
    '批注的起止帧应包含截图帧',
  )
export type Note = z.infer<typeof noteSpec>
const colors = z.array(z.string().regex(/^#[\da-f]{6}$/i)).min(1)
export const paletteSpec = z
  .object({
    colors,
    locked: z.boolean(),
    variants: z.array(z.object({ name: z.string().min(1), colors })),
    active: z.int().nonnegative(),
  })
  .refine(
    (p) => p.active <= p.variants.length && p.variants.every((v) => v.colors.length === p.colors.length),
    '色表大小不一致',
  )
export type PixelMode = z.infer<typeof paletteSpec>
export const expressionSpec = z.object({
  name: z.string().min(1),
  tiles: z.record(idSpec, z.int().nonnegative()),
  byHead: z.record(z.string(), z.record(idSpec, z.int().nonnegative())).optional(),
  head: idSpec.optional(),
})
export type Expression = z.infer<typeof expressionSpec>
const markerSpec = z.object({ id: idSpec, time: at, kind: z.enum(['beat', 'lyric']), text: z.string() })
export type Marker = z.infer<typeof markerSpec>
export const actionMeta = z.object({ id: idSpec, name: z.string().min(1), order: z.int().nonnegative() })
export const audioSpec = z.object({
  id: idSpec,
  name: z.string(),
  offset: at,
  duration: z.number().positive(),
  muted: z.boolean(),
})
export type Sound = z.infer<typeof audioSpec>
export const transport = {
  frames: z.int().positive(),
  fps: z.number().positive(),
  loop: z.boolean(),
  layers: z.array(layerSpec).min(1).refine(uniqueIDs),
  markers: z.array(markerSpec).optional(),
  audio: audioSpec.optional(),
  range: z
    .tuple([at, z.number().positive()])
    .refine(([a, b]) => b > a)
    .optional(),
}
export const clipSpec = z.object({ ...transport, action: actionMeta })
export type Clip = z.infer<typeof clipSpec>
