const path = require('node:path')
const fs = require('node:fs/promises')
const { Worker } = require('node:worker_threads')
function run(file, parts, header) {
  return new Promise((ok, fail) => {
    const worker = new Worker(path.join(__dirname, 'draft-db.cjs'), {
      workerData: { liltSessionDB: true, file, parts, header },
    })
    let replied = false
    worker.once('error', fail)
    worker.once('message', (d) => {
      replied = true
      d.ok ? ok(d.data) : fail(Error(d.message))
    })
    worker.once('exit', (code) => {
      if (!replied) fail(Error('草稿工作进程异常退出：' + code))
    })
  })
}
const stamp = async (file) =>
  fs.stat(file).then(
    (s) => s.mtimeMs,
    (e) => {
      if (e.code === 'ENOENT') return 0
      throw e
    },
  )
class SessionStore {
  constructor(root) {
    this.legacy = path.join(root, 'session.lilt')
    this.file = path.join(root, 'session-v4.sqlite')
    this.pending = Promise.resolve()
  }
  save(parts, layout) {
    if (typeof layout !== 'string' || !layout) throw Error('缺少自动保存索引')
    return (this.pending = this.pending.catch(() => {}).then(() => run(this.file, parts, layout)))
  }
  async resume() {
    const [legacy, db] = await Promise.all([stamp(this.legacy), stamp(this.file)])
    if (!legacy && !db) return null
    // Upgrades leave the previous standalone JSON draft untouched. Prefer a
    // newer legacy save if the user intentionally switched back to 1.8.
    this.last = legacy > db ? this.legacy : this.file
    return this.last === this.legacy
      ? (await fs.readFile(this.legacy, 'utf8')).replace(/^\uFEFF/, '')
      : run(this.file)
  }
  async protect() {
    if (!this.last) throw Error('找不到出错的草稿')
    const copy = this.last + '.recovery-' + Date.now()
    if (this.last === this.file) await fs.rename(this.file, copy)
    else await fs.copyFile(this.legacy, copy, fs.constants.COPYFILE_EXCL)
  }
}
module.exports = { SessionStore }
