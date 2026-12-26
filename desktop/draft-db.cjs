// A single transaction commits both the new index and its geometry. Readers
// get a complete revision even if the process exits in the middle of a save.
const { DatabaseSync } = require('node:sqlite')
const { gzipSync, gunzipSync } = require('node:zlib')
const { workerData, parentPort } = require('node:worker_threads')
function validate(info) {
  if (
    !info ||
    !Array.isArray(info.layout) ||
    !info.layout.every((s) => typeof s === 'string') ||
    !Array.isArray(info.links) ||
    info.layout.length !== info.links.length + 1 ||
    !info.links.every((k) => Number.isSafeInteger(k) && k > 0) ||
    typeof info.revision !== 'string'
  )
    throw Error('草稿索引不完整')
}
function expand(db) {
  const row = db.prepare('select body from current_scene where id=1').get()
  if (!row) throw Error('草稿没有已提交的版本')
  const info = JSON.parse(row.body)
  validate(info)
  const parts = new Map()
  for (const r of db.prepare('select id, zipped, data from pieces').iterate()) {
    const bytes = r.zipped
      ? gunzipSync(r.data)
      : Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength)
    parts.set(r.id, bytes.toString('utf8'))
  }
  const text = [info.layout[0]]
  info.links.forEach((id, i) => {
    if (!parts.has(id)) throw Error('自动保存缺少素材 ' + id)
    text.push(parts.get(id), info.layout[i + 1])
  })
  return text.join('')
}
function write(db, pieces, layout) {
  const info = JSON.parse(layout)
  validate(info)
  if (!Array.isArray(info.index) || typeof pieces !== 'string') throw Error('草稿变更块无效')
  const keep = new Set(info.links)
  const store = []
  let at = 0
  for (const [id, length] of info.index) {
    if (!keep.has(id) || !Number.isSafeInteger(length) || length < 1 || at + length > pieces.length)
      throw Error('草稿变更块位置错误')
    const text = pieces.slice(at, at + length)
    at += length
    const zipped = length > 4096
    store.push([id, Number(zipped), zipped ? gzipSync(text, { level: 2 }) : Buffer.from(text)])
  }
  if (at !== pieces.length) throw Error('草稿变更块未完整写入')
  db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;')
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS current_scene(id INTEGER PRIMARY KEY, rev TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pieces(id INTEGER PRIMARY KEY, zipped INTEGER NOT NULL, data BLOB NOT NULL);',
    )
    const head = db.prepare('SELECT rev FROM current_scene WHERE id=1').get()
    if (info.previous && info.previous !== head?.rev) throw Error('另一份自动存盘已写入，请先另存工程')
    const put = db.prepare('INSERT OR REPLACE INTO pieces(id,zipped,data) VALUES (?,?,?)')
    for (const row of store) put.run(...row)
    const drop = db.prepare('DELETE FROM pieces WHERE id=?')
    for (const row of db.prepare('SELECT id FROM pieces').all()) {
      if (keep.has(row.id)) keep.delete(row.id)
      else drop.run(row.id)
    }
    if (keep.size) throw Error('草稿索引缺少引用块')
    db.prepare('INSERT OR REPLACE INTO current_scene(id,rev,body) VALUES (1,?,?)').run(
      info.revision,
      JSON.stringify({ layout: info.layout, links: info.links, revision: info.revision }),
    )
    db.exec('COMMIT')
    return { changed: store.length, slots: info.links.length, chars: pieces.length + layout.length }
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function commit(file, parts, header) {
  const db = new DatabaseSync(file)
  try {
    return write(db, parts, header)
  } finally {
    db.close()
  }
}
function read(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return expand(db)
  } finally {
    db.close()
  }
}
module.exports = { read, commit }
if (parentPort && workerData?.liltSessionDB) {
  const { file, parts, header } = workerData
  try {
    parentPort.postMessage({ ok: true, data: header ? commit(file, parts, header) : read(file) })
  } catch (e) {
    parentPort.postMessage({ ok: false, message: e.message })
  }
}
