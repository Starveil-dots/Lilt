import { z } from 'zod'
import svgpath from 'svgpath'

export type Point = { x: number; y: number }
export const uid = () => {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID().slice(0, 12)
  // Embedded players on HTTP can still create local project IDs.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6))
  return Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('')
}
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const mod = (t: number, n: number) => ((t % n) + n) % n
export const fmt = (x: number, places = 5) => Number(x.toFixed(places)).toString()
export const EPS = 1e-8
export const near = (a: number, b: number) => Math.abs(a - b) < EPS
export const easing = z.enum(['smooth', 'linear', 'hold', 'bezier'])
export type Ease = z.infer<typeof easing>
export const fraction = z.number().min(0).max(1)
export const control = z.tuple([fraction, z.number(), fraction, z.number()])
export type Bezier = z.infer<typeof control>
export const cueSpec = z.union([
  z.strictObject({ beat: z.number(), offset: z.number().optional() }),
  z.strictObject({
    line: z.union([z.string().min(1), z.number()]),
    char: z.int().positive(),
    offset: z.number().optional(),
  }),
  z.strictObject({ slot: z.number(), offset: z.number().optional() }),
])
export type Cue = z.infer<typeof cueSpec>
export const moment = z.union([z.number().nonnegative(), cueSpec])
export type Moment = z.infer<typeof moment>
export const keySpec = z.object({
  t: z.number().nonnegative(),
  when: cueSpec.optional(),
  v: z.number(),
  ease: easing,
  curve: control.optional(),
})
export type Key = z.infer<typeof keySpec>
export const sorted = <T extends { t: number }>(arr: T[]) => arr.every((p, i) => !i || p.t - arr[i - 1].t > EPS)
export const trackSpec = z.object({
  base: z.number(),
  keys: z.array(keySpec).refine(sorted, '关键帧时间需递增且不能重复'),
})
export type Track = z.infer<typeof trackSpec>
export type KeyTuple = [number, number, Ease?, Bezier?]
export const track = (base = 0, data: KeyTuple[] = []): Track => ({
  base,
  keys: data.map(([t, v, ease = 'smooth', curve]) => ({ t, v, ease, curve })),
})
export const poseChannels = ['x', 'y', 'rotation', 'scaleX', 'scaleY', 'opacity'] as const
export type PoseChannel = (typeof poseChannels)[number]
export const pinChannels = ['dx', 'dy', 'close'] as const
export type PinChannel = (typeof pinChannels)[number]
export type Channel = PoseChannel | PinChannel
export const labels: Record<Channel, string> = {
  x: '位移 X',
  y: '位移 Y',
  rotation: '旋转',
  scaleX: '缩放 X',
  scaleY: '缩放 Y',
  opacity: '不透明度',
  dx: '偏移 X',
  dy: '偏移 Y',
  close: '闭眼程度',
}
export const easingLabels: Record<Ease, string> = {
  smooth: '缓入缓出',
  linear: '线性',
  hold: '保持',
  bezier: '贝塞尔',
}
export const colorSpec = z
  .string()
  .regex(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i, '颜色用十六进制，如 #88ffd0')
export const pathData = z
  .string()
  .min(1)
  .refine((d) => {
    const p = svgpath(d)
    return !p.err && p.segments.length > 0 && p.segments.every((seg) => seg.slice(1).every(Number.isFinite))
  }, '无效路径；使用 SVG 路径，例如 M0 0 L20 20')
const gradientSpec = z.object({
  kind: z.enum(['linear', 'radial']),
  from: z.tuple([z.number(), z.number()]),
  to: z.tuple([z.number(), z.number()]),
  // Keep a decimal alpha separate from the 8-bit pigment for program colours.
  stops: z.array(z.tuple([fraction, colorSpec, fraction.optional()])).min(2),
})
export type Gradient = z.infer<typeof gradientSpec>
const transformSpec = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])
export const shapeSpec = z
  .object({
    d: pathData,
    matrix: transformSpec.optional(),
    clip: z.union([pathData, z.array(pathData)]).optional(),
    clips: z
      .array(
        z.object({
          d: pathData,
          matrix: transformSpec.optional(),
          rule: z.enum(['nonzero', 'evenodd']).optional(),
        }),
      )
      .optional(),
    fill: colorSpec.optional(),
    fillAlpha: fraction.optional(),
    stroke: colorSpec.optional(),
    strokeAlpha: fraction.optional(),
    width: z.number().positive().optional(),
    alpha: fraction.optional(),
    erase: z.boolean().optional(),
    blend: z.enum(['multiply', 'screen', 'lighter']).optional(),
    rule: z.enum(['nonzero', 'evenodd']).optional(),
    cap: z.enum(['butt', 'round', 'square']).optional(),
    join: z.enum(['miter', 'round', 'bevel']).optional(),
    gradient: gradientSpec.optional(),
    strokeGradient: gradientSpec.optional(),
    miterLimit: z.number().positive().optional(),
    dash: z.array(z.number().nonnegative()).optional(),
    dashOffset: z.number().optional(),
  })
  .refine((o) => o.stroke || o.fill || o.gradient, '请指定填充色或描边色')
  .refine((o) => !(o.erase && o.blend), '挖洞和混色不能同时作用于同一笔')
// Sprites are evaluated program output, not editable SVG paths.
export type Shape = z.infer<typeof shapeSpec> & { sprite?: import('./ink/sprite').Stamp }
export const celSpec = z.object({
  t: z.number().nonnegative(),
  paths: z.array(shapeSpec),
  points: z.record(z.string(), z.tuple([z.number(), z.number()])).optional(),
  when: cueSpec.optional(),
  tile: z.int().nonnegative().optional(),
})
export type Cel = z.infer<typeof celSpec>
export const idSpec = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9\u3400-\u9fff_.-]+$/i)
  .refine((s) => !(s in Object.prototype))
