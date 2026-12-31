const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { probeVideo, decoder, input, regular, local } = require('./media.cjs')
const { setImmediate: yieldLoop } = require('node:timers/promises')

const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
function dimensions(buf, label) {
  if (
    buf.length < 24 ||
    buf.readUInt32BE() !== 0x89504e47 ||
    buf.readUInt32BE(4) !== 0x0d0a1a0a ||
    buf.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw Error('不是有效 PNG：' + label)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
async function sequence(dir, fps) {
  if (!Number.isFinite(fps) || fps <= 0) throw Error('PNG 序列需要有效的源帧率')
  const data = await fs.readdir(dir, { withFileTypes: true })
  const names = data
    .filter((f) => f.isFile() && !f.isSymbolicLink() && /\.png$/i.test(f.name))
    .map((f) => f.name)
  names.sort((a, b) => order.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0))
  if (!names.length) throw Error('目录中没有 PNG 序列')
  const first = await fs.open(path.join(dir, names[0]), 'r')
  let bounds
  try {
    const { buffer } = await first.read(Buffer.alloc(24), 0, 24, 0)
    bounds = dimensions(buffer, names[0])
  } finally {
    await first.close()
  }
  const files = [],
    stamps = []
  let bytes = 0
  for (let i = 0; i < names.length; i += 32) {
    const subset = names.slice(i, i + 32).map((n) => path.join(dir, n))
    const stats = await Promise.all(subset.map(regular))
    for (const [j, file] of subset.entries()) {
      files.push(file)
      stamps.push(names[i + j] + ':' + stamp(stats[j]))
      bytes += Number(stats[j].size)
    }
    if (i && !(i % 256)) await yieldLoop()
  }
  return { kind: 'sequence', path: dir, fps, frames: files.length, ...bounds, files, stamps, bytes }
}

// Keep one forward decoder per active lane. Node's pipe backpressure
// stops FFmpeg between requests; a seek discards only our own child.
class VideoReader {
  constructor(meta, portable = false) {
    this.meta = meta
    this.portable = portable
    // Dense footage is often cheaper to pipe as raw RGBA. On flatter
    // animation, shipping lossless packets cuts most cross-process copies.
    // This hint chooses the transport only, never a different source sample.
    this.png = portable || meta.bytes <= (meta.frames * meta.width * meta.height) / 8
    this.index = 0
    this.chain = Promise.resolve()
  }
  read(index) {
    const result = this.chain.then(() => this.at(index))
    this.chain = result.catch(() => this.close())
    return result
  }
  close(retire = false) {
    if (retire) this.retired = true
    clearTimeout(this.idle)
    const job = this.job
    this.job = null
    this.rest = undefined
    if (job) {
      job.child.stdout.destroy()
      if (job.child.exitCode === null) job.child.kill()
    }
  }
  start(index) {
    this.close()
    this.index = index
    const { path: source, fps, codec } = this.meta
    const args = index ? ['-ss', ((index - 0.25) / fps).toFixed(9)] : []
    if (codec === 'vp9') args.push('-c:v', 'libvpx-vp9')
    if (codec === 'vp8') args.push('-c:v', 'libvpx')
    this.job = decoder([
      ...args,
      ...input(source),
      '-an',
      '-sn',
      '-dn',
      '-map',
      '0:v:0',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgba',
      '-map_metadata',
      '-1',
      ...(this.png
        ? ['-c:v', 'png', '-compression_level', this.portable ? '6' : '1', '-threads', '3', '-f', 'image2pipe']
        : ['-threads', '1', '-f', 'rawvideo']),
      'pipe:1',
    ])
    this.job.stream = this.job.child.stdout[Symbol.asyncIterator]()
  }
  async take(size) {
    const job = this.job
    let output
    for (let off = 0; off < size; ) {
      const chunk = this.rest ?? (await job.stream.next()).value
      if (!chunk) throw (await job.closed) ?? Error('视频提前结束，未读到源帧 ' + this.index)
      if (this.job !== job) throw Error('视频解码已取消')
      const n = Math.min(chunk.length, size - off)
      this.rest = n < chunk.length ? chunk.subarray(n) : undefined
      if (n === size) return chunk.subarray(0, n)
      output ??= Buffer.allocUnsafe(size)
      chunk.copy(output, off, 0, n)
      off += n
    }
    return output
  }
  async at(index) {
    clearTimeout(this.idle)
    if (stamp(await regular(this.meta.path)) !== this.meta.stamps[0])
      throw Error('视频已变化，请刷新：' + this.meta.path)
    if (this.retired) throw Error('素材会话已结束')
    if (!this.job || this.index > index || index - this.index > 10) this.start(index)
    const { width, height } = this.meta
    let result
    // A lossless PNG stream reduces pipe and renderer IPC bandwidth.
    // Parse chunk lengths, never search compressed bytes for a delimiter.
    while (this.index <= index) {
      if (!this.png) {
        const bytes = await this.take(width * height * 4)
        if (this.index === index) result = { rgba: bytes }
        this.index++
        continue
      }
      const header = await this.take(33)
      const dim = dimensions(header, '视频源帧 ' + this.index)
      if (dim.width !== width || dim.height !== height || header.readUInt32BE(8) !== 13)
        throw Error('视频帧尺寸发生变化')
      const keep = this.index === index,
        parts = [header]
      let size = 33
      for (;;) {
        const chunk = await this.take(8)
        const len = chunk.readUInt32BE()
        size += len + 12
        if (size > width * height * 5 + 65536) throw Error('视频帧数据长度异常')
        const bytes = await this.take(len + 4)
        const type = chunk.readUInt32BE(4)
        // Encoded RGBA is already in the output colour space. Keep
        // only IDAT/IEND; never copy private file metadata into an asset.
        if (keep && (type === 0x49444154 || type === 0x49454e44)) parts.push(chunk, bytes)
        if (type === 0x49454e44) break
      }
      if (keep) result = { png: Buffer.concat(parts) }
      this.index++
    }
    this.idle = setTimeout(() => this.close(), 1500)
    return result
  }
}

class FootageStore {
  constructor() {
    this.active = new Map()
    this.paths = new Map()
  }
  stop() {
    for (const row of this.active.values()) for (const decoder of row.readers.values()) decoder.close(true)
    this.paths.clear()
    this.active.clear()
  }
  releaseLane(lane) {
    for (const row of this.active.values()) {
      row.readers.get(lane)?.close(true)
      row.readers.delete(lane)
    }
  }
  async open({ file, fps }) {
    const location = local(file)
    const s = await fs.stat(location, { bigint: true }).catch((e) => {
      if (['ENOENT', 'ENOTDIR'].includes(e.code)) throw Error('找不到素材：' + location)
      throw e
    })
    const key = s.isDirectory() ? fps + ':' + location : location
    const prior = this.paths.get(key)
    if (prior?.meta.kind === 'video' && stamp(s) === prior.meta.stamps[0]) return prior.meta
    let info
    if (s.isDirectory()) info = await sequence(location, fps)
    else {
      const q = await probeVideo(location)
      info = {
        kind: 'video',
        path: location,
        width: q.width,
        height: q.height,
        fps: q.fps,
        frames: q.frames,
        codec: q.codec,
        stamps: [q.stamp],
        bytes: Number(s.size),
      }
    }
    const last = this.paths.get(key)
    if (
      last &&
      last.meta.kind === info.kind &&
      last.meta.frames === info.frames &&
      last.meta.fps === info.fps &&
      last.meta.stamps.every((v, i) => v === info.stamps[i])
    )
      return last.meta
    if (
      !info.width ||
      !info.height ||
      info.width > 32767 ||
      info.height > 32767 ||
      info.width * info.height > 67108864
    )
      throw Error('源帧超出单帧解码范围，请将素材分块')
    const { files, ...meta } = info
    meta.token = randomUUID()
    const row = { files, meta, readers: new Map() }
    if (last) {
      // Old requests will fail explicitly instead of mixing revisions.
      this.active.delete(last.meta.token)
      for (const reader of last.readers.values()) reader.close(true)
    }
    this.paths.set(key, row)
    this.active.set(meta.token, row)
    return meta
  }
  async frame(token, index, lane = 0, portable = false) {
    const row = this.active.get(token)
    if (!row) throw Error('素材已经变化，请重新检查或出片')
    const { meta } = row
    if (!Number.isSafeInteger(index) || index < 0 || index >= meta.frames) throw Error('素材源帧超界')
    if (meta.kind === 'sequence') {
      const file = row.files[index],
        expected = meta.stamps[index]
      const before = await regular(file)
      if (path.basename(file) + ':' + stamp(before) !== expected) throw Error('素材已变化，请刷新：' + file)
      const data = await fs.readFile(file)
      const dim = dimensions(data, file)
      if (dim.width !== meta.width || dim.height !== meta.height) throw Error('序列各帧尺寸必须相同：' + file)
      if (stamp(before) !== stamp(await regular(file))) throw Error('读取期间素材已变化：' + file)
      return { png: data }
    }
    const key = portable ? 'archive' : lane
    if (!row.readers.has(key)) row.readers.set(key, new VideoReader(meta, portable))
    return row.readers.get(key).read(index)
  }
}
module.exports = { FootageStore }
