const fs = require('node:fs/promises')
const { promisify } = require('node:util')
const { gzip, gunzip } = require('node:zlib')
const compress = promisify(gzip),
  expand = promisify(gunzip)
async function readProjectFile(file) {
  const bytes = await fs.readFile(file)
  const compressed = bytes[0] === 0x1f && bytes[1] === 0x8b
  let body = bytes
  if (compressed) {
    try {
      body = await expand(bytes)
    } catch {
      throw Error('压缩工程损坏或未完整写入：' + file)
    }
  }
  return { compressed, text: body.toString('utf8').replace(/^\uFEFF/, '') }
}
module.exports = { readProjectFile, compress }
