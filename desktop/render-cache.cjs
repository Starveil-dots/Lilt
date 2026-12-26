const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { promisify } = require('node:util')
const { deflateRaw, inflateRaw } = require('node:zlib')
const { atomic } = require('./files.cjs')
const { discard } = require('./render-temp.cjs')
const compress = promisify(deflateRaw),
  expand = promisify(inflateRaw)
const MiB = 1024 * 1024
const modes = ['auto', 'keep', 'clear']
const hotMB = 128
const shot = /^[a-f0-9]{96}\.(mp4|mov)$/
const packet = /^[a-f0-9]{96}\.[0-9a-f]{16}\.vec$/
const scratch =
  /^(?:\.)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:(?:tmp|final)\.(mp4|mov)|ffconcat|wav|partial)$/
const contentKey = (identity) => createHash('sha384').update(identity).digest('hex')

// One profile, one owner. Only renderer cache files with validated names
// enter this index. Film segments stay pinned until the muxer closes them.
class RenderCache {
  constructor(profile) {
    this.shots = path.join(profile, 'shot-cache')
    this.vectors = path.join(profile, 'vector-cache')
    this.file = path.join(profile, 'cache-limit.json')
    this.deliveries = path.join(this.shots, 'delivered-v1.json')
    this.delivered = new Map()
    this.afterRender = 'auto'
    this.index = new Map()
    this.pinned = new Set()
    this.limit = 4096 * MiB
    this.bytes = 0
    this.queue = Promise.resolve()
    this.trimmed = 0
  }
  async ready() {
    if (!this.scan) this.scan = this.load()
    await this.scan
  }
  async load() {
    try {
      const { limitMB: n, afterRender } = JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (Number.isSafeInteger(n) && n >= 0 && n <= 1048576) this.limit = n * MiB
      if (modes.includes(afterRender)) this.afterRender = afterRender
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    for (const dir of [this.shots, this.vectors]) {
      await fs.mkdir(dir, { recursive: true })
      if ((await fs.lstat(dir)).isSymbolicLink()) throw Error('缓存目录不能是链接：' + dir)
      const files = await fs.readdir(dir, { withFileTypes: true })
      const live = new Set(files.filter((f) => f.isFile()).map((f) => f.name))
      for (let i = 0; i < files.length; i += 32)
        await Promise.all(
          files.slice(i, i + 32).map(async (f) => {
            if (!f.isFile()) return
            const name = f.name,
              target = path.join(dir, name)
            if (
              scratch.test(name) ||
              (shot.test(name.slice(0, -5)) && name.endsWith('.meta') && !live.has(name.slice(0, -5)))
            ) {
              await discard(target).catch(() => {})
              return
            }
            const video = dir === this.shots
            if (!(video ? shot : packet).test(name)) return
            if (video && !live.has(name + '.meta')) {
              await discard(target).catch(() => {})
              return
            }
            const stat = await fs.stat(target)
            const size = stat.size + (video ? (await fs.stat(target + '.meta')).size : 0)
            this.track(name, target, size, stat.mtimeMs, video)
          }),
        )
    }
    // Positive evidence only. A sealed segment absent from this list can
    // belong to an interrupted or older render; do not retire it on receipt
    // of an unrelated export. No paths are ever taken from the journal.
    try {
      const rows = JSON.parse(await fs.readFile(this.deliveries, 'utf8'))
      for (const [slot, names] of Object.entries(rows)) {
        if (!/^(mp4|mov):(zh|en|none):(film|shot|action|range)$/.test(slot) || !Array.isArray(names)) continue
        this.delivered.set(
          slot,
          names.filter((name) => this.index.get(name)?.video),
        )
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        this.badJournal = true
        this.warning = '无法读取出片记录，已保留未确认的镜头'
      }
    }
    await this.trim()
  }
  track(name, file, size, used = Date.now(), video = false) {
    this.bytes += size - (this.index.get(name)?.size ?? 0)
    this.index.set(name, { file, size, used, video })
  }
  use(name, pin = false) {
    if (pin) this.pinned.add(name)
    const item = this.index.get(name)
    if (item) {
      const now = Date.now()
      if (now - item.used > 1000) fs.utimes(item.file, new Date(now), new Date(now)).catch(() => {})
      item.used = now
    }
    return item
  }
  get retain() {
    if (this.afterRender === 'keep') return this.limit
    return this.afterRender === 'clear' ? 0 : Math.min(this.limit, hotMB * MiB)
  }
  async record() {
    if (this.badJournal) return
    if ((await fs.lstat(this.shots)).isSymbolicLink()) throw Error('缓存目录不能是链接：' + this.shots)
    for (const [slot, names] of this.delivered) {
      const present = names.filter((id) => this.index.get(id)?.video)
      if (present.length) this.delivered.set(slot, present)
      else this.delivered.delete(slot)
    }
    if (this.delivered.size) await atomic(this.deliveries, JSON.stringify(Object.fromEntries(this.delivered)))
    else await discard(this.deliveries)
  }
  // Called only after the destination has been closed and published. The
  // ordinary working limit still applies while rendering or on interruption.
  async complete(slot, names) {
    await this.ready()
    if (!this.badJournal) this.warning = undefined
    const confirmed = new Set([...this.delivered.values()].flat())
    const current = new Set(names.filter((name) => this.index.get(name)?.video))
    for (const name of current) confirmed.add(name)
    if (this.afterRender === 'keep') {
      for (const name of this.delivered.get(slot) ?? []) current.add(name)
    }
    this.delivered.set(slot, [...current])
    const wanted = new Set([...this.delivered.values()].flat())
    const reclaimed = await this.trim(false, { confirmed, wanted })
    // A transient sharing violation must not turn an obsolete, delivered
    // segment into an unconfirmed resume point forever.
    for (const name of confirmed) {
      if (!wanted.has(name) && this.index.has(name)) this.delivered.get(slot).push(name)
    }
    await this.record()
    this.lastCleanup = { reclaimed, bytes: this.bytes, warning: this.warning }
    return this.lastCleanup
  }
  trim(clear = false, delivery) {
    const work = async () => {
      let reclaimed = 0
      const budget = delivery ? (delivery.vectorBudget ?? this.retain) : this.limit
      if (this.bytes <= budget && !clear && !delivery) return reclaimed
      const eligible = [...this.index.entries()].filter(
        ([name, item]) => !delivery || !item.video || delivery.confirmed.has(name),
      )
      let size = delivery ? eligible.reduce((n, [, item]) => n + item.size, 0) : this.bytes
      // Retire superseded edits before spending the hot budget. Evict
      // re-computable vectors before the expensive finished segments.
      const rank = (name, item) => {
        if (!delivery) return 0
        if (!item.video) return 1
        return delivery.wanted.has(name) ? 2 : 0
      }
      const oldest = eligible.sort(([a, x], [b, y]) => rank(a, x) - rank(b, y) || x.used - y.used)
      const checked = new Set()
      for (const [name, item] of oldest) {
        if (!clear && size <= budget && (!delivery || rank(name, item) > 0)) break
        const dir = item.video ? this.shots : this.vectors
        if (!checked.has(dir)) {
          if ((await fs.lstat(dir)).isSymbolicLink()) throw Error('缓存目录不能是链接：' + dir)
          checked.add(dir)
        }
        if (item.file !== path.join(dir, name) || !(item.video ? shot : packet).test(name)) continue
        if (this.pinned.has(name) || this.index.get(name) !== item) continue
        try {
          await discard(item.file)
          if (item.video) await discard(item.file + '.meta')
        } catch (e) {
          if (clear) throw e
          this.warning = '部分缓存正被占用，稍后重试：' + e.code
          continue
        }
        size -= item.size
        this.bytes -= item.size
        reclaimed += item.size
        this.trimmed++
        this.index.delete(name)
      }
      return reclaimed
    }
    const done = this.queue.then(work)
    this.queue = done.catch(() => {})
    return done
  }
  async manage({ action = 'info', limitMB, afterRender } = {}) {
    await this.ready()
    if (!['info', 'clear'].includes(action)) throw Error('缓存命令为 info 或 clear')
    if (limitMB !== undefined || afterRender !== undefined) {
      if (afterRender === undefined) afterRender = this.afterRender
      if (!modes.includes(afterRender)) throw Error('渲染后清理方式为 auto、clear 或 keep')
      if (limitMB === undefined) limitMB = this.limit / MiB
      if (!Number.isSafeInteger(limitMB) || limitMB < 0 || limitMB > 1048576)
        throw Error('请用 0 到 1048576 的整数设定缓存上限（MiB）')
      await atomic(this.file, JSON.stringify({ limitMB, afterRender }))
      this.limit = limitMB * MiB
      this.afterRender = afterRender
    }
    const reclaimed = await this.trim(action === 'clear')
    if (action === 'clear' || reclaimed) await this.record()
    let shots = 0,
      shotBytes = 0
    for (const v of this.index.values())
      if (v.video) {
        shots++
        shotBytes += v.size
      }
    return {
      limitMB: this.limit / MiB,
      afterRender: this.afterRender,
      retainMB: this.retain / MiB,
      lastCleanup: this.lastCleanup,
      warning: this.warning,
      bytes: this.bytes,
      shots,
      shotBytes,
      vectors: this.index.size - shots,
      vectorBytes: this.bytes - shotBytes,
      reclaimed,
      trimmed: this.trimmed,
    }
  }
  async vector(op, id, data) {
    await this.ready()
    // Preview and preflight may populate reusable vectors without exporting
    // a movie. Fit those in the remaining allowance, never evict a shot.
    if (op === 'vector-settle') {
      if (this.pinned.size || this.bytes <= this.retain || this.afterRender === 'keep') return 0
      let free = this.retain
      for (const name of new Set([...this.delivered.values()].flat())) free -= this.index.get(name)?.size ?? 0
      return this.trim(false, { confirmed: new Set(), vectorBudget: Math.max(0, free) })
    }
    if (op === 'vector-key') {
      if (typeof data !== 'string') throw Error('没有程序层描述')
      if (!this.limit) return null
      const key = contentKey(data) + '.'
      return {
        key,
        writable:
          this.afterRender === 'keep' ||
          (id !== 'transient' && (this.afterRender !== 'clear' || !!this.pinned.size)),
        names: [...this.index.keys()].filter((id) => id.startsWith(key) && id.endsWith('.vec')),
      }
    }
    if (!packet.test(id) || typeof id !== 'string') throw Error('帧缓存名称无效')
    if (!this.limit) return null
    if (op === 'vector-read') {
      const entry = this.use(id)
      if (entry)
        try {
          const raw = await expand(await fs.readFile(entry.file), { maxOutputLength: 32 * MiB })
          return raw.toString('utf8')
        } catch (e) {
          if (!['ENOENT', 'Z_DATA_ERROR', 'Z_BUF_ERROR', 'ERR_BUFFER_TOO_LARGE'].includes(e.code)) throw e
        }
      return null
    }
    if (op !== 'vector-store' || typeof data !== 'string') throw Error('无效矢量请求')
    if (data.length > 32 * MiB) return false
    const compressed = await compress(data, { level: 1 })
    if (compressed.length > this.limit) return false
    const file = path.join(this.vectors, id)
    await atomic(file, compressed)
    this.track(id, file, compressed.length)
    await this.trim()
    return true
  }
}
module.exports = { RenderCache, contentKey }
