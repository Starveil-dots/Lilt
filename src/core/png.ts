import { Zlib } from 'fflate'
import { canvas } from './images'
import { sizeCanvas } from './deform'
import { floatContext, readPixels } from './precision'

export type Sink = (bytes: Uint8Array) => Promise<void>
export type Pixels = { x: number; y: number; w: number; h: number; sample: number }
type Paint = (ctx: CanvasRenderingContext2D, p: Pixels) => void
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
  const guard = side < width || band < height ? Math.max(margin, bleed) : margin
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
  let tick = performance.now()
  for (let y = 0; y < height; y += band) {
    const h = Math.min(band, height - y)
    const data = new Uint8Array(row * h)
    for (let x = 0; x < width; x += side) {
      const w = Math.min(side, width - x)
      // Render through (not just up to) internal tile edges. Large clipped
      // paths can otherwise lose one alpha step at a viewport boundary.
      sizeCanvas(target, (w + guard * 2) * sample, (h + guard * 2) * sample)
      ctx.clearRect(0, 0, target.width, target.height)
      paint(ctx, { x: x - guard, y: y - guard, w: w + guard * 2, h: h + guard * 2, sample })
      // For an 8-bit output at native scale, readback is the final conversion.
      const pixels = readPixels(
        ctx,
        guard * sample,
        guard * sample,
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
