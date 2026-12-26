import { canvasPath, paint, placeShape, shapeBox } from '../art'
import { canvas } from '../images'
import type { Shape } from '../model'
import { mul, type Matrix } from '../motion'

// Only for live, unzoomed playback. Preserve vector geometry for edits,
// stills, pixel art, cached previews and every export.
type Tile = {
  image: HTMLCanvasElement
  x: number
  y: number
  scale: number
  styles: Map<string, Tile | null>
  key: string
}
let shapes = new WeakMap<Path2D, Map<string, Tile | null>>()
type Backdrop = {
  key: string
  paths: Shape[]
  count: number
  board?: CanvasRenderingContext2D
}
let backdrops = new WeakMap<HTMLCanvasElement, Backdrop>()
const tileLength = 12000
const recent = new Set<Tile>()
function denseStrokes(paths: Shape[], end: number) {
  let weight = 0
  for (let i = 0; i < end; i++) {
    const s = paths[i]
    if (s.d.length >= tileLength) break
    if (s.stroke && s.d.length > 300) weight += s.d.length
    if (weight >= 8192) return true
  }
  return false
}
// A single, equally sized helper can prepare the first change while the
// original frame remains on screen. Share its backdrop history so this
// does not cause another cold upload on the next paint.
export function openingCanvas(from: HTMLCanvasElement) {
  const entry = backdrops.get(from)
  if (!entry || entry.board) return
  const next = canvas(from.width, from.height)
  backdrops.set(next, entry)
  return next
}
let pixels = 0
export function clearLiveArt() {
  for (const t of recent) t.image.width = t.image.height = 1
  recent.clear()
  pixels = 0
  shapes = new WeakMap()
  backdrops = new WeakMap()
}

const sameMatrix = (a?: Matrix, b?: Matrix) => a === b || (!!a && !!b && a.every((v, i) => v === b[i]))
function sameShape(a: Shape, b: Shape) {
  return (
    a === b ||
    (a.d === b.d &&
      a.fill === b.fill &&
      a.stroke === b.stroke &&
      a.width === b.width &&
      a.alpha === b.alpha &&
      a.fillAlpha === b.fillAlpha &&
      a.strokeAlpha === b.strokeAlpha &&
      a.blend === b.blend &&
      a.rule === b.rule &&
      a.cap === b.cap &&
      a.join === b.join &&
      a.erase === b.erase &&
      a.gradient === b.gradient &&
      a.clip === b.clip &&
      sameMatrix(a.matrix, b.matrix) &&
      (a.clips === b.clips ||
        (!!a.clips &&
          !!b.clips &&
          a.clips.length === b.clips.length &&
          a.clips.every((item, i) => {
            const next = b.clips![i]
            return item.d === next.d && item.rule === next.rule && sameMatrix(item.matrix, next.matrix)
          }))))
  )
}

// Cache just the unchanged prefix of a dense set, before any moving art.
// Use the display's exact pixel grid and transform; no mipmaps, trimming
// or change to vector data. At most one full-sized surface per viewport.
export function liveBackdrop(c: CanvasRenderingContext2D, paths: Shape[], m: Matrix, background: string) {
  const { width, height } = c.canvas
  if (paths.length < 48 || width * height > 4096 * 2160) return 0
  const key = [width, height, background, ...m].join('/')
  let entry = backdrops.get(c.canvas)
  if (!entry || entry.key !== key) {
    if (!denseStrokes(paths, paths.length)) return 0
    backdrops.set(c.canvas, { key, paths, count: 0 })
    return 0
  }
  let n = 0
  const max = Math.min(paths.length, entry.paths.length, entry.count || Infinity)
  while (n < max && paths[n].d.length < tileLength && sameShape(paths[n], entry.paths[n])) n++
  entry.paths = paths
  if (n < entry.count) entry.count = 0
  if (n < 48) return 0
  if (!entry.count) {
    if (!denseStrokes(paths, n)) return 0
    const board = (entry.board ??= canvas(width, height).getContext('2d')!)
    board.save()
    board.clearRect(0, 0, width, height)
    if (background) {
      board.fillStyle = background
      board.fillRect(0, 0, width, height)
    }
    board.setTransform(...m)
    for (let i = 0; i < n; i++) paint(board, paths[i], m)
    board.restore()
    entry.count = n
  }
  const board = entry.board!
  if (board.isContextLost?.()) {
    backdrops.delete(c.canvas)
    return 0
  }
  // Keep the short stroke batch on the target. Omitting it also changes
  // subpixel coverage of *later* moving strokes in Chromium. Copy the
  // finished backdrop over it rather than blending those strokes twice.
  for (let i = 0; i < n; i++) {
    const s = paths[i]
    if (s.stroke && s.d.length <= 300) paint(c, s, m)
  }
  c.save()
  c.resetTransform()
  c.imageSmoothingEnabled = false
  c.globalCompositeOperation = 'copy'
  c.drawImage(board.canvas, 0, 0)
  c.restore()
  return n
}
function remember(tile: Tile) {
  const { image, styles, key } = tile
  pixels += image.width * image.height
  styles.set(key, tile)
  recent.add(tile)
  while (pixels > 24 * 1024 * 1024 || recent.size > 256) {
    const old = recent.values().next().value!
    recent.delete(old)
    old.styles.delete(old.key)
    pixels -= old.image.width * old.image.height
    old.image.width = old.image.height = 1
  }
}

export function liveArt(c: CanvasRenderingContext2D, s: Shape, base: Matrix) {
  if (s.d.length < tileLength || s.erase || s.blend || s.gradient || s.alpha === 0) return false
  const path = canvasPath(s)
  if (!shapes.has(path)) shapes.set(path, new Map())
  const styles = shapes.get(path)!
  const m = s.matrix ? mul(base, s.matrix) : base
  const a = Math.hypot(m[0], m[1]),
    b = Math.hypot(m[2], m[3])
  if (!a || !b || Math.abs(m[0] * m[2] + m[1] * m[3]) > 1e-6 * a * b) return false
  const scale = 2 ** (Math.ceil(Math.log2(Math.max(a, b)) * 4) / 4 + 0.5)
  const key = [
    scale,
    s.fill,
    s.stroke,
    s.width,
    s.cap,
    s.join,
    s.rule,
    s.alpha,
    s.fillAlpha,
    s.strokeAlpha,
  ].join('/')
  let tile = styles.get(key)
  if (tile === undefined) {
    // A one-off procedural curve or animated stroke width should never
    // continually allocate textures. Observe an identical style twice.
    if (styles.size < 24) styles.set(key, null)
    return false
  }
  if (!tile) {
    const bounds = shapeBox(s)
    if (!bounds) return false
    const w = Math.ceil(bounds.w * scale) + 6,
      h = Math.ceil(bounds.h * scale) + 6
    if (w > 3072 || h > 3072 || w * h > 2400000) return false
    const x = bounds.x - 3 / scale,
      y = bounds.y - 3 / scale
    const image = canvas(w, h)
    const ctx = image.getContext('2d')!
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale)
    paint(ctx, { ...s, matrix: undefined, clips: undefined, clip: undefined })
    tile = { image, x, y, scale, styles, key }
    remember(tile)
  } else {
    recent.delete(tile)
    recent.add(tile)
  }
  c.save()
  placeShape(c, s)
  // 1.41–1.68x linear oversampling keeps the bilinear footprint close to
  // one display pixel, without regenerating a mip chain for each instance.
  c.imageSmoothingQuality = 'low'
  c.drawImage(tile.image, tile.x, tile.y, tile.image.width / tile.scale, tile.image.height / tile.scale)
  c.restore()
  return true
}
