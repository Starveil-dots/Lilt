const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

// Only for paths owned by this job. Windows may briefly hold the last
// encoder handle after exit. Never recurse, not even on a malformed cache.
async function discard(file) {
  if (!file) return
  for (let i = 0; ; i++) {
    try {
      await fs.unlink(file)
      return
    } catch (e) {
      if (e.code === 'ENOENT') return
      if (i >= 3 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e
      await delay(25 * 2 ** i)
    }
  }
}

// An output directory can contain unrelated projects and active writers.
// Non-empty interrupted files might be the only recoverable copy.
const emptyTransport =
  /^\.lilt-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:mp4|mov|partial|png|gif|svg|zip|html)$/
async function sweepEmpty(dir, destination) {
  const cutoff = Date.now() - 86400000
  if ((await fs.lstat(dir)).isSymbolicLink()) return
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !emptyTransport.test(entry.name)) continue
    const file = path.join(dir, entry.name)
    if (destination && !path.relative(destination, file)) continue
    const s = await fs.lstat(file).catch(() => null)
    if (s?.isFile() && s.nlink === 1 && !s.size && s.mtimeMs < cutoff) await fs.unlink(file).catch(() => {})
  }
}
module.exports = { discard, sweepEmpty }
