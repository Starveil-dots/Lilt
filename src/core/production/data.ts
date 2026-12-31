import { z } from 'zod'
import {
  idSpec,
  trackSpec,
  at,
  fraction,
  uniqueIDs,
  uid,
  colorSpec,
  rectSpec,
  shapeSpec,
  keySpec,
  sorted,
} from '../base'
import { flatSpec, rangeCues } from '../ink/schema'
import { screenTypes, parameters } from './effect-data'
import type { Project } from '../model'

export const ids = z.array(idSpec)
export const name = z.string().trim().min(1).max(160)
export const pair = z.tuple([z.number(), z.number()])
export const pos = z.number().positive()
export const span = { from: at, to: pos }
export const cameraSpec = z.object({
  x: trackSpec,
  y: trackSpec,
  zoom: trackSpec,
  rotation: trackSpec,
  follow: idSpec.optional(),
  strength: fraction,
  depth: z.record(idSpec, z.number()),
  enabled: z.boolean(),
})
export type Camera = z.infer<typeof cameraSpec>
export const externalSpec = z.object({
  asset: name,
  embedded: idSpec.optional(),
  version: z.int().positive(),
  locked: z.boolean(),
  frames: z.int().positive(),
  fps: pos,
  width: pos,
  height: pos,
  audible: z.boolean(),
  usesFilmFrames: z.boolean().optional(),
})
export type External = z.infer<typeof externalSpec>
export const overrideSpec = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  rotation: z.number().optional(),
  scale: pos.optional(),
  opacity: at.max(100).optional(),
  tile: z.int().nonnegative().optional(),
})
export type Override = z.infer<typeof overrideSpec>
export const shotSpec = z.object({
  songStart: z.number().optional(),
  inheritBeat: z.boolean().optional(),
  id: idSpec,
  name,
  clip: idSpec,
  ...span,
  speed: pos,
  reverse: z.boolean(),
  camera: cameraSpec.optional(),
  muted: z.boolean(),
  hidden: ids.optional(),
  external: externalSpec.optional(),
  overrides: z.record(idSpec, overrideSpec).optional(),
})
export type Shot = z.infer<typeof shotSpec>
export const laneSpec = z.enum(['dialogue', 'sfx', 'music'])
export const soundClipSpec = z.object({
  id: idSpec,
  clip: z.string(),
  lane: laneSpec,
  name,
  sound: idSpec,
  start: at,
  offset: at,
  duration: pos,
  total: pos,
  gain: at,
  gainKeys: z
    .array(keySpec.extend({ v: at.max(16) }))
    .refine(sorted, '音量键需按时间递增')
    .optional(),
  fadeIn: at,
  fadeOut: at,
  muted: z.boolean(),
})
export type SoundClip = z.infer<typeof soundClipSpec>
export const silentRanges = z
  .array(z.strictObject({ from: z.int().nonnegative(), to: z.int().positive() }))
  .refine((v) => v.every((r) => r.from < r.to), '闭口窗需满足起帧小于结束帧')
