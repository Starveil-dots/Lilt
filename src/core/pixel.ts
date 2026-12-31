import {
  type Project,
  type Layer,
  type Point,
  type Rect,
  type PixelMode,
  activeCell,
  clamp,
  uid,
  layer,
} from './model'
import { type Bitmap, getImage, canvas, hexByte, imageCrop, keepBitmap } from './images'
import { transform, point, inverse, fields, unwarp, value } from './motion'
import { replaceSheet, setTile } from './clips'

export const starter = [
  '#211c38',
  '#493557',
  '#826092',
  '#be99c3',
  '#f8dfde',
  '#fff9ed',
  '#ffc675',
  '#da6559',
  '#e89ca5',
  '#9bc675',
  '#42776f',
  '#234456',
  '#4284aa',
  '#89cddb',
  '#a89ee7',
  '#faf3b4',
]
type Word = number
export function rgba(hex: string): Word {
  let s = hex.slice(1)
  if (s.length < 6) s = [...s].map((c) => c + c).join('')
  const n = parseInt(s.slice(0, 6), 16)
  return (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >>> 16)) >>> 0
}
export const hex = (v: Word) => '#' + hexByte(v & 255) + hexByte((v >>> 8) & 255) + hexByte((v >>> 16) & 255)
export function toNight(src: string) {
  const n = rgba(src),
    r = n & 255,
    g = (n >>> 8) & 255,
    b = (n >>> 16) & 255
  return (
    '#' +
    [r * 0.56 + b * 0.1 + 3, g * 0.57 + b * 0.07 + 5, b * 0.74 + r * 0.08 + 24]
      .map((x) => hexByte(Math.min(255, Math.round(x))))
      .join('')
  )
}
export function makePalette(input = starter, locked = false): PixelMode {
  const colors = [...new Set(input.map((c) => hex(rgba(c))))]
  if (!colors.length) colors.push(...starter)
  return { colors, locked, variants: [{ name: '夜色', colors: colors.map(toNight) }], active: 0 }
}
export const outputColors = (m: PixelMode) => (m.active ? m.variants[m.active - 1].colors : m.colors)
export function appendColors(m: PixelMode, colors: string[]) {
  if (m.locked) return
  const known = new Set(m.colors)
  for (const col of colors) {
    const s = hex(rgba(col))
    if (known.has(s)) continue
    m.colors.push(s)
    known.add(s)
    for (const v of m.variants) v.colors.push(v.name === '夜色' ? toNight(s) : s)
  }
}
const rawCache = new WeakMap<Bitmap, Uint32Array>()
export function bitmapWords(img: Bitmap) {
  let data = rawCache.get(img)
  if (!data) {
    const temp = canvas(img.width, img.height),
      c = temp.getContext('2d', { willReadFrequently: true })!
    c.drawImage(img, 0, 0)
    data = new Uint32Array(c.getImageData(0, 0, img.width, img.height).data.buffer)
    rawCache.set(img, data)
  }
  return data
}
export function imageColors(img: Bitmap) {
  const colors = new Set<number>()
  for (const pixel of bitmapWords(img)) if (pixel >>> 24) colors.add(pixel | 0xff000000)
  return Array.from(colors, (x) => hex(x))
}
export function collectColors(p: Project) {
  const colors = new Set<string>()
  for (const src of Object.keys(p.assets)) for (const col of imageColors(getImage(src))) colors.add(col)
  for (const l of p.layers)
    for (const cell of l.cells)
      for (const shape of cell.paths) {
        if (shape.fill) colors.add(shape.fill)
        if (shape.stroke) colors.add(shape.stroke)
        for (const stop of shape.gradient?.stops ?? []) colors.add(stop[1])
      }
  return [...colors]
}
export function pixelizeLegacy(p: Project) {
  // Only a sprite-only v1 picture is eligible. Mixed/vector projects keep
  // their original subpixel transform and high-resolution rendering path.
  if (
    p.version === 1 &&
    !p.pixel &&
    p.layers.every((l) => l.image && l.pixel && !l.cells.some((c) => c.paths.length))
  ) {
    const colors = collectColors(p)
    if (colors.length && colors.length <= 256) {
      p.pixel = makePalette(colors, true)
      if (p.version === 1) p.version = 2
    }
  }
  return p
}
export function blankBitmap(p: Project, label: string) {
  const id = uid(),
    im = canvas(p.width, p.height)
  if (!im.getContext('2d')) throw Error('画布过大，无法建立整层位图。可改用矢量层。')
  const src = im.toDataURL()
  if (src === 'data:,') throw Error('像素位图超出本机画布资源，请减小尺寸或用矢量工程')
  keepBitmap(id, im)
  p.assets[id] = src
  return layer(label, p.width, p.height, {
    image: { asset: id, x: 0, y: 0, w: p.width, h: p.height, cols: 1, rows: 1 },
    pixel: true,
  })
}
export function nearestIndex(n: number, table: number[]) {
  const r = n & 255,
    g = (n >>> 8) & 255,
    b = (n >>> 16) & 255
  let idx = 0,
    min = Infinity
  for (let i = 0; i < table.length; i++) {
    const m = table[i],
      a = m & 255
    const red = (r + a) / 512
    const d =
      (2 + red) * (r - a) ** 2 + 4 * (g - ((m >>> 8) & 255)) ** 2 + (3 - red) * (b - ((m >>> 16) & 255)) ** 2
    if (d < min) {
      min = d
      idx = i
      if (!d) break
    }
  }
  return idx
}
export function paletteBackground(m: PixelMode, color: string) {
  const colors = outputColors(m),
    n = rgba(color)
  if (colors.includes(hex(n))) return hex(n)
  const i = m.colors.indexOf(hex(n))
  return colors[i >= 0 ? i : nearestIndex(n, colors.map(rgba))]
}
export function baseInk(m: PixelMode | undefined, color: string) {
  const col = hex(rgba(color))
  if (!m) return col
  const idx = outputColors(m).indexOf(col)
  if (idx !== -1) return m.colors[idx]
  if (m.colors.includes(col) || !m.locked) return col
  return m.colors[nearestIndex(rgba(col), outputColors(m).map(rgba))]
}
function mapping(m: PixelMode) {
  const known = m.colors.map(rgba),
    result = outputColors(m).map(rgba)
  const lookup = new Map(known.map((x, i) => [x, result[i]]))
  const get = (v: number) => {
    const full = (v | 0xff000000) >>> 0
    let a = lookup.get(full)
    if (a === undefined) {
      a = result[nearestIndex(full, known)]
      lookup.set(full, a)
    }
    return a
  }
  return { get, known: new Set(known) }
}
export type BitmapPreview = { asset: string; bitmap: HTMLCanvasElement }
export type Audit = {
  semi: number
  foreign: number
  outside: Map<string, number>
  owner: Int32Array
  firstBad?: Point
}
export type PixelOptions = { layerOnly?: string; bitmap?: BitmapPreview; silhouette?: boolean; inspect?: Audit }
const cache = new WeakMap<PixelMode, ReturnType<typeof mapping>>()
export function makeAudit(p: Project): Audit {
  return { semi: 0, foreign: 0, outside: new Map(), owner: new Int32Array(p.width * p.height) }
}
export function snapPixels(p: Project, t: number, o: PixelOptions, dest: Uint32Array, fromCanvas: boolean) {
  const grid = p.pixel!,
    test = o.inspect
  let mapped = cache.get(grid)
  if (!mapped) {
    mapped = mapping(grid)
    if (Object.isFrozen(grid)) cache.set(grid, mapped)
  }
  const { get, known } = mapped
  function put(i: number, n: number, owner: number) {
    const alpha = n >>> 24
    if (!alpha) return
    if (test) {
      const rgb = (n | 0xff000000) >>> 0
      if (alpha !== 255) test.semi++
      if (!known.has(rgb)) {
        test.foreign++
        const c = hex(n)
        test.outside.set(c, 1 + (test.outside.get(c) ?? 0))
      }
      if (!test.firstBad && (alpha !== 255 || !known.has(rgb)))
        test.firstBad = { x: i % p.width, y: Math.floor(i / p.width) }
      if (alpha >= 128) test.owner[i] = owner
    }
    if (alpha >= 128) dest[i] = o.silhouette ? 0xff000000 : get(n)
  }
  if (fromCanvas) {
    for (let i = 0; i < dest.length; i++) {
      const color = dest[i]
      dest[i] = 0
      if (color) put(i, color, 1)
    }
    return
  }
  const W = p.width,
    H = p.height
  for (let j = 0; j < p.layers.length; j++) {
    const l = p.layers[j]
    if ((o.layerOnly ? l.id !== o.layerOnly : !l.visible) || !l.image) continue
    const opacity = clamp(value(l.opacity, t, p) / 100, 0, 1)
    if (opacity === 0) continue
    const r = l.image,
      src = o.bitmap?.asset === r.asset ? o.bitmap.bitmap : getImage(r.asset)
    const [ix, iy, iw, ih] = imageCrop(src, r, activeCell(l, t).tile ?? 0)
    const pixels = bitmapWords(src),
      m = transform(l, p, t)
    if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-15) continue
    const inv = inverse(m),
      field = fields(l, p, t)
    const mx = field.reduce((s, v) => s + Math.abs(v.dx), 0),
      my = field.reduce((s, v) => s + Math.abs(v.dy), 0)
    const corners = [r.x - mx, r.x + r.w + mx].flatMap((x) =>
      [r.y - my, r.y + r.h + my].map((y) => point(m, x, y)),
    )
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map((a) => a.x)))),
      x1 = Math.min(W, Math.ceil(Math.max(...corners.map((a) => a.x))))
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map((a) => a.y)))),
      y1 = Math.min(H, Math.ceil(Math.max(...corners.map((a) => a.y))))
    const [a, b, c, d, e, f] = inv
    for (let y = y0; y < y1; y++) {
      const u = c * (y + 0.5) + e,
        v = d * (y + 0.5) + f
      for (let x = x0; x < x1; x++) {
        let xx = a * (x + 0.5) + u,
          yy = b * (x + 0.5) + v
        if (field.length) {
          const q = unwarp(field, xx, yy)
          xx = q.x
          yy = q.y
        }
        const sx = Math.floor(((xx - r.x) * iw) / r.w),
          sy = Math.floor(((yy - r.y) * ih) / r.h)
        if (sx < 0 || sy < 0 || sx >= iw || sy >= ih) continue
        const n = pixels[(iy + sy) * src.width + (ix + sx)]
        if (!n) continue
        put(
          y * W + x,
          opacity === 1 ? n : ((n & 0xffffff) | (Math.round((n >>> 24) * opacity) << 24)) >>> 0,
          j + 1,
        )
      }
    }
  }
}
export function requireScale(p: Project, w: number, h: number) {
  const scale = w / p.width
  if (p.pixel && (!Number.isInteger(scale) || scale < 1 || scale !== h / p.height))
    throw Error(`像素工程须按相同整数倍输出，如 ${p.width * 3} × ${p.height * 3}（3×）`)
}

