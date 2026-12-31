import { z } from 'zod'
import { panelSpec } from './panel-data'
import { materialSpec } from './media-data'
import { spriteSheet } from './sprite'
import { shapeSpec, trackSpec, idSpec, cueSpec, colorSpec, pathData, fraction, easing } from '../primitives'

export const tag = z.string().trim().min(1).max(160)
export const vec = z.tuple([z.number(), z.number()])
export type Vec = z.infer<typeof vec>
export const anchorsSpec = z.record(tag, vec)
export const instant = { t: z.number().nonnegative(), when: cueSpec.optional() }
export const rangeCues = { fromWhen: cueSpec.optional(), toWhen: cueSpec.optional() }
export const pieces = z.record(tag, z.array(shapeSpec))
export const routeSpec = z
  .array(
    z.union([
      z.tuple([z.number().nonnegative(), z.number(), z.number()]),
      z.tuple([z.number().nonnegative(), z.number(), z.number(), z.number()]),
      z.tuple([z.number().nonnegative(), z.number(), z.number(), z.number(), z.number().positive()]),
      z.tuple([
        z.number().nonnegative(),
        z.number(),
        z.number(),
        z.number(),
        z.number().positive(),
        z.number().positive(),
      ]),
    ]),
  )
  .refine((a) => a.every((v, i) => !i || v[0] > a[i - 1][0]), '路径时间需递增')
export const drawingSpec = z.object({
  id: idSpec,
  name: tag,
  points: anchorsSpec,
  paths: z.array(shapeSpec),
  parts: pieces.optional(),
  properties: z.string().optional(),
})
export type Drawing = z.infer<typeof drawingSpec>
export const contact = z.strictObject({ layer: idSpec, point: tag })
export type Contact = z.infer<typeof contact>
export const poseCel = z.object({
  ...instant,
  art: idSpec,
  align: tag.optional(),
  position: vec.optional(),
  lift: z.number().optional(),
  force: z.number().nonnegative().optional(),
  lead: z.number().nonnegative().optional(),
  settle: z.number().nonnegative().optional(),
  transition: z.boolean().optional(),
  dir: z.number().optional(),
  rotation: z.number().optional(),
  size: z.number().positive().optional(),
  flip: z.boolean().optional(),
  still: z.boolean().optional(),
  route: routeSpec.optional(),
})
export type PoseCel = z.infer<typeof poseCel>
export const dockSpec = z.object({
  source: contact,
  own: tag.optional(),
  offset: vec,
  orient: z.boolean(),
  scale: z.boolean(),
})
export const parameterSpec = z.object({
  name: tag,
  autoMin: z.boolean().optional(),
  autoMax: z.boolean().optional(),
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  track: trackSpec,
})
const glyphOutline = z.object({
  path: z.union([z.literal(''), pathData]),
  advance: z.number(),
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
})
export const glyphSpec = glyphOutline.extend({
  char: z.string(),
  varWeight: z.number().optional(),
  fallback: tag.optional(),
  vertical: glyphOutline.extend({ feature: z.enum(['vert', 'vrt2']) }).optional(),
})
export const glyphBank = z.strictObject({
  font: tag,
  text: z.string().min(1).max(100000),
  weight: z.number().positive().max(1000).optional(),
  fallback: tag.optional(),
  outlines: z.array(glyphSpec),
})
export const brushOptions = {
  api: z.union([z.literal(2), z.literal(3)]).optional(),
  static: z.boolean().optional(),
  override: z
    .array(z.string().regex(/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u))
    .max(128)
    .optional(),
}
export const appearanceSpec = z
  .strictObject({
    ranges: z.array(z.strictObject({ from: z.number().nonnegative(), to: z.number().positive() })).max(2048),
    skipOutside: z.boolean().optional(),
  })
  .refine(
    (v) => v.ranges.every((r, i) => r.to > r.from && (!i || r.from >= v.ranges[i - 1].to)),
    '出场窗按起点排序，不可重叠，区间含起帧不含结束帧',
  )
