import { z } from 'zod'
const positive = z.number().positive()
export const videoSource = z
  .strictObject({
    kind: z.enum(['video', 'sequence']),
    frames: z.int().positive(),
    fps: positive,
    width: z.int().positive(),
    height: z.int().positive(),
    file: z.string().min(1).optional(),
    images: z.array(z.string().regex(/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/)).optional(),
  })
  .refine((v) => (v.file ? !v.images : v.images?.length === v.frames), '素材片段需提供本机路径或全部内嵌帧')
const key = z.strictObject({
  frame: z.number().nonnegative(),
  source: z.number().nonnegative(),
  ease: z.enum(['linear', 'hold', 'smooth']).optional(),
})
const rect = z.strictObject({ x: z.number(), y: z.number(), w: positive, h: positive })
export const materialSpec = z.object({
  source: videoSource,
  start: z.number().nonnegative(),
  offset: z.number().nonnegative(),
  speed: z.number().nonnegative(),
  freeze: z.int().nonnegative().optional(),
  to: positive.optional(),
  holdLast: z.boolean(),
  rect,
  timeKeys: z.array(key).optional(),
})
export type Material = z.infer<typeof materialSpec>
export type MaterialSource = z.infer<typeof videoSource>
export function checkMaterial(v: Material) {
  if (v.start >= (v.to ?? Infinity)) throw Error('素材止帧必须在起帧之后')
  if (v.offset >= v.source.frames || (v.freeze !== undefined && v.freeze >= v.source.frames))
    throw Error('截入或定格超出素材帧数')
  if (v.timeKeys?.length) {
    if (v.freeze !== undefined || v.speed !== 1 || v.offset) throw Error('源帧键与定格、变速、截入只能选一种')
    if (
      v.timeKeys.some((k, i) => k.source >= v.source.frames || (i > 0 && k.frame <= v.timeKeys![i - 1].frame))
    )
      throw Error('素材时间键倒序或源帧越界')
  }
}
// Sample on an absolute clock, not by repeatedly adding a fractional step.
export function materialIndex(v: Material, t: number, rate: number) {
  if (t < v.start - 1e-8 || t >= (v.to ?? Infinity) - 1e-8) return
  if (v.freeze !== undefined) return v.freeze
  const keys = v.timeKeys
  let index = v.offset + ((t - v.start) * v.speed * v.source.fps) / rate
  if (keys?.length) {
    const i = Math.max(
        0,
        keys.findLastIndex((k) => k.frame <= t),
      ),
      a = keys[i],
      b = keys[i + 1]
    let u = !b || a.ease === 'hold' ? 0 : Math.max(0, (t - a.frame) / (b.frame - a.frame))
    if (a.ease === 'smooth') u = u * u * (3 - 2 * u)
    index = a.source + (b ? b.source - a.source : 0) * u
  }
  const frame = Math.floor(index + 1e-8)
  if (frame >= v.source.frames) return v.holdLast ? v.source.frames - 1 : undefined
  return Math.max(0, frame)
}
export function mediaInfo(v: Material) {
  const { images, ...source } = v.source
  return {
    ...v,
    source: { ...source, embedded: !!images, encodedBytes: images?.reduce((n, s) => n + s.length, 0) },
  }
}
