import { Zlib } from 'fflate'
import { canvas } from './images'
import { sizeCanvas } from './deform'
import { floatContext, readPixels } from './precision'
import { verifyPlane } from './production/frame-fx'

export type Sink = (bytes: Uint8Array) => Promise<void>
export type Pixels = { x: number; y: number; w: number; h: number; sample: number }
type Paint = (ctx: CanvasRenderingContext2D, p: Pixels) => void | Promise<void>
type Report = (progress: number) => void
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})
const put32 = (d: Uint8Array, offset: number, x: number) => new DataView(d.buffer).setUint32(offset, x)
function chunk(type: string, data = new Uint8Array(0) as Uint8Array) {
  const packet = new Uint8Array(data.length + 12)
  put32(packet, 0, data.length)
  for (let i = 0; i < 4; i++) packet[i + 4] = type.charCodeAt(i)
  packet.set(data, 8)
  let crc = -1
  for (let i = 4; i < packet.length - 4; i++) crc = crcTable[(crc ^ packet[i]) & 255] ^ (crc >>> 8)
  put32(packet, packet.length - 4, (crc ^ -1) >>> 0)
  return packet
}
function header(w: number, h: number, depth: 8 | 16) {
  const a = new Uint8Array(13)
  put32(a, 0, w)
  put32(a, 4, h)
  a[8] = depth
  a[9] = 6
  return chunk('IHDR', a)
}
type Raw = ArrayLike<number> & { BYTES_PER_ELEMENT: number }
// Unroll the common 2× byte case. Four opaque samples need only
// integer sums; keep the original multiply-then-round order for
// partial coverage, including half-byte ties.
function resolve2x(
  buf: Uint8Array,
  stride: number,
  left: number,
  src: Raw,
  w: number,
  h: number,
  prefix: number,
) {
  const row = w * 8
  for (let y = 0; y < h; y++) {
    let j = prefix + stride * y + 4 * left
    for (let x = 0, i = y * row * 2; x < w; x++, i += 8, j += 4) {
      const k = i + row
      const a = src[i + 3],
        b = src[i + 7],
        c = src[k + 3],
        d = src[k + 7],
        sum = a + b + c + d
      if (sum === 1020) {
        buf[j] = (src[i] + src[i + 4] + src[k] + src[k + 4] + 2) >>> 2
        buf[j + 1] = (src[i + 1] + src[i + 5] + src[k + 1] + src[k + 5] + 2) >>> 2
        buf[j + 2] = (src[i + 2] + src[i + 6] + src[k + 2] + src[k + 6] + 2) >>> 2
        buf[j + 3] = 255
      } else if (sum) {
        const s = 1 / sum
        buf[j] = Math.round((src[i] * a + src[i + 4] * b + src[k] * c + src[k + 4] * d) * s)
        buf[j + 1] = Math.round((src[i + 1] * a + src[i + 5] * b + src[k + 1] * c + src[k + 5] * d) * s)
        buf[j + 2] = Math.round((src[i + 2] * a + src[i + 6] * b + src[k + 2] * c + src[k + 6] * d) * s)
        buf[j + 3] = (sum + 2) >>> 2
      }
    }
  }
}
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1
function resolve4x(
  buf: Uint8Array,
  stride: number,
  left: number,
  src: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  prefix: number,
) {
  const words = new Uint32Array(src.buffer, src.byteOffset, w * h * 16)
  const row = w * 4,
    mask = 0x00ff00ff
  for (let y = 0; y < h; y++) {
    let pos = prefix + y * stride + 4 * left
    for (let x = 0, start = y * row * 4; x < w; x++, start += 4, pos += 4) {
      // 16 samples sum to at most 4080 per channel, so separated
      // byte pairs are independent even under full white coverage.
      let rb = 0,
        ga = 0
      for (let j = 0, i = start; j < 4; j++, i += row) {
        const a = words[i],
          b = words[i + 1],
          c = words[i + 2],
          d = words[i + 3]
        rb += (a & mask) + (b & mask) + (c & mask) + (d & mask)
        ga += ((a >>> 8) & mask) + ((b >>> 8) & mask) + ((c >>> 8) & mask) + ((d >>> 8) & mask)
      }
      const alpha = ga >>> 16
      if (alpha === 4080) {
        buf[pos] = (rb + 8) >>> 4
        buf[pos + 1] = (ga + 8) >>> 4
        buf[pos + 2] = (rb + (8 << 16)) >>> 20
        buf[pos + 3] = 255
      } else if (alpha) {
        let r = 0,
          g = 0,
          b = 0
        for (let j = 0; j < 4; j++) {
          const index = start + j * row
          for (let i = index; i < index + 4; i++) {
            const v = words[i],
              a = v >>> 24
            r += (v & 255) * a
            g += ((v >>> 8) & 255) * a
            b += ((v >>> 16) & 255) * a
          }
        }
        const factor = 1 / alpha
        buf[pos] = Math.round(r * factor)
        buf[pos + 1] = Math.round(g * factor)
        buf[pos + 2] = Math.round(b * factor)
        buf[pos + 3] = (alpha + 8) >>> 4
      }
    }
  }
}
export function resolvePixels(
  buf: Uint8Array,
  stride: number,
  left: number,
  src: Raw,
  w: number,
  h: number,
  aa: number,
  depth: 8 | 16,
  prefix = 1,
) {
  const k = depth === 16 ? 2 : 1,
    bpp = k * 4,
    full = k === 1 ? 255 : 65535,
    base = src.BYTES_PER_ELEMENT === 1 ? 255 : 1
  if (aa === 1 && k === 1 && base === 255) {
    const data = src as Uint8ClampedArray
    for (let y = 0; y < h; y++)
      buf.set(data.subarray(y * w * 4, (y + 1) * w * 4), stride * y + prefix + left * bpp)
    return
  }
  if (aa === 2 && depth === 8 && base === 255) return resolve2x(buf, stride, left, src, w, h, prefix)
  if (
    aa === 4 &&
    depth === 8 &&
    littleEndian &&
    (src instanceof Uint8ClampedArray || src instanceof Uint8Array) &&
    !(src.byteOffset & 3)
  )
    return resolve4x(buf, stride, left, src, w, h, prefix)
  // Average premultiplied colour, then unassociate. Transparent edges retain
  // colour, rather than introducing a dark fringe when used in a game engine.
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let a = 0,
        r = 0,
        g = 0,
        b = 0
      const start = (y * w * aa + x) * aa * 4
      for (let j = 0; j < aa; j++)
        for (let i = 0; i < aa; i++) {
          const pos = start + (j * w * aa + i) * 4,
            alpha = src[pos + 3]
          r += src[pos] * alpha
          g += src[pos + 1] * alpha
          b += src[pos + 2] * alpha
          a += alpha
        }
      const offset = y * stride + prefix + (left + x) * bpp
      if (a === 0) continue
      const factor = full / base / a
      const R = Math.min(full, Math.max(0, Math.round(r * factor))),
        G = Math.min(full, Math.max(0, Math.round(g * factor)))
      const B = Math.min(full, Math.max(0, Math.round(b * factor))),
        A = Math.min(full, Math.max(0, Math.round((a * full) / base / aa / aa)))
      if (k === 1) {
        buf[offset] = R
        buf[offset + 1] = G
        buf[offset + 2] = B
        buf[offset + 3] = A
      } else {
        buf[offset] = R >>> 8
        buf[offset + 1] = R
        buf[offset + 2] = G >>> 8
        buf[offset + 3] = G
        buf[offset + 4] = B >>> 8
        buf[offset + 5] = B
        buf[offset + 6] = A >>> 8
        buf[offset + 7] = A
      }
    }
}
// An ordinary scheduler.yield continuation outranks Electron's timers and
// pipe messages. Queue a *new* task behind input and cancellation instead.
export const waitFrame = (): Promise<void> =>
  globalThis.scheduler?.postTask?.(() => {}, { priority: 'background' }) ??
  new Promise<void>((resolve) => setTimeout(resolve, 0))

