const { BrowserWindow } = require('electron')
const path = require('node:path')
const size = 2 * 1024 * 1024
class FilmHelper {
  constructor(cache, footage) {
    const win = (this.win = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      width: 64,
      height: 64,
      webPreferences: {
        nodeIntegration: false,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
        preload: path.join(__dirname, 'render-preload.cjs'),
      },
    }))
    const web = win.webContents
    this.footage = footage
    web.ipc.handle('film:material', (e, token, index) => {
      if (e.senderFrame !== web.mainFrame || !this.job?.tokens?.has(token))
        throw Error('该素材不属于当前渲染任务')
      return footage.frame(token, index, web.id)
    })
    web.setAudioMuted(true)
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    web.on('will-navigate', (e) => e.preventDefault())
    this.ready = new Promise((resolve, reject) => {
      web.ipc.once('film:ready', () => resolve(web.getOSProcessId()))
      const fail = (msg) => {
        const error = Error(msg)
        reject(error)
        this.job?.reject(error)
      }
      web.on('render-process-gone', (_e, d) => fail('镜头渲染进程退出：' + d.reason))
      win.once('closed', () => fail('镜头渲染进程已关闭'))
      win.loadFile(path.join(__dirname, '../dist/index.html')).catch(reject)
    })
    web.ipc.handle('film:input', (_e, i) => {
      const job = this.job
      if (!job || !Number.isInteger(i) || i < 0 || i >= job.count) throw Error('渲染输入已释放')
      const part = job.text.slice(i * size, (i + 1) * size)
      if (i + 1 === job.count) job.text = ''
      return part
    })
    web.ipc.handle('film:bytes', async (e, data) => {
      if (!this.job || e.senderFrame !== web.mainFrame || !(data instanceof Uint8Array))
        throw Error('镜头渲染已停止')
      await this.job.write(data)
    })
    web.ipc.handle('film:cache', (e, op, id, text) => {
      if (!this.job || e.senderFrame !== web.mainFrame) throw Error('渲染任务已停止')
      return cache.vector(op, id, text)
    })
    web.ipc.on('film:progress', (_e, n) => this.job?.progress(n))
    web.ipc.on('film:complete', (_e, err, transparent) => {
      if (!this.job) return
      if (err) this.job.reject(Error(err))
      else this.job.resolve(transparent)
    })
  }
  async paint(meta, text, write, progress) {
    const pid = await this.ready
    if (this.job) throw Error('渲染通道仍在工作')
    const count = Math.ceil(text.length / size)
    try {
      const result = await new Promise((resolve, reject) => {
        this.job = {
          text,
          count,
          resolve,
          reject,
          write,
          progress,
          tokens: new Set(meta.feeds?.map((x) => x.token)),
        }
        this.win.webContents.send('film:job', meta, count)
      })
      return { pid, ...result }
    } finally {
      this.job = undefined
    }
  }
  close() {
    if (!this.win.isDestroyed()) this.footage?.releaseLane(this.win.webContents.id)
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}
module.exports = { FilmHelper }
