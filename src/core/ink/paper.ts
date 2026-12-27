import type { PanelFrame } from '../production/panel-state'
import { type Matrix, mul, inverse, point } from '../motion'
import { canvas } from '../images'
import { isFloat, floatContext } from '../precision'
import { sizeCanvas } from '../deform'

// A developable sheet, parameterised in material coordinates. The pivot
// belongs to the sheet, not the current picture. Back artwork reads normally
// when turned right over, even when the grip isn't at the centre.
export function fold(turn: number, curl: number, [ax, ay]: [number, number]) {
  const reach = Math.cos(Math.PI * turn)
  const bow = Math.sin(Math.PI * turn)
  const reverse = reach < 0
  const bend = curl * 0.43
  const x = (u: number) => ax + reach * (u - ax) * (1 + bend * (u + ax - 1))
  function local(pos: number) {
    // invert u + bend*u*(u-1) without cancellation near the flat pose
    const n = (pos - ax) / reach + ax * (1 + bend * (ax - 1))
    const u = (2 * n) / (1 - bend + Math.sqrt(Math.max(0, (1 - bend) ** 2 + 4 * bend * n)))
    const scale = 1 + 0.12 * bow * (u - ax)
    const rise = curl * 0.2 * (u * u - ax * ax) + 0.13 * bow * (u - ax)
    return { u: reverse ? 1 - u : u, scale, top: ay * (1 - scale) + rise }
  }
  return { left: Math.min(x(0), x(1)), right: Math.max(x(0), x(1)), local }
}
const boards: HTMLCanvasElement[] = []
function surface(n: number, w: number, h: number, high: boolean) {
  const board = (boards[n + Number(high) * 2] ??= canvas(1, 1))
  sizeCanvas(board, w, h)
  const ctx = high ? floatContext(board) : board.getContext('2d')!
  ctx.resetTransform()
  ctx.clearRect(0, 0, w, h)
  return ctx
}
export function drawPaper(
  ctx: CanvasRenderingContext2D,
  pane: PanelFrame,
  m: Matrix,
  paint: (ctx: CanvasRenderingContext2D, m: Matrix) => void,
) {
  const {
    turn,
    curl,
    definition: { rect: r, paper },
  } = pane
  const anchor = paper!.anchor
  if (!curl && (turn === 0 || Math.abs(turn) === 1)) {
    paint(ctx, turn === 0 ? m : mul(m, [1, 0, 0, 1, (2 * anchor[0] - 1) * r.w, 0]))
    return
  }
  const { left, right, local } = fold(turn, curl, anchor)
  const sx = Math.hypot(m[0], m[1]),
    sy = Math.hypot(m[2], m[3])
  const w = Math.max(1, Math.ceil(r.w * (right - left) * sx)),
    h = Math.max(1, Math.ceil(r.h * sy))
  // Small type should survive the additional resampling when a page is bent.
  const density = w * h <= 900000 ? 2 : 1
  const at = (i: number) => local(left + ((right - left) * i) / w)
  const mat = mul(m, [(r.w * (right - left)) / w, 0, 0, r.h / h, r.x + r.w * left, r.y])
  const back = inverse(mat)
  const W = ctx.canvas.width,
    H = ctx.canvas.height
  const corners = [
    [0, 0],
    [0, H],
    [W, 0],
    [W, H],
  ].map(([x, y]) => point(back, x, y))
  const xs = corners.map((p) => p.x),
    ys = corners.map((p) => p.y)
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 2),
    x1 = Math.min(w, Math.ceil(Math.max(...xs)) + 2)
  const y0 = Math.max(Math.floor(-0.46 * h), Math.floor(Math.min(...ys)) - 2)
  const y1 = Math.min(Math.ceil(1.46 * h), Math.ceil(Math.max(...ys)) + 2)
  const high = isFloat(ctx)
  // Warp already-composited artwork, including masks and type, exactly once.
  // Contiguous device columns avoid antialiasing lines between narrow strips.
  ctx.setTransform(...mat)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  for (let x = x0; x < x1; x += 1536) {
    const a = Math.max(0, x - 3),
      b = Math.min(w, x + 1539),
      cols = Array.from({ length: b - a + 1 }, (_, i) => at(a + i))
    const lo = Math.max(0, Math.floor(cols[0].u * w) - 3),
      hi = Math.min(w, Math.ceil(cols.at(-1)!.u * w) + 3)
    if (hi <= lo) continue
    for (let y = y0; y < y1; y += 1536) {
      const top = y - 3,
        bottom = Math.min(y + 1536, y1) + 3
      let from = h,
        to = 0
      for (const col of cols) {
        from = Math.min(from, Math.floor((top - col.top * h) / col.scale) - 3)
        to = Math.max(to, Math.ceil((bottom - col.top * h) / col.scale) + 3)
      }
      from = Math.max(0, from)
      to = Math.min(h, to)
      if (to <= from) continue
      const src = surface(0, (hi - lo) * density, (to - from) * density, high)
      paint(
        src,
        mul(
          [density, 0, 0, density, 0, 0],
          [w / r.w, 0, 0, h / r.h, -lo - (r.x * w) / r.w, -from - (r.y * h) / r.h],
        ),
      )
      const out = surface(1, b - a, bottom - top, high)
      out.imageSmoothingEnabled = true
      out.imageSmoothingQuality = 'high'
      for (let i = 0; i < b - a; i++) {
        const pos = at(a + i + 0.5)
        out.drawImage(
          src.canvas,
          (cols[i].u * w - lo) * density,
          0,
          (cols[i + 1].u - cols[i].u) * w * density,
          (to - from) * density,
          i,
          pos.top * h + from * pos.scale - top,
          1,
          (to - from) * pos.scale,
        )
      }
      const width = Math.min(x1 - x, 1536),
        height = Math.min(y1 - y, 1536)
      ctx.drawImage(out.canvas, x - a, y - top, width, height, x, y, width, height)
    }
  }
}
