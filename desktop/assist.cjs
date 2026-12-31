const path = require('node:path')
const fs = require('node:fs')
const fsp = fs.promises
const os = require('node:os')
const { spawn } = require('node:child_process')
const net = require('node:net')
const { randomUUID } = require('node:crypto')
const { readStream } = require('./stream.cjs')

function executable(name) {
  const appData = process.env.APPDATA || ''
  const bin = name + '.exe'
  const paths = (process.env.PATH || '')
    .split(path.delimiter)
    .filter((p) => path.isAbsolute(p))
    .map((p) => path.join(p, bin))
  if (name === 'codex') {
    const base = path.join(
      appData,
      'npm',
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
    )
    paths.push(path.join(base, 'bin', bin), path.join(base, 'codex', bin))
  }
  return paths.find((p) => fs.existsSync(p))
}

const codex = executable('codex')
const ffmpeg = executable('ffmpeg')
const ffprobe = executable('ffprobe')
let controller
async function connectModel(job, onOperations) {
  if (controller) throw Error('已有请求正在处理')
  const abort = new AbortController()
  controller = abort
  const timer = setTimeout(() => abort.abort(), 8 * 60 * 1000)
  try {
    if (!job.prompt || typeof job.prompt !== 'string') throw Error('请输入画稿要求')
    if (job.image && !/^data:image\/png;base64,/.test(job.image)) throw Error('截图不可用')
    if (job.provider === 'api') {
      const url = new URL(job.url)
      if (url.username || url.password || url.search || url.hash) throw Error('地址中不要填写密钥或参数')
      if (
        url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      )
        throw Error('远程模型请使用 HTTPS 地址')
      if (!job.model?.trim()) throw Error('请先指定模型名')
      if (!url.pathname.endsWith('/chat/completions'))
        url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
      const content = job.image
        ? [
            { type: 'text', text: job.prompt },
            { type: 'image_url', image_url: { url: job.image } },
          ]
        : job.prompt
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: abort.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(job.key ? { Authorization: 'Bearer ' + job.key } : {}),
        },
        body: JSON.stringify({ model: job.model, messages: [{ role: 'user', content }], stream: !!job.stream }),
      })
      if (job.stream && [400, 422].includes(res.status))
        throw Error('服务拒绝了流式请求。若模型不支持流式输出，请返回编辑后再发送，收到画稿仍可回放。')
      if (!res.ok) throw Error('模型返回 HTTP ' + res.status + '，请检查连接地址、模型名及授权')
      if (res.headers.get('content-type')?.toLowerCase().includes('text/event-stream'))
        return await readStream(res.body, onOperations)
      const body = await res.json()
      const text = body?.choices?.[0]?.message?.content
      if (typeof text !== 'string' || !text.trim()) throw Error('模型没有返回可用画稿')
      return text
    }
    if (!codex) throw Error('未找到 Codex CLI，请在连接设置中切换到兼容模型，或用本机 AI 接口')
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lilt-art-'))
    try {
      const output = path.join(dir, 'plan.txt')
      const args = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '--ignore-user-config',
        '--color',
        'never',
        '-C',
        dir,
        '-o',
        output,
      ]
      if (job.image) {
        const screenshot = path.join(dir, 'frame.png')
        await fsp.writeFile(screenshot, Buffer.from(job.image.split(',')[1], 'base64'))
        args.push('-i', screenshot)
      }
      args.push('-')
      await new Promise((resolve, reject) => {
        let error = ''
        const child = spawn(codex, args, {
          cwd: dir,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe'],
          signal: abort.signal,
        })
        child.stderr.on('data', (buf) => {
          error = (error + String(buf)).slice(-3000)
        })
        child.on('error', reject)
        child.stdin.on('error', () => {})
        child.on('close', (code) => {
          if (code === 0) resolve()
          else if (/login|authenti|unauthorized|401/i.test(error))
            reject(Error('Codex 需要登录。请先在终端执行 codex login'))
          else if (/usage limit|quota|429|rate limit/i.test(error))
            reject(Error('Codex 用量暂时不足，请检查额度或切换模型'))
          else reject(Error('Codex 请求失败（' + code + '）。请检查 CLI 登录状态、网络和模型可用性'))
        })
        child.stdin.end(job.prompt, 'utf8')
      })
      return await fsp.readFile(output, 'utf8')
    } finally {
      for (const file of ['frame.png', 'plan.txt'])
        await fsp.rm(path.join(dir, file), { force: true }).catch(() => {})
      await fsp.rmdir(dir).catch(() => {})
    }
  } catch (e) {
    if (abort.signal.aborted) throw Error('请求已取消或超时')
    if (e.message === 'fetch failed') throw Error('模型服务无法连接，请确认服务已启动，地址和端口正确')
    throw e
  } finally {
    clearTimeout(timer)
    controller = undefined
  }
}
function stopAI() {
  controller?.abort()
}

