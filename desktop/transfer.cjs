// IPC has a per-message ceiling. Keep large project strings and WAVs out
// of the control envelope and release each piece as soon as it is consumed.
const { randomUUID } = require('node:crypto')
const size = 2 * 1024 * 1024
class Transfers {
  constructor(ipc, win) {
    this.parts = new Map()
    const handle = (name, fn) =>
      ipc.handle('studio:' + name, (event, ...args) => {
        if (event.senderFrame !== win.webContents.mainFrame) throw Error('仅可从编辑器操作')
        return fn(...args)
      })
    handle('pushText', (id, chunk) => {
      if (typeof chunk !== 'string' || chunk.length > size) throw Error('无效的数据片段')
      if (id === null) {
        id = randomUUID()
        this.parts.set(id, [])
      }
      const chunks = this.parts.get(id)
      if (!chunks) throw Error('数据传输已过期')
      chunks.push(chunk)
      return id
    })
    handle('pullText', (id, index) => {
      const chunks = this.parts.get(id)
      if (!chunks || typeof chunks[index] !== 'string') throw Error('数据片段缺失')
      const text = chunks[index]
      chunks[index] = null
      if (index === chunks.length - 1) this.parts.delete(id)
      return text
    })
    handle('releaseText', (id) => {
      this.parts.delete(id)
    })
    win.webContents.on('did-start-navigation', () => this.parts.clear())
  }
  pack(text) {
    if (typeof text !== 'string' || text.length <= size) return text
    const chunks = []
    for (let offset = 0; offset < text.length; offset += size) chunks.push(text.slice(offset, offset + size))
    return this.stash(chunks)
  }
  stash(chunks) {
    const id = randomUUID()
    this.parts.set(id, chunks)
    return { liltChunks: id, count: chunks.length }
  }
  unpack(value) {
    if (!value?.liltChunks) return value
    const chunks = this.parts.get(value.liltChunks)
    this.parts.delete(value.liltChunks)
    if (!chunks || chunks.length !== value.count) throw Error('没有收到完整的数据')
    return chunks.join('')
  }
  async reply(value) {
    const result = await value
    return typeof result?.text === 'string' ? { ...result, text: this.pack(result.text) } : this.pack(result)
  }
}
module.exports = { Transfers }
