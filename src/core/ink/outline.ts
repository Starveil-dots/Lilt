import { canvasPath, deviceBox } from '../art'
import { cpuRaster } from '../deform'
import { canvas } from '../images'
import { floatContext } from '../precision'
import { activeCell, type Project, type Shape } from '../model'
import { localPaths } from '../morph'
import { mul, transform, value, type Matrix } from '../motion'
import { looks } from '../production/look'
import { grids } from '../production/rigmesh'
import { finishes, type OutlineGroup } from './grade'

type Rect = { x: number; y: number; w: number; h: number }
type Border = Rect & { board: HTMLCanvasElement; key: string }
type Surface = (slot: number, w: number, h: number) => CanvasRenderingContext2D
const recent = new Map<string, Border>()
const limit = 12 * 1024 * 1024 // pixels, across both CPU and GPU caches
const pathIDs = new WeakMap<Path2D, number>()
let serial = 0
function silhouette(s: Shape) {
  const path = canvasPath(s)
  if (!pathIDs.has(path)) pathIDs.set(path, ++serial)
  const alpha = (color?: string) =>
    !color ? null : color.length === 9 ? color.slice(7) : color.length === 5 ? color[4].repeat(2) : 'ff'
  // Solid pigment changes leave the same alpha union. Keep gradients and
  // clipping exact, including alpha-bearing stops and their transforms.
  return [
    s.d.length > 300 ? pathIDs.get(path) : s.d,
    s.matrix,
    s.rule,
    s.erase,
    s.alpha,
    s.fillAlpha,
    s.strokeAlpha,
    alpha(s.fill),
    alpha(s.stroke),
    s.width,
    s.cap,
    s.join,
    s.gradient,
    s.clip,
    s.clips,
  ]
}
export function clearOutlines() {
  for (const { board } of recent.values()) board.width = board.height = 1
  recent.clear()
}

function region(p: Project, t: number, group: OutlineGroup, view: Matrix, w: number, h: number, r: number) {
  const inputs = []
  let x = w,
    y = h,
    right = 0,
    bottom = 0
  let full = false
  for (const l of group.layers) {
    // These depend on other rasters, live pins or off-layer alpha. Draw
    // them with the full compositor rather than guessing a silhouette.
    if (l.image || l.pins.length || looks.has(l) || grids.has(l)) return
    const m = mul(view, transform(l, p, t))
    const shapes = localPaths(l, p, t, activeCell(l, t))
    inputs.push([m, value(l.opacity, t, p), finishes.get(l)?.cuts, shapes.map(silhouette)])
    for (const s of shapes) {
      if (full) break
      const bounds = deviceBox(s, m)
      if (!bounds) {
        full = true
        break
      }
      x = Math.min(x, bounds.x)
      y = Math.min(y, bounds.y)
      right = Math.max(right, bounds.right)
      bottom = Math.max(bottom, bounds.bottom)
    }
  }
  const key = JSON.stringify([cpuRaster(), w, h, view, group.color, r, inputs])
  if (key.length > 1024 * 1024) return
  if (full) return { x: 0, y: 0, w, h, key }
  // Each fractional offset can touch one extra pixel. Round outwards in
  // blocks so a swaying strand doesn't resize scratch canvases every frame.
  const margin = r + Math.ceil(Math.log2(1 + r)) + 3
  x = Math.max(0, Math.floor((x - margin) / 64) * 64)
  y = Math.max(0, Math.floor((y - margin) / 64) * 64)
  right = Math.min(w, Math.ceil((right + margin) / 64) * 64)
  bottom = Math.min(h, Math.ceil((bottom + margin) / 64) * 64)
  return { x, y, w: right - x, h: bottom - y, key }
}

const offsets = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)])
export function outline(
  p: Project,
  t: number,
  group: OutlineGroup,
  view: Matrix,
  width: number,
  height: number,
  r: number,
  interactive: boolean,
  surface: Surface,
  draw: (dest: CanvasRenderingContext2D) => void,
  high = false,
) {
  if (r <= 1e-6) return
  const roi = !interactive && region(p, t, group, view, width, height, r)
  const { x, y, w, h, key } = roi || { x: 0, y: 0, w: width, h: height, key: '' }
  if (w <= 0 || h <= 0) return
  const slot = (high ? 'float:' : cpuRaster() ? 'cpu:' : 'gpu:') + group.id
  const cached = key ? recent.get(slot) : undefined
  if (cached?.key === key) return cached
  const union = surface(0, width, height)
  draw(union)
  let src = union,
    step = 1,
    left = r,
    pad = 1
  while (left > 1e-6) {
    const d = Math.min(step, left)
    const dest = surface(pad, w, h)
    const dx = src === union ? -x : 0,
      dy = src === union ? -y : 0
    dest.drawImage(src.canvas, dx, dy)
    for (const [u, v] of offsets) dest.drawImage(src.canvas, dx + d * u, dy + d * v)
    src = dest
    left -= d
    step *= 2
    pad = 3 - pad
  }
  src.globalCompositeOperation = 'destination-out'
  src.drawImage(union.canvas, -x, -y)
  src.globalCompositeOperation = 'source-in'
  src.fillStyle = group.color
  src.fillRect(0, 0, w, h)
  const result = { x, y, w, h, key, board: src.canvas }
  if (!key || w * h > limit) return result
  recent.delete(slot)
  const board = cached?.board ?? canvas(w, h)
  if (board.width !== w) board.width = w
  if (board.height !== h) board.height = h
  const ctx = high ? floatContext(board) : board.getContext('2d', { willReadFrequently: cpuRaster() })!
  ctx.globalCompositeOperation = 'copy'
  ctx.drawImage(src.canvas, 0, 0)
  let total = w * h
  for (const entry of recent.values()) total += entry.w * entry.h
  while (recent.size && (total > limit || recent.size >= 12)) {
    const oldest = recent.keys().next().value!
    const row = recent.get(oldest)!
    total -= row.w * row.h
    row.board.width = row.board.height = 1
    recent.delete(oldest)
  }
  recent.set(slot, { ...result, board })
  return result
}
