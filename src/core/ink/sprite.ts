import { z } from 'zod'
import { idSpec } from '../primitives'
import type { Layer, Project } from '../model'
import type { Matrix } from '../motion'

// Resolve a sheet once, not once per particle. No pixels, paths to files or
// identifiers of other assets enter the interpreter. A deleted source layer
// does not own the lifetime of the texture.
export const spriteSheet = z.strictObject({
  asset: idSpec,
  cols: z.int().positive(),
  rows: z.int().positive(),
  w: z.number().positive(),
  h: z.number().positive(),
  inset: z.number().nonnegative().optional(),
  pixel: z.boolean().optional(),
  tile: z.int().nonnegative().optional(),
})
export const imageInput = z.union([
  z.strictObject({ layer: z.string().min(1), tile: z.int().nonnegative().optional() }),
  spriteSheet,
])
export type SpriteSheet = z.infer<typeof spriteSheet>
export type Stamp = { image: SpriteSheet; name: string; tile: number; motion?: [number, number] }
export function bindSprite(
  p: Project,
  input: z.infer<typeof imageInput>,
  by: (s: string) => Layer,
  scale?: [number, number],
) {
  if (!('layer' in input)) {
    if (!Object.hasOwn(p.assets, input.asset)) throw Error('工程中没有此贴图：' + input.asset)
    return input
  }
  const layer = by(input.layer)
  if (!layer.image) throw Error('贴图来源必须是图片图层：' + layer.name)
  const { asset, w, h, rows, cols, inset } = layer.image
  return {
    asset,
    w: w / (scale?.[0] ?? 1),
    h: h / (scale?.[1] ?? 1),
    rows,
    cols,
    inset,
    pixel: layer.pixel || undefined,
    tile: input.tile,
  }
}
export function sheets(l: Layer) {
  return Object.values(l.live?.program?.images ?? {})
}
export function mapSheets(l: Layer, map: (asset: string) => string) {
  const prog = l.live?.program
  if (!prog?.images) return l
  const images = Object.fromEntries(
    Object.entries(prog.images).map(([k, v]) => [k, { ...v, asset: map(v.asset) }]),
  )
  return { ...l, live: { ...l.live, program: { ...prog, images } } }
}
export function sheetAssets(l: Layer) {
  const ids = sheets(l).map((v) => v.asset)
  if (l.image) ids.push(l.image.asset)
  return ids
}
export function checkSprites(p: Project, l: Layer) {
  for (const [name, q] of Object.entries(l.live?.program?.images ?? {})) {
    if (!Object.hasOwn(p.assets, q.asset)) throw Error(l.name + ' 缺少贴图：' + name)
    if ((q.tile ?? 0) >= q.rows * q.cols) throw Error('贴图默认图块越界：' + name)
  }
}
const boxes = new WeakMap<SpriteSheet, string>()
export function spriteBox(image: SpriteSheet) {
  let d = boxes.get(image)
  if (!d) {
    const x = image.w * 0.5,
      y = image.h * 0.5
    d = 'M' + -x + ' ' + -y + 'H' + x + 'V' + y + 'H' + -x + 'Z'
    boxes.set(image, d)
  }
  return d
}
export function spriteTransform(x: number, y: number, sx: number, sy: number, rotation: number): Matrix {
  if (!rotation) return [sx, 0, 0, sy, x, y]
  const a = Math.cos(rotation),
    b = Math.sin(rotation)
  return [sx * a, sx * b, -sy * b, sy * a, x, y]
}
