import type { Quad, Panel } from './panel-data'
import { type Matrix, point } from '../motion'
import { canvas } from '../images'
import { isFloat, floatContext } from '../precision'
import { verifyPlane } from '../production/frame-fx'
import { accelerate } from '../production/post-gpu'
import { cpuRaster, sizeCanvas } from '../deform'

// A single projective map for the whole sheet. No diagonal or triangle mesh.
// Column-major inverse maps device pixels into normalized source coordinates.
export function inverseQuad(q: Quad) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q
  const u = x1 - x2,
    v = x3 - x2,
    w = y1 - y2,
    t = y3 - y2
  const dx = x0 - x1 + x2 - x3,
    dy = y0 - y1 + y2 - y3
  const denom = u * t - v * w
  const g = (dx * t - dy * v) / denom,
    h = (u * dy - w * dx) / denom
  const a = x1 * (1 + g) - x0,
    b = x3 * (1 + h) - x0,
    c = x0
  const d = y1 * (1 + g) - y0,
    e = y3 * (1 + h) - y0,
    f = y0
  const det = a * (e - f * h) + b * (f * g - d) + c * (d * h - e * g)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) throw Error('分窗透视矩阵不可逆')
  return [
    e - f * h,
    f * g - d,
    d * h - e * g,
    c * h - b,
    a - c * g,
    b * g - a * h,
    b * f - c * e,
    c * d - a * f,
    a * e - b * d,
  ].map((n) => n / det)
}
const surfaces: HTMLCanvasElement[] = []
function surface(index: number, width: number, height: number, high: boolean) {
  const board = (surfaces[2 * index + Number(high)] ??= canvas(1, 1))
  sizeCanvas(board, width, height)
  const c = high ? floatContext(board) : board.getContext('2d', { willReadFrequently: cpuRaster() })!
  c.resetTransform()
  c.clearRect(0, 0, width, height)
  return c
}
export function drawQuad(
  c: CanvasRenderingContext2D,
  quad: Quad,
  r: Panel['rect'],
  m: Matrix,
  draw: (ctx: CanvasRenderingContext2D, m: Matrix) => void,
) {
  const q = quad.map(([u, v]) => {
    const { x, y } = point(m, u, v)
    return [x, y]
  }) as Quad
  const xs = q.map((p) => p[0]),
    ys = q.map((p) => p[1])
  const l = Math.max(0, Math.floor(Math.min(...xs))),
    top = Math.max(0, Math.floor(Math.min(...ys)))
  const right = Math.min(c.canvas.width, Math.ceil(Math.max(...xs))),
    bottom = Math.min(c.canvas.height, Math.ceil(Math.max(...ys)))
  if (right <= l || bottom <= top) return
  const side = (i: number, j: number) => Math.hypot(q[i][0] - q[j][0], q[i][1] - q[j][1])
  const w = Math.max(1, Math.ceil(Math.max(side(0, 1), side(2, 3)) - 1e-8))
  const h = Math.max(1, Math.ceil(Math.max(side(1, 2), side(3, 0)) - 1e-8))
  verifyPlane(w, h, 1)
  const high = isFloat(c),
    src = surface(0, w, h, high)
  draw(src, [w / r.w, 0, 0, h / r.h, (-r.x * w) / r.w, (-r.y * h) / r.h])
  const k = inverseQuad(q)
  c.save()
  c.resetTransform()
  c.beginPath()
  c.moveTo(...q[0])
  for (const p of q.slice(1)) c.lineTo(...p)
  c.closePath()
  c.clip()
  if (!high && !cpuRaster() && accelerate(c, [], { source: src.canvas, matrix: k })) {
    c.restore()
    return
  }
  const options: ImageDataSettings = high ? { pixelFormat: 'rgba-float16' } : {}
  const pixels = src.getImageData(0, 0, w, h, options).data
  const s = surface(1, right - l, bottom - top, high)
  const data = s.getImageData(0, 0, right - l, bottom - top, options)
  const target = data.data
  for (let y = top, i = 0; y < bottom; y++) {
    const ax = k[3] * (y + 0.5) + k[6],
      ay = k[4] * (y + 0.5) + k[7],
      az = k[5] * (y + 0.5) + k[8]
    for (let x = l; x < right; x++, i += 4) {
      const z = az + k[2] * (x + 0.5)
      const u = Math.max(0, Math.min(w - 1, (w * (ax + k[0] * (x + 0.5))) / z - 0.5)),
        v = Math.max(0, Math.min(h - 1, (h * (ay + k[1] * (x + 0.5))) / z - 0.5))
      const x0 = Math.floor(u),
        y0 = Math.floor(v)
      const a = u - x0,
        b = v - y0
      const i0 = (x0 + y0 * w) * 4,
        i1 = i0 + Number(x0 < w - 1) * 4,
        i2 = i0 + Number(y0 < h - 1) * w * 4,
        i3 = i2 + i1 - i0
      const q0 = (1 - a) * (1 - b) * pixels[i0 + 3],
        q1 = a * (1 - b) * pixels[i1 + 3],
        q2 = (1 - a) * b * pixels[i2 + 3],
        q3 = a * b * pixels[i3 + 3]
      const alpha = q0 + q1 + q2 + q3
      if (!alpha) continue
      target[i + 3] = alpha
      for (let j = 0; j < 3; j++)
        target[i + j] =
          (q0 * pixels[i0 + j] + q1 * pixels[i1 + j] + q2 * pixels[i2 + j] + q3 * pixels[i3 + j]) / alpha
    }
  }
  s.putImageData(data, 0, 0)
  c.drawImage(s.canvas, l, top)
  c.restore()
}
export function releaseQuad() {
  for (const b of surfaces) if (b && b.width * b.height > 4096 * 2160) b.width = b.height = 1
}
