import { z } from 'zod'
import { trackSpec } from '../primitives'
import type { Project } from '../model'
export const screenTypes = ['split', 'tear', 'glow', 'zoom', 'motion'] as const
export type ScreenType = (typeof screenTypes)[number]
export const isScreen = (type: string): type is ScreenType => screenTypes.some((t) => t === type)
const nonneg = z.number().nonnegative()
const fraction = nonneg.max(1)
const parameterSpecs = {
  distance: z.number(),
  angle: z.number(),
  amplitude: nonneg,
  bandHeight: z.number().positive(),
  density: fraction,
  seed: z.int(),
  radius: nonneg,
  threshold: fraction,
  strength: nonneg,
  centerX: z.number(),
  centerY: z.number(),
  shutter: nonneg.max(360),
  samples: z.int().min(1).max(64),
}
export const fxKeys = Object.keys(parameterSpecs) as [
  keyof typeof parameterSpecs,
  ...(keyof typeof parameterSpecs)[],
]
export type FXKey = (typeof fxKeys)[number]
export const fxChannel = z.enum(fxKeys)
export const parameters = z.partialRecord(fxChannel, trackSpec)
export const fxInput = z.strictObject(parameterSpecs).partial().shape
export const fxFields: Record<ScreenType, readonly FXKey[]> = {
  split: ['distance', 'angle'],
  tear: ['amplitude', 'bandHeight', 'density', 'seed'],
  glow: ['radius', 'threshold', 'strength'],
  zoom: ['centerX', 'centerY', 'strength', 'samples'],
  motion: ['shutter', 'samples'],
}
export function fxDefaults(p: Pick<Project, 'width' | 'height'>, type: ScreenType): Record<FXKey, number> {
  return {
    distance: 6,
    angle: 0,
    amplitude: 30,
    bandHeight: 9,
    density: 0.4,
    seed: 1,
    radius: 16,
    threshold: 0.65,
    strength: type === 'glow' ? 0.9 : 0.14,
    centerX: p.width / 2,
    centerY: p.height / 2,
    shutter: 180,
    samples: type === 'zoom' ? 16 : 8,
  }
}
export function verifyFx(
  type: string,
  target: string | undefined,
  layers: string[],
  params?: z.infer<typeof parameters>,
) {
  if (target === 'frame') {
    if (!isScreen(type) || type === 'motion')
      throw Error('整幅效果支持 split、tear、glow 和 zoom；运动模糊请指定图层')
    if (layers.length) throw Error('整幅效果不同时指定图层')
  } else if (!layers.length) throw Error('请选择应用图层')
  for (const key of Object.keys(params ?? {}) as FXKey[]) {
    if (!isScreen(type) || !fxFields[type].includes(key)) throw Error(type + ' 不支持参数 ' + key)
    const tr = params![key]!
    for (const n of [tr.base, ...tr.keys.map((k) => k.v)]) {
      if (!parameterSpecs[key].safeParse(n).success) throw Error(type + ' 的 ' + key + ' 取值无效')
      if (type === 'zoom' && key === 'strength' && n > 1) throw Error('径向模糊强度请用 0–1')
    }
  }
}