// Local only: a randomized named pipe plus an ephemeral capability in the
// user's profile. Requests are passed to the renderer as data, never JS.
class Bridge {
  constructor(dir, win, ipcMain, onStopped, transfers) {
    this.transfers = transfers
    this.infoFile = path.join(dir, 'bridge.json')
    this.pausedFile = path.join(dir, 'ai-paused')
    this.win = win
    this.pending = new Map()
    this.outputs = new Map()
    this.clients = new Set()
    ipcMain.handle('studio:chunk', async (event, id, data) => {
      const output = this.outputs.get(id)
      if (
        event.sender !== win.webContents ||
        !output ||
        output.socket.destroyed ||
        !(data instanceof Uint8Array)
      )
        throw Error('导出连接已关闭')
      output.timer.refresh()
      const line =
        JSON.stringify({
          chunk: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
        }) + '\n'
      return new Promise((resolve, reject) =>
        output.socket.write(line, (err) => (err ? reject(err) : resolve())),
      )
    })
    ipcMain.on('studio:heartbeat', (event, id, progress, tick) => {
      if (event.sender !== win.webContents) return
      const out = this.outputs.get(id)
      if (!out || out.socket.destroyed) return
      // A renderer can still send timers while an encoder is stalled.
      // Keep the client's pipe live, but only advance a job's watchdog
      // for new work (or a command without numeric progress).
      if (!out.expired && (!progress || !tick)) out.timer.refresh()
      out.progress = progress
    })
    ipcMain.on('studio:result', (event, id, result) => {
      if (event.sender !== win.webContents) return
      try {
        if (result.serialized !== undefined)
          result = { ok: true, data: JSON.parse(transfers.unpack(result.serialized)) }
        if (result.data?.audio?.data?.liltChunks)
          result.data.audio.data = transfers.unpack(result.data.audio.data)
        this.pending.get(id)?.(result)
      } catch (e) {
        this.pending.get(id)?.({ ok: false, error: e.message })
      }
    })
    this.onStopped = onStopped
  }
  async connect(on = !fs.existsSync(this.pausedFile)) {
    if (!on) {
      if (!fs.existsSync(this.pausedFile)) await fsp.writeFile(this.pausedFile, 'off\n')
      this.close()
      return false
    }
    if (this.server) return true
    const pipe = '\\\\.\\pipe\\lilt-' + randomUUID()
    const key = randomUUID() + randomUUID()
    this.server = net.createServer((socket) => {
      this.clients.add(socket)
      socket.setEncoding('utf8')
      socket.on('error', () => socket.destroy())
      socket.on('close', () => this.clients.delete(socket))
      socket.setTimeout(300000, () => socket.destroy())
      let buf = '',
        done = false,
        header,
        pieces = [],
        received = 0
      socket.on('data', (chunk) => {
        if (done) return
        buf += chunk
        if (buf.length > (header ? 16 : 128) * 1024 * 1024) {
          socket.destroy()
          return
        }
        if (!chunk.includes('\n')) return
        const answer = (r, complete) => {
          if (!socket.destroyed) socket.end(JSON.stringify(r) + '\n', complete)
        }
        try {
          let request, packedKey
          for (;;) {
            const i = buf.indexOf('\n')
            if (i < 0) return
            const part = JSON.parse(buf.slice(0, i))
            buf = buf.slice(i + 1)
            if (!header) {
              if (part.token !== key || !part.request?.cmd) throw Error('连接已失效')
              if (!part.upload) {
                request = part.request
                break
              }
              if (
                !['project', 'src', 'text'].includes(part.upload) ||
                !Number.isSafeInteger(part.length) ||
                part.length <= 0
              )
                throw Error('无效传输')
              header = part
            } else {
              if (typeof part !== 'string' || !part.length || part.length > 2097152) throw Error('无效数据片段')
              received += part.length
              if (received > header.length) throw Error('数据长度不符')
              pieces.push(part)
              if (received === header.length) {
                request = header.request
                packedKey = header.upload
                request[packedKey] = this.transfers.stash(pieces)
                pieces = []
                break
              }
            }
          }
          done = true
          const id = randomUUID()
          const idle = Number(process.env.LILT_IDLE_MS)
          let grace
          const signal = (reason) => {
            if (!this.win.isDestroyed() && !this.win.webContents.isCrashed())
              this.win.webContents.send('studio:cancel-request', id, reason)
          }
          const timer = setTimeout(
            () => {
              if (!this.pending.has(id)) return
              const out = this.outputs.get(id)
              if (out) out.expired = true
              signal('timeout')
              // Let check return all completed frames before severing the pipe.
              grace = setTimeout(
                () => this.pending.get(id)?.({ ok: false, error: '任务长时间无进展，已通知编辑器取消' }),
                5000,
              )
            },
            Number.isFinite(idle) && idle > 0 ? Math.min(270000, idle) : 270000,
          )
          if (request.cmd === 'render' || request.pulse) this.outputs.set(id, { socket, timer })
          // Schedule pulses on the pipe owner, not behind an expensive
          // renderer frame. They do not reset the progress watchdog.
          const pulse =
            request.pulse &&
            setInterval(() => {
              const work = this.outputs.get(id)
              if (work && !socket.destroyed)
                socket.write(JSON.stringify({ pulse: true, progress: work.progress }) + '\n')
            }, 30000)
          const cancel = () => {
            if (!this.pending.has(id)) return
            signal('disconnect')
            this.pending.get(id)?.({ ok: false, error: '客户端已断开' })
          }
          socket.once('close', cancel)
          this.pending.set(id, (result) => {
            clearTimeout(timer)
            clearTimeout(grace)
            if (pulse) clearInterval(pulse)
            socket.off('close', cancel)
            this.pending.delete(id)
            this.outputs.delete(id)
            if (packedKey) this.transfers.parts.delete(request[packedKey].liltChunks)
            answer(result, result.ok && request.cmd === 'stop' ? this.onStopped : undefined)
          })
          this.win.webContents.send('studio:request', id, request, packedKey)
        } catch (e) {
          done = true
          answer({ ok: false, error: e.message })
        }
        buf = ''
      })
    })
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject)
        this.server.listen(pipe, resolve)
      })
      await fsp.rm(this.pausedFile, { force: true })
      const tmp = this.infoFile + '.' + randomUUID()
      try {
        await fsp.writeFile(tmp, JSON.stringify({ pipe, key, swarm: true, chunks: true }), {
          mode: 0o600,
          flag: 'wx',
        })
        await fsp.rename(tmp, this.infoFile)
      } finally {
        await fsp.rm(tmp, { force: true })
      }
      return true
    } catch (e) {
      this.close()
      throw e
    }
  }
  close() {
    if (!this.server) return
    this.server.close()
    this.server = undefined
    for (const cb of this.pending.values()) cb({ ok: false, error: '本机连接已关闭' })
    for (const s of this.clients) s.destroy()
    try {
      fs.unlinkSync(this.infoFile)
    } catch {}
  }
}
module.exports = { Bridge, connectModel, stopAI, codex, ffmpeg, ffprobe }