export const within = (rect: Rect, p: Point) =>
  p.x >= rect.x && p.y >= rect.y && p.x < rect.x + rect.w && p.y < rect.y + rect.h
export function region(a: Point, b: Point, w: number, h: number): Rect {
  const x = clamp(Math.floor(Math.min(a.x, b.x)), 0, w - 1),
    y = clamp(Math.floor(Math.min(a.y, b.y)), 0, h - 1)
  return {
    x,
    y,
    w: clamp(Math.floor(Math.max(a.x, b.x)) + 1, x + 1, w) - x,
    h: clamp(Math.floor(Math.max(a.y, b.y)) + 1, y + 1, h) - y,
  }
}
export function strokeLine(a: Point, b: Point, plot: (x: number, y: number) => void) {
  let x = a.x,
    y = a.y
  const dx = Math.abs(b.x - x),
    dy = -Math.abs(b.y - y),
    sx = x < b.x ? 1 : -1,
    sy = y < b.y ? 1 : -1
  let error = dx + dy
  while (true) {
    plot(x, y)
    if (x === b.x && y === b.y) break
    const k = 2 * error
    if (k >= dy) {
      error += dy
      x += sx
    }
    if (k <= dx) {
      error += dx
      y += sy
    }
  }
}
/** A single mutable gesture buffer. Project assets are immutable across undo. */
export class BitmapEdit {
  readonly img: Bitmap
  readonly bitmap: HTMLCanvasElement
  readonly imageData: ImageData
  readonly words: Uint32Array
  readonly asset: string
  readonly ox: number
  readonly oy: number
  readonly w: number
  readonly h: number
  readonly tile: number
  readonly ref: NonNullable<Layer['image']>
  readonly ink: string
  changed = false
  constructor(p: Project, l: Layer, t: number, color: string) {
    if (!l.image) throw Error('请先选中位图层')
    if (l.locked) throw Error('请先解锁图层')
    this.ref = l.image
    this.asset = l.image.asset
    this.img = getImage(this.asset)
    this.tile = activeCell(l, t).tile ?? 0
    ;[this.ox, this.oy, this.w, this.h] = imageCrop(this.img, l.image, this.tile)
    this.ink = baseInk(p.pixel, color)
    this.bitmap = canvas(this.img.width, this.img.height)
    this.imageData = new ImageData(this.img.width, this.img.height)
    this.words = new Uint32Array(this.imageData.data.buffer)
    this.words.set(bitmapWords(this.img))
  }
  cell(pt: Point) {
    return {
      x: Math.floor(((pt.x - this.ref.x) * this.w) / this.ref.w),
      y: Math.floor(((pt.y - this.ref.y) * this.h) / this.ref.h),
    }
  }
  inside({ x, y }: Point) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h
  }
  idx(x: number, y: number) {
    return (this.oy + y) * this.img.width + this.ox + x
  }
  line(a: Point, b: Point, size: number, erase = false) {
    const half = Math.floor(size / 2),
      value = erase ? 0 : rgba(this.ink)
    const limited = ({ x, y }: Point) => ({
      x: clamp(Math.floor(x), -size, this.w + size),
      y: clamp(Math.floor(y), -size, this.h + size),
    })
    strokeLine(limited(a), limited(b), (x, y) => {
      for (let j = Math.max(0, y - half); j < Math.min(this.h, y - half + size); j++)
        for (let i = Math.max(0, x - half); i < Math.min(this.w, x - half + size); i++) {
          const index = this.idx(i, j)
          if (this.words[index] !== value) {
            this.changed = true
            this.words[index] = value
          }
        }
    })
  }
  flood(pt: Point, erase = false) {
    if (!this.inside(pt)) throw Error('落笔位置不在当前图块内')
    const start = this.idx(pt.x, pt.y),
      before = this.words[start],
      value = erase ? 0 : rgba(this.ink)
    if (before === value) return
    this.changed = true
    const todo: number[] = [pt.y * this.w + pt.x]
    this.words[start] = value
    const visit = (x: number, y: number) => {
      const idx = this.idx(x, y)
      if (this.words[idx] === before) {
        this.words[idx] = value
        todo.push(y * this.w + x)
      }
    }
    while (todo.length) {
      const n = todo.pop()!,
        x = n % this.w,
        y = Math.floor(n / this.w)
      if (x > 0) visit(x - 1, y)
      if (x + 1 < this.w) visit(x + 1, y)
      if (y > 0) visit(x, y - 1)
      if (y + 1 < this.h) visit(x, y + 1)
    }
  }
  move(r: Rect, dx: number, dy: number) {
    const x = clamp(r.x + Math.round(dx), 0, this.w - r.w),
      y = clamp(r.y + Math.round(dy), 0, this.h - r.h)
    const original = bitmapWords(this.img)
    this.words.set(original)
    this.changed = x !== r.x || y !== r.y
    if (this.changed)
      for (let j = 0; j < r.h; j++) this.words.fill(0, this.idx(r.x, r.y + j), this.idx(r.x + r.w, r.y + j))
    if (this.changed)
      for (let j = 0; j < r.h; j++)
        for (let i = 0; i < r.w; i++) {
          const pixel = original[this.idx(r.x + i, r.y + j)]
          if (pixel >>> 24) this.words[this.idx(x + i, y + j)] = pixel
        }
    return { ...r, x, y }
  }
  flush() {
    this.bitmap.getContext('2d')!.putImageData(this.imageData, 0, 0)
    rawCache.set(this.bitmap, this.words)
    return this
  }
  commit(p: Project) {
    if (!this.changed) return
    const id = uid(),
      data = this.flush().bitmap.toDataURL('image/png')
    if (data === 'data:,') throw Error('当前图块过大，无法写入')
    if (p.pixel) appendColors(p.pixel, [this.ink])
    replaceSheet(p, this.asset, id, data)
    keepBitmap(id, this.bitmap, this.img)
  }
}
export function extraTile(p: Project, l: Layer, t: number, copy: boolean) {
  if (!l.image || l.locked) throw Error('请先选中可编辑的位图层')
  const r = l.image,
    im = getImage(r.asset),
    cols = r.cols,
    rows = r.rows,
    n = cols * rows
  if (im.width % cols || im.height % rows) throw Error('精灵表尺寸不能被行列整除，无法无损扩展')
  const tw = im.width / cols,
    th = im.height / rows,
    src = activeCell(l, t).tile ?? 0
  const out = canvas(im.width, im.height + th),
    c = out.getContext('2d')!
  c.drawImage(im, 0, 0)
  if (copy) c.drawImage(im, (src % cols) * tw, Math.floor(src / cols) * th, tw, th, 0, im.height, tw, th)
  const old = r.asset,
    id = uid()
  for (const a of [p, ...(p.clips ?? [])])
    for (const v of a.layers)
      if (v.image?.asset === old) {
        if (v.image.rows !== rows || v.image.cols !== cols) throw Error('共享素材使用了不同的行列布局')
        v.image.rows++
      }
  for (const a of [p, ...(p.clips ?? [])])
    for (const v of a.layers)
      for (const ref of Object.values(v.live?.program?.images ?? {}))
        if (ref.asset === old) {
          if (ref.rows !== rows || ref.cols !== cols) throw Error('程序贴图使用了不同的行列布局')
          ref.rows++
        }
  const data = out.toDataURL()
  if (data === 'data:,') throw Error('无法扩展位图')
  replaceSheet(p, old, id, data)
  keepBitmap(id, out, im)
  setTile(p, l, t, n)
}