export const voiceSpec = z.object({
  id: idSpec,
  clip: idSpec,
  speaker: name,
  from: z.int().nonnegative(),
  values: z.array(fraction).min(1),
  closed: silentRanges,
  source: idSpec.optional(),
  recording: z.object({ sound: idSpec, start: at, offset: at, duration: pos, fps: pos.optional() }).optional(),
})
export type Voice = z.infer<typeof voiceSpec>
export type Lane = z.infer<typeof laneSpec>
const form = z.union([at, name])
export const formsSpec = z.tuple([form, form, form, form])
export const mouthSpec = z.object({
  clip: idSpec,
  layer: idSpec,
  forms: formsSpec,
  vectors: z.array(z.array(shapeSpec)).length(4).optional(),
  closed: silentRanges.optional(),
  recording: voiceSpec.shape.recording,
  source: idSpec.optional(),
})
export type MouthSet = z.infer<typeof mouthSpec>
export const assetKind = z.enum(['character', 'costume', 'prop', 'set', 'action', 'shot'])
export const instanceSpec = z.object({
  id: idSpec,
  asset: name,
  version: z.int().positive(),
  locked: z.boolean(),
  name,
  kind: assetKind,
  target: idSpec,
  source: idSpec,
  clips: z.record(idSpec, idSpec),
  takes: z.record(idSpec, idSpec).optional(),
  layers: z.record(idSpec, idSpec),
  keys: z.record(idSpec, idSpec),
  includeActions: z.boolean(),
  bones: z.record(idSpec, idSpec).optional(),
  refs: z.record(idSpec, idSpec).optional(),
  ink: z
    .object({
      drawings: z.record(idSpec, idSpec),
      modules: z.record(idSpec, idSpec),
      grades: z.record(idSpec, idSpec),
    })
    .optional(),
})
export type Instance = z.infer<typeof instanceSpec>
export type AssetKind = z.infer<typeof assetKind>
const angleSpec = z.object({
  id: idSpec,
  clip: idSpec,
  name,
  group: name,
  source: idSpec,
  layers: z.record(idSpec, idSpec),
})
export type Angle = z.infer<typeof angleSpec>
const turnSpec = z.object({
  clip: idSpec,
  group: name,
  at,
  angle: idSpec.optional(),
  mirror: z.boolean(),
  axis: z.number(),
})
export const ikSpec = z.object({
  x: trackSpec,
  y: trackSpec,
  chain: z.int().positive(),
  bend: z.union([z.literal(-1), z.literal(1)]),
  weight: fraction,
  enabled: z.boolean(),
})
export const boneSpec = z.object({
  id: idSpec,
  name,
  parent: idSpec.optional(),
  head: pair,
  tail: pair,
  min: z.number(),
  max: z.number(),
  rotation: trackSpec,
  x: trackSpec,
  y: trackSpec,
  length: trackSpec,
  ik: ikSpec.optional(),
  follow: z
    .object({
      offset: trackSpec,
      from: at,
      to: pos,
      enabled: z.boolean(),
      gravity: z.number(),
      wind: z.number(),
      drag: fraction,
      stiffness: fraction,
      step: pos,
      inertia: at,
      preRoll: at,
      maxSpeed: pos,
      root: idSpec,
    })
    .optional(),
})
export type Bone = z.infer<typeof boneSpec>
export const weightSpec = z.record(idSpec, fraction)
export const vertexSpec = z.object({ x: trackSpec, y: trackSpec, weights: weightSpec })
export type Vertex = z.infer<typeof vertexSpec>
export const meshSpec = z
  .object({
    layer: idSpec,
    bounds: rectSpec,
    cols: z.int().positive(),
    rows: z.int().positive(),
    vertices: z.array(vertexSpec),
  })
  .refine((m) => m.vertices.length === (m.cols + 1) * (m.rows + 1), '网格顶点数量不符')
