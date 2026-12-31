const path = require('node:path')
const fs = require('node:fs/promises')
const { spawn, execFile } = require('node:child_process')
const { app } = require('electron')
const { FilmHelper } = require('./film-pool.cjs')
const { promisify } = require('node:util')
const run = promisify(execFile)
const defaults = require('./video-defaults.json')
function preferences(s) {
  if (
    !s ||
    !['auto', 'gpu', 'cpu'].includes(s.mode) ||
    !Number.isInteger(s.jobs) ||
    s.jobs < 1 ||
    s.jobs > 8 ||
    !Number.isInteger(s.quality) ||
    s.quality < 8 ||
    s.quality > 36
  )
    throw Error('渲染设置无效')
  return { mode: s.mode, jobs: s.jobs, quality: s.quality }
}
async function renderer() {
  const features = app.getGPUFeatureStatus()
  const info = await app.getGPUInfo('complete')
  return {
    canvas: features['2d_canvas']?.startsWith('enabled') ?? false,
    hardware: features.video_encode === 'enabled',
    adapter: info.auxAttributes?.glRenderer ?? info.gpuDevice?.find((d) => d.active)?.deviceString ?? 'GPU',
  }
}
const tested = new Map()
async function nvenc(size) {
  // The encoder can accept the default test picture but reject small
  // sprites or very large plates. Probe only unusual sizes individually.
  const w = size?.w ?? 320,
    h = size?.h ?? 240
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 2 || h < 2 || w > 4096 || h > 4096)
    return false
  const key = w + 'x' + h
  if (!tested.has(key)) {
    if (tested.size > 32) tested.delete(tested.keys().next().value)
    tested.set(
      key,
      run(
        ffmpeg,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=s=' + key + ':r=24',
          '-frames:v',
          '2',
          '-c:v',
          'h264_nvenc',
          '-f',
          'null',
          '-',
        ],
        { windowsHide: true, timeout: 12000 },
      ).then(
        () => true,
        () => false,
      ),
    )
  }
  return tested.get(key)
}
const { randomUUID } = require('node:crypto')
const { RenderCache } = require('./render-cache.cjs')
const { ShotHistory } = require('./shot-plan.cjs')
const { videoEncoder } = require('./video.cjs')
const { ffmpeg } = require('./assist.cjs')
const { atomic } = require('./files.cjs')
const { discard } = require('./render-temp.cjs')
function dimensions({ fps, frames, kind }) {
  if (
    !['mp4', 'mov'].includes(kind) ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    !Number.isFinite(fps) ||
    fps <= 0
  )
    throw Error('镜头编码参数无效')
}
class Movie {
  constructor(profile, progress, footage) {
    this.footage = footage
    this.progress = progress
    this.cache = new RenderCache(profile)
    this.history = new ShotHistory(this.cache)
    this.runHistory = []
    this.root = this.cache.shots
    this.preferences = path.join(profile, 'video-options.json')
    this.segments = new Map()
    this.helpers = new Map()
    this.reserved = new Map()
  }
  async settings(value) {
    if (value) {
      const result = preferences(value)
      await atomic(this.preferences, JSON.stringify(result))
      return result
    }
    try {
      return preferences(JSON.parse(await fs.readFile(this.preferences, 'utf8')))
    } catch (e) {
      if (e.code === 'ENOENT') return defaults
      throw e
    }
  }
  async start(o, identity, probe = false) {
    dimensions(o)
    await this.resetting
    await this.finishing
    if (this.file || this.child) throw Error('请先完成上一个镜头')
    if (typeof identity !== 'string') throw Error('缺少镜头缓存依据')
    await this.cache.ready()
    const { row, result } = await this.history.inspect(o, identity)
    if (probe || !row) return result
    this.ticket = undefined
    this.runHistory.push(row)
    const { key } = result
    this.cache.use(key, true)
    if (!result.hit && !this.reserved.has(key))
      this.reserved.set(key, { ...o, pathOut: path.join(this.root, key), key })
    return result
  }
  async encode({ key }, data) {
    if (!(data instanceof Uint8Array)) throw Error('镜头帧无效')
    const o = this.reserved.get(key)
    if (!o) throw Error('镜头任务不可用')
    if (!this.segments.has(key)) {
      const tmp = path.join(this.root, randomUUID() + '.tmp.' + o.kind)
      const encoder = await videoEncoder(ffmpeg, tmp, { ...o, segment: true, audio: undefined })
      if (!this.reserved.has(key)) {
        await encoder.finish(true).catch(() => {})
        await discard(tmp).catch(() => {})
        throw Error('导出已停止')
      }
      this.segments.set(key, { ...o, tmp, encoder, bytes: 0 })
    }
    const j = this.segments.get(key)
    j.bytes += data.byteLength
    await j.encoder.write(data)
  }
  async helper({ slot, key, meta }, text) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 7 || !this.reserved.has(key) || typeof text !== 'string')
      throw Error('无效渲染任务')
    if (!this.helpers.has(slot)) this.helpers.set(slot, new FilmHelper(this.cache, this.footage))
    return this.helpers.get(slot).paint(
      meta,
      text,
      (bytes) => this.encode({ key }, bytes),
      (n) => this.progress(key, n),
    )
  }
  async seal({ key, transparent, proof }) {
    const j = this.segments.get(key)
    if (!j) throw Error('镜头没有输出')
    try {
      await j.encoder.finish(false)
      if (j.format !== 'h264' && j.bytes !== j.frames * j.w * j.h * (j.format === 'rgba64be' ? 8 : 4))
        throw Error('视频像素流不完整')
      const { size } = await fs.stat(j.tmp)
      if (!size) throw Error('镜头为空')
      await fs.rename(j.tmp, j.pathOut)
      const meta = JSON.stringify({ size, frames: j.frames, fps: j.fps, transparent, proof })
      await atomic(j.pathOut + '.meta', meta)
      this.cache.track(key, j.pathOut, size + Buffer.byteLength(meta), Date.now(), true)
      await this.cache.trim()
    } finally {
      this.segments.delete(key)
      this.reserved.delete(key)
      await discard(j.tmp).catch(() => {})
    }
  }
  async assemble(o, audio) {
    dimensions(o)
    const bitrate = o.audioBitrate ?? 192
    if (!Number.isInteger(bitrate) || bitrate < 32 || bitrate > 320) throw Error('无效的 AAC 码率')
    if (!Array.isArray(o.segments) || !o.segments.length) throw Error('镜头序列为空')
    const list = o.segments
      .map(({ key, frames }) => {
        if (
          !/^[a-f0-9]{96}\.(mp4|mov)$/.test(key) ||
          !key.endsWith('.' + o.kind) ||
          !Number.isSafeInteger(frames) ||
          frames <= 0
        )
          throw Error('无效镜头缓存')
        return 'file ' + key + '\nduration ' + (frames / o.fps).toFixed(9) + '\n'
      })
      .join('')
    const prefix = path.join(this.root, randomUUID()),
      manifest = prefix + '.ffconcat',
      wav = prefix + '.wav'
    const out = prefix + '.final.' + o.kind
    this.output = out
    try {
      await fs.writeFile(manifest, list, { flag: 'wx' })
      const args = ['-hide_banner', '-loglevel', 'error', '-n', '-f', 'concat', '-safe', '1', '-i', manifest]
      if (audio) {
        if (!audio.startsWith('data:audio/wav;base64,') || !Number.isFinite(o.offset) || o.offset < 0)
          throw Error('整片声音无效')
        await fs.writeFile(wav, Buffer.from(audio.split(',')[1], 'base64'), { flag: 'wx' })
        args.push(
          '-ss',
          String(o.offset),
          '-i',
          wav,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-af',
          'apad',
          '-t',
          String(o.frames / o.fps),
        )
        args.push(...(o.kind === 'mp4' ? ['-c:a', 'aac', '-b:a', bitrate + 'k'] : ['-c:a', 'pcm_s16le']))
      } else args.push('-an')
      args.push('-c:v', 'copy')
      if (o.kind === 'mp4') {
        const dt = '(' + o.fps + '*TB)'
        args.push('-bsf:v', 'setts=ts=round(N/' + dt + '):duration=round((N+1)/' + dt + ')-round(N/' + dt + ')')
      }
      if (o.kind === 'mp4') args.push('-movflags', '+faststart')
      args.push(out)
      if (this.resetting) throw Error('已停止导出')
      await new Promise((resolve, reject) => {
        const child = (this.child = spawn(ffmpeg, args, {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        }))
        let log = ''
        child.stderr.on('data', (b) => {
          log = (log + String(b)).slice(-850)
        })
        child.on('error', reject)
        child.on('close', (code) => (code === 0 ? resolve() : reject(Error('拼接镜头失败：' + (log || code)))))
      })
      this.file = await fs.open(out, 'r')
      const size = (await this.file.stat()).size
      if (!size) throw Error('拼接的成片为空')
      const receipt = randomUUID()
      const variant = ['zh', 'en'].includes(o.language) ? o.language : 'none'
      const scope = ['film', 'shot', 'range'].includes(o.scope) ? o.scope : 'action'
      this.ticket = {
        receipt,
        slot: [o.kind, variant, scope].join(':'),
        names: o.segments.map((s) => s.key),
        history: this.runHistory,
      }
      return { size, receipt }
    } finally {
      this.child = undefined
      await Promise.all([manifest, wav].map((f) => discard(f).catch(() => {})))
    }
  }
  // A successful mux is not a successful export: the UI/CLI still has to
  // publish the destination. A late or duplicate receipt must not retire
  // another job's resume points.
  async delivered(receipt) {
    const job = this.ticket
    if (!job || receipt !== job.receipt || this.file || this.cache.pinned.size) return { skipped: true }
    this.ticket = undefined
    try {
      this.finishing = this.cache
        .complete(job.slot, job.names)
        .then(async (result) => {
          await this.history.commit(job.history)
          return result
        })
        .catch((e) => {
          this.cache.warning = '成片已写出，缓存未完全清理：' + e.message
          return { warning: this.cache.warning }
        })
      return await this.finishing
    } finally {
      this.finishing = undefined
    }
  }
  async call(action, o, data) {
    switch (action) {
      case 'cache':
        if (o?.action === 'delivered') return this.delivered(o.receipt)
        await this.finishing
        {
          const info = await this.cache.manage(o)
          if (o?.action === 'clear' || !info.limitMB) await this.history.clear()
          return info
        }
      case 'vector-key':
      case 'vector-read':
      case 'vector-store':
      case 'vector-settle':
        return this.cache.vector(action, o, data)
      case 'device':
        return renderer()
      case 'settings':
        return this.settings(o)
      case 'nvenc':
        return nvenc(o)
      case 'helper':
        return this.helper(o, data)
      case 'start':
        return this.start(o, data)
      case 'probe':
        return this.start(o, data, true)
      case 'encode':
        return this.encode(o, data)
      case 'seal':
        return this.seal(o)
      case 'assemble':
        if (this.assembly || this.resetting) throw Error('上一个拼接任务仍未结束')
        try {
          this.assembly = this.assemble(o, data)
          return await this.assembly
        } finally {
          this.assembly = undefined
        }
      case 'read': {
        if (!this.file) throw Error('成片还未就绪')
        const result = Buffer.allocUnsafe(1024 * 1024)
        const { bytesRead } = await this.file.read(result)
        return result.subarray(0, bytesRead)
      }
      case 'reset':
        return this.cancel()
      default:
        throw Error('未知渲染操作')
    }
  }
  cancel() {
    this.resetting ??= this.reset().finally(() => {
      this.resetting = undefined
    })
    return this.resetting
  }
  async reset() {
    this.runHistory = []
    this.reserved.clear()
    for (const helper of this.helpers.values()) helper.close()
    this.helpers.clear()
    const jobs = [...this.segments.values()]
    this.segments.clear()
    await Promise.all(
      jobs.map(async (j) => {
        await j.encoder.finish(true).catch(() => {})
        await discard(j.tmp).catch(() => {})
      }),
    )
    this.child?.kill()
    await this.assembly?.catch(() => {})
    await this.file?.close().catch(() => {})
    await discard(this.output).catch(() => {})
    this.output = undefined
    this.file = undefined
    this.cache.pinned.clear()
    await this.cache.trim()
  }
}
module.exports = { Movie }
