const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { gzip, gunzip } = require('node:zlib')
const { promisify } = require('node:util')
const { atomic } = require('./files.cjs')
const zip = promisify(gzip),
  unzip = promisify(gunzip)
const valid = (id) => {
  if (typeof id !== 'string' || !/^[a-z0-9_\u3400-\u9fff-]{1,96}$/i.test(id)) throw Error('无效资产编号')
  return id
}
async function getMeta(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}
class Catalog {
  constructor(dir) {
    this.dir = path.join(dir, 'production-library')
    this.index = path.join(this.dir, 'catalog.json')
    this.usage = path.join(this.dir, 'projects.json')
    this.writes = Promise.resolve()
  }
  async call(kind, options = {}, text) {
    const { id, version } = options
    const load = () => getMeta(this.index, [])
    const location = (name, v) => {
      if (!Number.isSafeInteger(v) || v <= 0) throw Error('无效版本')
      return path.join(this.dir, 'ref-' + valid(name) + '-' + v + '.lilt.gz')
    }
    if (kind === 'list') {
      const rows = await load()
      return rows
        .filter((row) => !id || row.id === id)
        .map((row) => {
          const { preview, ...brief } = row
          return options.preview ? row : brief
        })
    }
    if (kind === 'read' || kind === 'archive') {
      const row = (await load()).find((v) => v.id === valid(id) && v.version === version)
      if (!row)
        throw Error('本机资产库缺少 ' + id + ' · v' + version + '。请从源电脑恢复该版本，或打开内嵌副本。')
      const data = await fs.readFile(location(id, version))
      if (kind === 'archive') return { text: data.toString('base64') }
      return { text: (await unzip(data)).toString('utf8') }
    }
    if (kind === 'usage')
      return (await getMeta(this.usage, [])).filter((p) => !id || p.refs.some((r) => r.id === id))
    if (!['publish', 'register'].includes(kind)) throw Error('未知资产操作')
    const op = async () => {
      await fs.mkdir(this.dir, { recursive: true })
      if (kind === 'register') {
        const rows = await getMeta(this.usage, [])
        const data = options.project
        if (!data?.key || !Array.isArray(data.refs)) throw Error('无效工程记录')
        const keep = rows.filter((r) => r.key !== data.key)
        if (data.refs.length) keep.push({ ...data, at: new Date().toISOString() })
        await atomic(this.usage, JSON.stringify(keep))
        return
      }
      const rows = await load(),
        ref = id === undefined ? 'a-' + randomUUID() : valid(id)
      const latest = rows.findLast((r) => r.id === ref)
      if (latest && latest.kind !== options.kind) throw Error('已有资产的类型不同')
      if (options.expected !== undefined && options.expected !== (latest?.version ?? 0))
        throw Error('源资产已更新，请先刷新资产库')
      const next = (latest?.version ?? 0) + 1
      if (typeof text !== 'string' || !text.trim()) throw Error('缺少资产内容')
      const data = await zip(Buffer.from(text, 'utf8'), { level: 3 })
      const row = { ...options, id: ref, version: next, bytes: data.length, created: new Date().toISOString() }
      delete row.expected
      // The index is published only after the immutable payload is complete.
      await atomic(location(ref, next), data)
      await atomic(this.index, JSON.stringify([...rows, row]))
      const { preview, ...brief } = row
      return brief
    }
    this.writes = this.writes.catch(() => {}).then(op)
    return this.writes
  }
}
module.exports = { Catalog }