export type Mesh = z.infer<typeof meshSpec>
export const bindingSpec = z.object({
  layer: idSpec,
  bone: idSpec,
  root: idSpec.optional(),
  mode: z.enum(['rigid', 'socket']),
  weight: fraction,
  offset: pair,
  rotate: z.boolean(),
})
export const seamSpec = z.object({
  id: idSpec,
  bone: idSpec,
  layers: ids.min(2),
  radius: pos,
  fill: colorSpec,
  stroke: colorSpec,
  width: pos,
})
export type Seam = z.infer<typeof seamSpec>
export const rigSpec = z.object({
  bones: z.array(boneSpec).refine(uniqueIDs),
  bindings: z.array(bindingSpec),
  meshes: z.array(meshSpec),
  seams: z.array(seamSpec),
})
export type Rig = z.infer<typeof rigSpec>
export const effectSpec = z.object({
  ...rangeCues,
  id: idSpec,
  clip: idSpec,
  layers: ids,
  target: z.enum(['frame', 'layers']).optional(),
  parameters: parameters.optional(),
  from: at,
  to: pos,
  type: z.enum(['mask', 'solid', 'order', 'line', 'blur', ...screenTypes]),
  radius: trackSpec.optional(),
  source: idSpec.optional(),
  inverted: z.boolean().optional(),
  follow: z.boolean().optional(),
  maskOnly: z.boolean().optional(),
  sourcePart: z.string().min(1).optional(),
  color: colorSpec.optional(),
  amount: fraction.optional(),
  line: z.enum(['screen', 'camera', 'normal']).optional(),
  relative: idSpec.optional(),
  front: z.boolean().optional(),
})
export type Effect = z.infer<typeof effectSpec>
const poseValues = z.object({
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  scaleX: z.number(),
  scaleY: z.number(),
  opacity: z.number(),
})
const poseLayerSpec = z.object({
  id: idSpec,
  name: z.string(),
  values: poseValues,
  tile: at.optional(),
  tileName: z.string().optional(),
  pins: z.array(z.object({ id: idSpec, name: z.string(), dx: z.number(), dy: z.number(), close: z.number() })),
})
const poseBoneSpec = z.object({
  id: idSpec,
  name: z.string(),
  rotation: z.number(),
  x: z.number(),
  y: z.number(),
  length: z.number(),
  size: pos,
  goal: pair.optional(),
})
export const poseSpec = z.object({
  id: idSpec,
  name,
  clip: idSpec,
  frame: at,
  layers: z.array(poseLayerSpec),
  bones: z.array(poseBoneSpec),
})
export type Pose = z.infer<typeof poseSpec>
export const stripSpec = z.object({
  id: idSpec,
  clip: idSpec,
  source: idSpec,
  name,
  lane: name,
  at,
  clock: trackSpec.optional(),
  from: at,
  to: pos,
  speed: pos,
  repeat: pos,
  reverse: z.boolean(),
  amplitude: at,
  influence: fraction,
  fadeIn: at,
  fadeOut: at,
  blend: z.enum(['replace', 'add']),
  content: z.enum(['both', 'motion', 'cells']),
  muted: z.boolean(),
  map: z.record(idSpec, idSpec),
  bones: z.record(idSpec, idSpec),
  channels: z.array(z.enum(['x', 'y', 'rotation', 'scaleX', 'scaleY', 'opacity'])).optional(),
})
export type Strip = z.infer<typeof stripSpec>
const exposureSpec = z.object({
  clip: idSpec,
  layers: ids,
  ...span,
  step: z.int().min(1).max(12),
})
export const productionSpec = z.object({
  flat: flatSpec.optional(),
  id: idSpec,
  exposures: z.array(exposureSpec),
  cameras: z.record(idSpec, cameraSpec),
  shots: z.array(shotSpec).refine(uniqueIDs),
  packed: z.record(idSpec, z.string().min(1)).optional(),
  filmFps: pos.optional(),
  music: z.string().optional(),
  audio: z.array(soundClipSpec).refine(uniqueIDs).optional(),
  mouths: z.array(mouthSpec).optional(),
  voices: z.array(voiceSpec).refine(uniqueIDs).optional(),
  links: z.array(instanceSpec).refine(uniqueIDs).optional(),
  angles: z.array(angleSpec).refine(uniqueIDs).optional(),
  turns: z.array(turnSpec).optional(),
  tags: z.record(idSpec, z.array(name)).optional(),
  rigs: z.record(idSpec, rigSpec).optional(),
  effects: z.array(effectSpec).refine(uniqueIDs).optional(),
  poses: z.array(poseSpec).refine(uniqueIDs).optional(),
  strips: z.array(stripSpec).refine(uniqueIDs).optional(),
})
export type Production = z.infer<typeof productionSpec>
export const clipID = (p: Project) => p.action?.id ?? 'main'
export function book(p: Project): Production {
  if (p.version !== 4) p.version = 3
  return (p.production ??= { id: uid(), exposures: [], cameras: {}, shots: [] })
}
export function must<T>(v: T | null | undefined, error: string): T {
  if (v == null) throw Error(error)
  return v
}
export function upsert<T extends { id: string }>(items: T[], value: T) {
  const i = items.findIndex((v) => v.id === value.id)
  if (i < 0) items.push(value)
  else items[i] = value
}
