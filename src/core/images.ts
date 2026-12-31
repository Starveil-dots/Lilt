import { preparePrograms } from './ink/program'
import { preparePanels } from './production/panel-state'
import { prepareMaterials } from './production/media-state'
import { type Project, type ImageRef, layer, uid, blank, type Layer } from './model'

export type Bitmap = HTMLImageElement | HTMLCanvasElement
const images = new Map<string, Bitmap>()
let isolatedImages: Map<string, Bitmap> | undefined
export function withPanelImages<T>(bank: Map<string, Bitmap>, use: () => T) {
  const previous = isolatedImages
  isolatedImages = bank
  try {
    return use()
  } finally {
    isolatedImages = previous
  }
}
const originalPaths = new WeakMap<Bitmap, string>()
export function rememberPath(im: Bitmap, file: string) {
  if (file) originalPaths.set(im, file)
}
export function fileOf(im: Bitmap) {
  return originalPaths.get(im)
}
export function keepBitmap(id: string, im: HTMLCanvasElement, from?: Bitmap) {
  images.set(id, im)
  if (from && fileOf(from)) rememberPath(im, fileOf(from)!)
}
export function getImage(id: string) {
  const img = (isolatedImages ?? images).get(id)
  if (!img) throw Error('无法读取素材 ' + id)
  return img
}
export function aliasImage(from: string, to: string) {
  images.set(to, getImage(from))
}
export function dataURL(blob: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => fail(Error('图片读取失败'))
    r.readAsDataURL(blob)
  })
}
async function decode(id: string, src: string) {
  const old = images.get(id)
  if (old instanceof HTMLImageElement && old.src === src) return old
  const im = new Image()
  im.src = src
  try {
    await im.decode()
  } catch {
    throw Error('图片无法解码，请使用 PNG、JPEG、WebP 或 AVIF')
  }
  return im
}
export async function loadImage(id: string, src: string) {
  const im = await decode(id, src)
  images.set(id, im)
  return im
}
export async function prepare(p: Project) {
  if (p.production?.flat) await preparePrograms(p)
  const decoded = await Promise.all(
    Object.entries(p.assets).map(async ([id, src]) => [id, await decode(id, src)] as const),
  )
  for (const [id, im] of decoded) images.set(id, im)
  await prepareWindowArt(p)
  return p
}
export async function prepareWindowArt(p: Project) {
  await prepareMaterials(p)
  await preparePanels(p, decode)
}
export function releaseUnused(ids: Set<string>) {
  for (const id of images.keys()) if (!ids.has(id)) images.delete(id)
}
export function dropImages(ids: string[]) {
  for (const id of ids) images.delete(id)
}
export type Sheet = {
  cols: number
  rows: number
  order: 'row' | 'col' | 'singleCol' | 'singleRow'
  index: number
  hold: number
  inset: number
}
export const single: Sheet = { cols: 1, rows: 1, order: 'row', index: 0, hold: 1, inset: 0 }
export function tiles(s: Sheet) {
  const { cols, rows, order, index } = s
  const n = order === 'singleCol' ? rows : order === 'singleRow' ? cols : cols * rows
  return Array.from({ length: n }, (_, i) => {
    switch (order) {
      case 'singleCol':
        return i * cols + index
      case 'singleRow':
        return index * cols + i
      case 'col':
        return (i % rows) * cols + Math.floor(i / rows)
      default:
        return i
    }
  })
}
export function imageCrop(img: Bitmap, ref: Pick<ImageRef, 'cols' | 'rows' | 'inset'>, tile: number) {
  const col = tile % ref.cols,
    row = Math.floor(tile / ref.cols),
    inset = ref.inset ?? 0
  const w = img.width / ref.cols,
    h = img.height / ref.rows
  const x = Math.round(col * w),
    y = Math.round(row * h)
  return [
    x + inset,
    y + inset,
    Math.max(1, Math.round((col + 1) * w) - x - 2 * inset),
    Math.max(1, Math.round((row + 1) * h) - y - 2 * inset),
  ] as const
}
export function addImage(
  p: Project,
  name: string,
  id: string,
  src: string,
  s: Sheet = single,
  fit = false,
): Layer {
  const im = getImage(id)
  const tw = im.width / s.cols - 2 * s.inset,
    th = im.height / s.rows - 2 * s.inset
  const scale = fit ? Math.min(p.width / tw, p.height / th) : 1
  const w = tw * scale,
    h = th * scale
  const l = layer(name, p.width, p.height, {
    image: {
      asset: id,
      x: (p.width - w) / 2,
      y: (p.height - h) / 2,
      w,
      h,
      rows: s.rows,
      cols: s.cols,
      inset: s.inset,
    },
    cells: tiles(s).map((tile, i) => ({ t: i * s.hold, tile, paths: [] })),
  })
  p.assets[id] = src
  p.layers.push(l)
  return l
}
export async function imageProject(name: string, src: string, s: Sheet = single, id = uid()) {
  const image = await loadImage(id, src)
  const n = tiles(s).length
  const p = blank(
    name,
    Math.round(image.width / s.cols) - 2 * s.inset,
    Math.round(image.height / s.rows) - 2 * s.inset,
    n > 1 ? Math.ceil(n * s.hold) : 96,
    24,
  )
  p.layers = []
  addImage(p, name, id, src, s)
  return p
}
export function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
export const hexByte = (n: number) => n.toString(16).padStart(2, '0')
export function colorAt(c: CanvasRenderingContext2D, x: number, y: number) {
  return (
    '#' +
    Array.from(c.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3))
      .map(hexByte)
      .join('')
  )
}