export const programSpec = z.object({
  ...brushOptions,
  images: z.record(tag, spriteSheet).optional(),
  appearance: appearanceSpec.optional(),
  glyphs: glyphBank.optional(),
  outputScale: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  modules: z.array(idSpec).optional(),
  inputs: z.record(tag, contact).optional(),
  seed: z.int().optional(),
  sequence: z.boolean().optional(),
  cards: z.record(tag, idSpec).optional(),
  code: z.string().min(1).max(300000),
  parameters: z.record(idSpec, parameterSpec),
  enabled: z.boolean(),
  uses: z.record(tag, idSpec).optional(),
})
export type Program = z.infer<typeof programSpec>
export const pulseStyle = { force: z.number().nonnegative().optional(), hz: z.number().positive().optional() }
export const splitStyle = { at: z.number().gt(0).lt(1), snap: z.number().nonnegative().optional() }
export const wrapSpec = z.strictObject({
  layer: idSpec,
  from: tag,
  to: tag,
  radius: z.number().positive(),
  turns: z.int().min(1).max(128),
})
export const trailSpec = z.strictObject({ frames: z.int().min(1).max(12), mode: z.literal('sweep') })
export const cordSpec = z.object({
  ...rangeCues,
  solver: z.union([z.literal(1), z.literal(2)]).optional(),
  preRollMotion: z.enum(['hold', 'source', 'extrapolate']).optional(),
  autoSpeed: z.boolean().optional(),
  groundLayer: idSpec.optional(),
  groundX: z.number().optional(),
  groundY: z.number().optional(),
  break: z.object({ ...instant, ...splitStyle }).optional(),
  trail: trailSpec.optional(),
  wrap: wrapSpec.optional(),
  tracks: z
    .object({
      length: trackSpec.optional(),
      floor: trackSpec.optional(),
      wind: trackSpec.optional(),
      sag: trackSpec.optional(),
      groundX: trackSpec.optional(),
      groundY: trackSpec.optional(),
    })
    .optional(),
  ground: z.array(vec).min(2).optional(),
  pulses: z.array(z.object({ ...instant, ...pulseStyle })).optional(),
  widths: z.array(z.number().nonnegative()).min(2).optional(),
  strands: z
    .array(z.object({ at: z.number().min(-1).max(1), width: z.number().positive(), color: colorSpec }))
    .optional(),
  start: contact,
  end: contact.optional(),
  length: z.number().positive(),
  sag: z.number(),
  floor: z.number().optional(),
  bounce: z.number().nonnegative(),
  wind: z.number(),
  gravity: z.number(),
  drag: fraction,
  stiffness: fraction,
  preRoll: z.number().nonnegative(),
  maxSpeed: z.number().positive(),
  smooth: fraction,
  segments: z.int().min(2).max(128),
  width: z.number().positive(),
  tip: z.number().nonnegative(),
  color: colorSpec,
  edge: colorSpec.optional(),
  outline: z.number().nonnegative(),
  angle: z.number(),
  inheritStretch: z.boolean(),
  enabled: z.boolean(),
  from: z.number().nonnegative(),
  to: z.number().positive().optional(),
})
export type Cord = z.infer<typeof cordSpec>
export const glyphEditSpec = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  size: z.number().positive().optional(),
  rotation: z.number().optional(),
  color: colorSpec.optional(),
  dx: trackSpec,
  dy: trackSpec,
  angle: trackSpec,
  scale: trackSpec,
})
export const typeSpec = z.object({
  weight: z.number().positive().max(1000).optional(),
  fallback: tag.optional(),
  span: z
    .tuple([fraction, fraction])
    .refine(([from, to]) => from < to, '排字范围起点应小于终点')
    .optional(),
  vertical: z.boolean(),
  chars: z.record(z.string(), glyphEditSpec),
  cord: idSpec.optional(),
  font: z.string(),
  text: z.string().min(1),
  glyphs: z.array(glyphSpec),
  size: z.number().positive(),
  tracking: z.number(),
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  edge: colorSpec,
  color: colorSpec,
  align: z.enum(['start', 'center', 'end']),
  onsets: z.array(z.object(instant)),
  pop: z.number().nonnegative(),
  jitter: z.number().nonnegative(),
  guide: pathData.optional(),
  tangent: z.boolean(),
  end: z.number().positive().optional(),
})
export type Lettering = z.infer<typeof typeSpec>
export type Glyph = z.infer<typeof glyphSpec>
export const cropKeySpec = z.object({ ...instant, path: pathData.nullable(), ease: easing })
export type CropKey = z.infer<typeof cropKeySpec>
export const liveSpec = z.object({
  panel: panelSpec.optional(),
  media: materialSpec.optional(),
  part: z.object({ owner: idSpec, name: tag }).optional(),
  points: anchorsSpec.optional(),
  cards: z.array(poseCel).optional(),
  dock: dockSpec.optional(),
  program: programSpec.optional(),
  cord: cordSpec.optional(),
  text: typeSpec.optional(),
  clip: pathData.optional(),
  clipKeys: z.array(cropKeySpec).optional(),
})
export type Live = z.infer<typeof liveSpec>
const syllable = z.union([z.string(), z.number()])
export const lineSpec = z.object({
  id: syllable,
  s: z.array(z.number()),
  m: z.union([z.string(), z.array(z.string())]).optional(),
})
export const beatSpec = z.object({
  base: z.enum(['local', 'film']).optional(),
  beats: z
    .array(z.number())
    .min(2)
    .refine((v) => v.every((n, i) => !i || n > v[i - 1]), '拍子时间必须递增'),
  s0: z.number(),
  division: z.number().positive(),
  offset: z.number(),
  lines: z.array(lineSpec),
})
export type BeatMap = z.infer<typeof beatSpec>
export const subCueSpec = z.object({
  from: z.number().nonnegative(),
  to: z.number().positive(),
  text: z.string().min(1),
  x: z.number().optional(),
  y: z.number().optional(),
  size: z.number().positive().optional(),
  hide: z.boolean().optional(),
  outline: z.number().nonnegative().optional(),
})
export const subTrackSpec = z.object({
  clip: z.string(),
  language: z.enum(['zh', 'en']),
  items: z.array(subCueSpec),
  font: z.string(),
  glyphs: z.array(glyphSpec),
  size: z.number().positive(),
  color: colorSpec,
  edge: colorSpec,
  outline: z.number().nonnegative(),
  bottom: z.number(),
  weight: z.number().nonnegative().optional(),
})
export type SubTrack = z.infer<typeof subTrackSpec>
export const remapSpec = z.record(colorSpec, colorSpec)
// Directions point *towards* the light. An omitted width follows the
// project scale. Local knockouts move with the named layer, not the view.
const signalSpec = z.strictObject({ mark: tag, color: colorSpec.nullable() })
export const rimSpec = z.strictObject({
  angle: z.number().optional(),
  width: z.number().positive().optional(),
  color: colorSpec.optional(),
  fill: z.strictObject({ angle: z.number(), scale: z.number().positive().max(1).optional() }).optional(),
  signal: signalSpec.optional(),
  signals: z.array(signalSpec).optional(),
  minLength: z.number().nonnegative().optional(),
  protect: z.array(z.strictObject({ layer: idSpec.optional(), path: pathData })).optional(),
})
export type Rim = z.infer<typeof rimSpec>
export const gradeSpec = z.object({
  ...rangeCues,
  id: idSpec,
  clip: idSpec,
  shot: idSpec.optional(),
  from: z.number().nonnegative(),
  to: z.number().positive(),
  layers: z.array(idSpec),
  map: remapSpec.optional(),
  outline: z.number().positive().optional(),
  color: colorSpec.optional(),
  rim: rimSpec.optional(),
  clipPath: pathData.optional(),
  clipKeys: z.array(cropKeySpec).optional(),
  blend: z.boolean().optional(),
})
export type Grade = z.infer<typeof gradeSpec>
export const moduleSpec = z.object({ id: idSpec, name: tag, code: z.string().max(18000000) })
export const issueKind = z.enum([
  'freeze',
  'corner',
  'detach',
  'margin',
  'palette',
  'flash',
  'red',
  'transparent',
  'undeclaredText',
  'speed',
  'windowFlash',
  'windowRed',
  'gap',
  'jump',
  'cut',
  'empty',
  'size',
])
export const ignoreBounds = z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])
export const exceptionSpec = z.object({
  id: idSpec,
  clip: z.string(),
  kind: issueKind,
  max: z.number().nonnegative().optional(),
  region: ignoreBounds.optional(),
  seen: z.array(z.string()).optional(),
  from: z.number().nonnegative(),
  to: z.number().positive(),
  ...rangeCues,
  layers: z.array(idSpec),
  reason: z.string().trim().min(1).max(500),
})
export type CheckException = z.infer<typeof exceptionSpec>
export const flatSpec = z.object({
  ignores: z.array(exceptionSpec).optional(),
  modules: z.array(moduleSpec).optional(),
  drawings: z.array(drawingSpec),
  beats: z.record(idSpec, beatSpec),
  film: beatSpec.optional(),
  songStarts: z.record(idSpec, z.number()).optional(),
  style: z.string(),
  colors: z.array(colorSpec),
  grades: z.array(gradeSpec),
  subtitles: z.array(subTrackSpec),
  language: z.enum(['zh', 'en', 'none']),
})
export type Flat = z.infer<typeof flatSpec>
