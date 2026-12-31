import { type Matrix, point } from '../motion'
import { cpuRaster } from '../deform'
import { isFloat } from '../precision'
import { type Filter } from './frame-fx'
import { accelerate, releaseGPU } from './post-gpu'

export type Pass =
  | { type: 'split'; dx: number; dy: number }
  | { type: 'tear'; shifts: Int32Array }
  | { type: 'glow'; radius: number; threshold: number; strength: number }
  | { type: 'zoom'; x: number; y: number; strength: number; samples: number }

function mix32(x: number) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return (x ^ (x >>> 16)) >>> 0
}
// Band IDs are in stage space. A cropped preview and all output tiles
// therefore consume the same field, regardless of order or worker count.
export function bands(
  seed: number,
  frame: number,
  density: number,
  amp: number,
  band: number,
  top: number,
  height: number,
) {
  const offsets = new Int32Array(height)
  const base = mix32((seed | 0) ^ Math.imul(frame + 1, 0x9e3779b1))
  let prior = NaN,
    dx = 0
  for (let y = 0; y < height; y++) {
    const id = Math.floor((y + 0.5 - top) / band)
    if (id !== prior) {
      const hash = mix32(base ^ Math.imul(id, 0x85ebca6b))
      dx = hash < density * 4294967296 ? Math.round(amp * (mix32(hash ^ 0xc2b2ae35) / 2147483648 - 1)) : 0
      prior = id
    }
    offsets[y] = dx
  }
  return offsets
}
export function devicePass(f: Filter, m: Matrix, h: number): Pass {
  const sx = Math.hypot(m[0], m[1]),
    sy = Math.hypot(m[2], m[3])
  switch (f.type) {
    case 'split': {
      const a = (f.angle * Math.PI) / 180
      return {
        type: f.type,
        dx: Math.round(f.distance * Math.cos(a) * sx),
        dy: Math.round(f.distance * Math.sin(a) * sy),
      }
    }
    case 'tear':
      return {
        type: f.type,
        shifts: bands(
          f.seed,
          f.frame,
          f.density,
          f.amplitude * sx,
          Math.max(0.0001, f.bandHeight * sy),
          m[5],
          h,
        ),
      }
    case 'zoom':
      return { type: f.type, ...point(m, f.centerX, f.centerY), samples: f.samples, strength: f.strength }
    case 'glow':
      return { ...f, radius: Math.ceil((f.radius * Math.max(sx, sy)) / 2) }
  }
}
// Sliding sums give the same finite separable kernel as four box passes
// in the shader. Runtime is independent of blur radius.
function blur(input: Float32Array, out: Float32Array, w: number, h: number, vertical: boolean, r: number) {
  const lines = vertical ? w : h,
    n = vertical ? h : w,
    stride = vertical ? 4 * w : 4
  const factor = 1 / (2 * r + 1)
  for (let line = 0; line < lines; line++) {
    const first = vertical ? 4 * line : 4 * line * w
    let red = 0,
      green = 0,
      blue = 0,
      alpha = 0
    for (let j = 0, k = first; j < Math.min(r, n); j++, k += stride) {
      red += input[k]
      green += input[k + 1]
      blue += input[k + 2]
      alpha += input[k + 3]
    }
    for (let j = 0, k = first; j < n; j++, k += stride) {
      if (j + r < n) {
        const b = k + r * stride
        red += input[b]
        green += input[b + 1]
        blue += input[b + 2]
        alpha += input[b + 3]
      }
      if (j > r) {
        const a = k - (r + 1) * stride
        red -= input[a]
        green -= input[a + 1]
        blue -= input[a + 2]
        alpha -= input[a + 3]
      }
      out[k] = red * factor
      out[k + 1] = green * factor
      out[k + 2] = blue * factor
      out[k + 3] = alpha * factor
    }
  }
}
export function filterRGBA(src: Float32Array, out: Float32Array, w: number, h: number, pass: Pass) {
  switch (pass.type) {
    case 'split': {
      const { dx, dy } = pass
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i += 4) {
          const r = x - dx >= 0 && x - dx < w && y - dy >= 0 && y - dy < h ? i - 4 * (dx + dy * w) : -1
          const b = x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h ? i + 4 * (dx + dy * w) : -1
          out[i] = r < 0 ? 0 : src[r]
          out[i + 1] = src[i + 1]
          out[i + 2] = b < 0 ? 0 : src[b + 2]
          out[i + 3] = Math.max(src[i + 3], r < 0 ? 0 : src[r + 3], b < 0 ? 0 : src[b + 3])
        }
      break
    }
    case 'tear': {
      out.fill(0)
      for (let y = 0; y < h; y++) {
        const dx = pass.shifts[y]
        if (Math.abs(dx) >= w) continue
        out.set(
          src.subarray(4 * (y * w + Math.max(0, -dx)), 4 * (y * w + w - Math.max(0, dx))),
          4 * (y * w + Math.max(0, dx)),
        )
      }
      break
    }
    case 'glow': {
      const { threshold, strength, radius } = pass
      for (let i = 0; i < src.length; i += 4) {
        const a = src[i + 3],
          peak = Math.max(src[i], src[i + 1], src[i + 2])
        const k = !a
          ? 0
          : threshold >= 1
            ? Number(peak >= a - 1e-6)
            : Math.max(0, (peak / a - threshold) / (1 - threshold))
        out[i] = src[i] * k
        out[i + 1] = src[i + 1] * k
        out[i + 2] = src[i + 2] * k
        out[i + 3] = a * k
      }
      if (radius) {
        const scratch = new Float32Array(src.length)
        for (const v of [false, true]) {
          blur(out, scratch, w, h, v, radius)
          blur(scratch, out, w, h, v, radius)
        }
      }
      for (let i = 0; i < src.length; i++) out[i] = Math.min(1, Math.max(0, src[i] + out[i] * strength))
      break
    }
    case 'zoom': {
      const { x: cx, y: cy, strength, samples } = pass
      const k = strength / (samples - 1)
      // Radial integration in associated colour. Coordinates refer to texel centres.
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i += 4) {
          const dx = (cx - 0.5 - x) * k,
            dy = (cy - 0.5 - y) * k
          let r = src[i],
            g = src[i + 1],
            b = src[i + 2],
            a = src[i + 3]
          for (let j = 1; j < samples; j++) {
            const px = Math.min(w - 1, Math.max(0, x + dx * j)),
              py = Math.min(h - 1, Math.max(0, y + dy * j))
            const X = px | 0,
              Y = py | 0,
              u = px - X,
              v = py - Y,
              i0 = (Y * w + X) * 4,
              i1 = i0 + (X < w - 1 ? 4 : 0),
              i2 = i0 + (Y < h - 1 ? w * 4 : 0),
              i3 = i2 + i1 - i0
            const t0 = (1 - u) * (1 - v),
              t1 = u * (1 - v),
              t2 = (1 - u) * v,
              t3 = u * v
            r += src[i0] * t0 + src[i1] * t1 + src[i2] * t2 + src[i3] * t3
            g += src[i0 + 1] * t0 + src[i1 + 1] * t1 + src[i2 + 1] * t2 + src[i3 + 1] * t3
            b += src[i0 + 2] * t0 + src[i1 + 2] * t1 + src[i2 + 2] * t2 + src[i3 + 2] * t3
            a += src[i0 + 3] * t0 + src[i1 + 3] * t1 + src[i2 + 3] * t2 + src[i3 + 3] * t3
          }
          out[i] = r / samples
          out[i + 1] = g / samples
          out[i + 2] = b / samples
          out[i + 3] = a / samples
        }
      break
    }
  }
}
export function processFilters(ctx: CanvasRenderingContext2D, ops: Filter[], plane: Matrix) {
  const { width: w, height: h } = ctx.canvas
  const passes = ops.map((f) => devicePass(f, plane, h))
  const high = isFloat(ctx)
  if (!high && !cpuRaster() && accelerate(ctx, passes)) return 'gpu'
  const data = ctx.getImageData(0, 0, w, h, high ? { pixelFormat: 'rgba-float16' } : {})
  if (high && data.data.BYTES_PER_ELEMENT !== 2) throw Error('无法精确保留特效颜色，请换用支持浮点读回的桌面版')
  const pixels = data.data,
    n = pixels.length,
    unit = high ? 1 : 255
  let src = new Float32Array(n),
    out = new Float32Array(n)
  for (let i = 0; i < n; i += 4) {
    const a = pixels[i + 3] / unit
    const factor = a / unit
    src[i] = pixels[i] * factor
    src[i + 1] = pixels[i + 1] * factor
    src[i + 2] = pixels[i + 2] * factor
    src[i + 3] = a
  }
  for (const pass of passes) {
    filterRGBA(src, out, w, h, pass)
    const temp = src
    src = out
    out = temp
  }
  for (let i = 0; i < n; i += 4) {
    const a = src[i + 3],
      scale = a > 0 ? unit / a : 0
    pixels[i] = src[i] * scale
    pixels[i + 1] = src[i + 1] * scale
    pixels[i + 2] = src[i + 2] * scale
    pixels[i + 3] = a * unit
  }
  ctx.putImageData(data, 0, 0)
  return 'cpu'
}
export { releaseGPU }