// Stills and high-precision video use identical sampling origins and guards.
// A native HD frame fits the usual sample budget without a tile boundary;
// larger frames stay bounded even when several shots render concurrently.
export function tilePlan(width: number, height: number, sample: number, high: boolean) {
  const side = Math.floor(1664 / sample)
  const rows = Math.floor((16 * 1024 * 1024) / (width * (high ? 8 : 4) + 1))
  if (high && width * height <= side * side && height <= rows && Math.max(width, height) * sample <= 4096)
    return { side: width, band: height, guard: 0 }
  return { side, band: Math.max(1, Math.min(side, rows)), guard: 2 }
}

// Internal edges need neighbouring pixels. At the actual stage boundary,
// however, a chain of effects must not read a pixel displaced out of the
// picture by the preceding effect and then pull it back in.
export function windowFor(
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  guard: number,
  bounded: boolean,
) {
  const left = bounded ? Math.min(x, guard) : guard,
    top = bounded ? Math.min(y, guard) : guard
  const right = bounded ? Math.min(width - x - w, guard) : guard,
    bottom = bounded ? Math.min(height - y - h, guard) : guard
  return { x: x - left, y: y - top, w: w + left + right, h: h + top + bottom, left, top }
}
/** A bounded-height strip keeps memory proportional to row width, not area. */
export async function encodePNG(
  width: number,
  height: number,
  depth: 8 | 16,
  sample: number,
  paint: Paint,
  write: Sink,
  progress: Report,
  high = false,
  bleed = 0,
  whole = false,
  bounded = false,
) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 0x7fffffff ||
    height > 0x7fffffff
  )
    throw Error('PNG 宽高必须为 1 到 2147483647 的整数')
  if (![1, 2, 4].includes(sample)) throw Error('超采样倍率无效')
  high ||= depth === 16
  const bpp = depth / 2,
    row = width * bpp + 1
  const { side, band, guard: margin } = tilePlan(width, height, sample, high)
  const guard = whole ? 0 : side < width || band < height ? Math.max(margin, bleed) : margin
  if (whole) verifyPlane(width, height, sample)
  if ((Math.min(side, width) + 2 * guard) * sample > 32767)
    throw Error('模糊半径超出分块画布，请缩小半径或输出倍率')
  const target = canvas(1, 1)
  const ctx = high ? floatContext(target) : target.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('无法创建导出缓冲区')
  const packets: Uint8Array[] = []
  const stream = new Zlib({ level: 4 }, (out) => {
    if (out.length) packets.push(chunk('IDAT', out))
  })
  await write(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
  await write(header(width, height, depth))
  await write(chunk('sRGB', Uint8Array.of(0)))
  if (whole) {
    sizeCanvas(target, width * sample, height * sample)
    await paint(ctx, { x: 0, y: 0, w: width, h: height, sample })
  }
  let tick = performance.now()
  for (let y = 0; y < height; y += band) {
    const h = Math.min(band, height - y)
    const data = new Uint8Array(row * h)
    for (let x = 0; x < width; x += side) {
      const w = Math.min(side, width - x)
      const region = windowFor(width, height, x, y, w, h, guard, bounded)
      // Render through (not just up to) internal tile edges. Large clipped
      // paths can otherwise lose one alpha step at a viewport boundary.
      if (!whole) {
        sizeCanvas(target, region.w * sample, region.h * sample)
        ctx.clearRect(0, 0, target.width, target.height)
        await paint(ctx, { ...region, sample })
      }
      // For an 8-bit output at native scale, readback is the final conversion.
      const pixels = readPixels(
        ctx,
        (whole ? x : region.left) * sample,
        (whole ? y : region.top) * sample,
        w * sample,
        h * sample,
        high && (depth === 16 || sample > 1),
      )
      resolvePixels(data, row, x, pixels, w, h, sample, depth)
      if (performance.now() - tick > 50) {
        progress((y + (h * (x + w)) / width) / height)
        await waitFrame()
        tick = performance.now()
      }
    }
    // PNG Sub filter, right-to-left so that the previous pixel is still raw.
    for (let off = 0; off < data.length; off += row) {
      data[off] = 1
      for (let j = off + row - 1; j > off + bpp; j--) data[j] -= data[j - bpp]
    }
    stream.push(data, y + h === height)
    for (const bytes of packets) await write(bytes)
    packets.length = 0
    progress((y + h) / height)
  }
  await write(chunk('IEND'))
  target.width = target.height = 1
}
