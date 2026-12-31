const fs = require('node:fs/promises')
const path = require('node:path')
const { contentKey } = require('./render-cache.cjs')
const { atomic } = require('./files.cjs')
const { discard } = require('./render-temp.cjs')
const digest = (v) => contentKey(JSON.stringify(v))
const valid = /^[0-9a-f]{96}\.(mp4|mov)$/

// Only the two fields explicitly removed below may be substituted by a
// per-segment output proof. Everything else, including timing, dependency
// order, glyphs and the compositor, must match as a whole.
function describe(identity, ids) {
  const data = JSON.parse(identity)
  const { attrs, options, source } = data
  if (!attrs) return { fixed: contentKey(identity), layers: [], tags: {} }
  const eligible = new Set(ids)
  const layers = []
  const windows = [],
    fonts = [],
    inputs = [],
    appearances = []
  for (const row of source?.rows ?? []) {
    for (const l of row.layers) {
      if (l.live?.panel) windows.push(l.live.panel)
      const p = l.live?.program
      if (!p) continue
      if (p.glyphs) fonts.push([l.id, p.glyphs])
      if (p.modules?.length || p.inputs || p.uses || p.cards)
        inputs.push([l.id, p.modules, p.inputs, p.uses, p.cards])
      if (p.appearance) appearances.push([l.id, p.appearance])
      const direct = row.id === data.active && eligible.has(l.id)
      layers.push([l.id, digest(p.code), digest(p.parameters), direct])
      if (direct) {
        delete p.code
        delete p.parameters
      }
    }
  }
  const fixed = digest(data)
  const { captions, language, grade, film, len, panelClock, fx, media, ...encoding } = attrs
  const { camera, ...cut } = options ?? {}
  const tags = {
    camera: digest([camera, source?.clips?.map((r) => r[2]), windows.map((w) => [w.camera, w.quad])]),
    dependency: digest([
      source?.code,
      source?.art,
      source?.images,
      windows.map((w) => [w.source, w.back]),
      fonts,
      inputs,
      source?.voices,
      ...(media ? [media] : []),
      data.version,
      data.asset,
      data.archive,
    ]),
    timeline: digest([
      cut,
      film,
      len,
      data.phase,
      source?.exposures,
      source?.strips,
      appearances,
      panelClock,
      windows.map((w) => [w.clock, w.from, w.to, w.timeKeys, w.paper]),
      source?.clips?.map((r) => r.slice(3)),
    ]),
    settings: digest(encoding),
    subtitles: digest([language, captions]),
    composition: digest([grade, source?.layers, source?.turns, source?.angles, ...(fx ? [fx] : [])]),
  }
  return { fixed, layers, tags }
}

function difference(old, now) {
  const reasons = Object.keys(now.tags).filter((k) => old.tags[k] !== now.tags[k])
  const changed = new Set(),
    codes = new Set(reasons)
  const remaining = new Set(now.layers.map(([id]) => id))
  for (const [id] of old.layers)
    if (!remaining.has(id)) {
      changed.add(id)
      codes.add('program')
    }
  for (const [i, [id, code, params]] of now.layers.entries()) {
    const previous = old.layers[i]
    if (previous?.[0] !== id || previous[1] !== code) {
      changed.add(id)
      codes.add('program')
    }
    if (previous && previous[2] !== params) {
      changed.add(id)
      codes.add('parameters')
    }
  }
  if (!codes.size && old.fixed !== now.fixed) codes.add('content')
  const canCheck =
    old.fixed === now.fixed &&
    now.layers.length === old.layers.length &&
    now.layers.every(([id, , , eligible], i) => !changed.has(id) || (eligible && old.layers[i][3]))
  return { reasons: [...codes], changed: [...changed], canCheck }
}

async function readShot(cache, name, o) {
  if (!name || !valid.test(name) || !name.endsWith('.' + o.kind) || !cache.index.get(name)?.video) return
  try {
    const file = path.join(cache.shots, name)
    const [s, raw] = await Promise.all([fs.lstat(file), fs.readFile(file + '.meta', 'utf8')])
    const info = JSON.parse(raw)
    if (s.isFile() && s.size > 0 && s.size === info.size && info.frames === o.frames && info.fps === o.fps)
      return info
  } catch {}
}

// The bounded journal stores cache keys, never code, artwork or file paths.
// It records successful deliveries, not speculative probes or aborted jobs.
class ShotHistory {
  constructor(cache) {
    this.cache = cache
    this.file = path.join(cache.shots, 'render-history-v1.json')
    this.rows = new Map()
  }
  async load() {
    try {
      const stat = await fs.lstat(this.file)
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (!Array.isArray(data)) return
      for (const e of data) {
        if (e?.slot && valid.test(e.key) && e.tags && Array.isArray(e.layers) && e.layers.every(Array.isArray))
          this.rows.set(e.slot, e)
      }
    } catch (e) {
      if (e.code !== 'ENOENT') this.cache.warning = '出片记录不可用，已改用精确匹配'
    }
  }
  async commit(rows) {
    for (const r of rows) {
      this.rows.delete(r.slot)
      this.rows.set(r.slot, r)
    }
    const keep = []
    let size = 2
    for (const item of [...this.rows.values()].reverse()) {
      const bytes = Buffer.byteLength(JSON.stringify(item)) + 1
      if (size + bytes > 4 * 1024 * 1024 || keep.length >= 768) break
      keep.push(item)
      size += bytes
    }
    keep.reverse()
    this.rows = new Map(keep.map((r) => [r.slot, r]))
    if (this.cache.limit && this.cache.afterRender !== 'clear' && keep.length)
      await atomic(this.file, JSON.stringify(keep))
    else await discard(this.file)
  }
  async clear() {
    this.rows.clear()
    await discard(this.file)
  }
  async inspect(o, identity) {
    this.loading ??= this.load()
    await this.loading
    const desired = contentKey(identity) + '.' + o.kind
    const slot = contentKey(o.slot ?? desired)
    const old = this.rows.get(slot)
    const details = old?.desired === desired ? old : describe(identity, o.track)
    const row = { ...details, slot, key: desired, desired }
    const answer = (reasons, info, changed = [], key = desired) => ({
      row: { ...row, key },
      result: { key, hit: !!info, transparent: info?.transparent, reasons, changed },
    })
    if (o.fresh) return answer(['forced'])
    const direct = await readShot(this.cache, desired, o)
    if (direct) return answer(['hit'], direct)
    if (!old) return answer([this.cache.index.has(desired) ? 'invalid' : 'cold'])
    const previous = await readShot(this.cache, old.key, o)
    if (old.desired === desired) {
      if (previous) return answer(['same-output'], previous, [], old.key)
      return answer([this.cache.index.has(old.key) ? 'invalid' : 'evicted'])
    }
    const { reasons, changed, canCheck } = difference(old, row)
    if (!previous && !this.cache.index.has(old.key)) reasons.push('evicted')
    if (
      previous &&
      canCheck &&
      changed.length &&
      changed.every((id) => typeof previous.proof?.[id] === 'string')
    ) {
      if (o.proof === undefined) return { result: { verify: changed } }
      if (changed.every((id) => o.proof[id] === previous.proof[id]))
        return answer(['same-output'], previous, changed, old.key)
    }
    return answer(reasons.length ? reasons : ['content'], undefined, changed)
  }
}
module.exports = { ShotHistory, describe, difference }
