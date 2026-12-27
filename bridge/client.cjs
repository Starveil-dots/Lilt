const fs = require('node:fs/promises')
const path = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { existsSync } = require('node:fs')
const profile = () => process.env.LILT_PROFILE || path.join(process.env.APPDATA, 'LiltStudio-Clean')

function offline() {
  const paused = existsSync(path.join(profile(), 'ai-paused'))
  const e = Error(
    paused
      ? '本机 AI 已暂停。需要时，在绘动的 AI 连接设置里点「开启连接」。'
      : '未连接绘动。可先执行 start 在后台启动，或双击本目录上一级的「绘动.exe」。',
  )
  e.code = paused ? 'LILT_PAUSED' : 'LILT_OFFLINE'
  return e
}

async function request(request, write) {
  const dir = profile()
  let cred
  try {
    cred = JSON.parse(await fs.readFile(path.join(dir, 'bridge.json'), 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') throw offline()
    throw Error('无法读取绘动连接信息，请重新启动绘动')
  }
  if (!cred.pipe.startsWith('\\\\.\\pipe\\lilt-')) throw Error('无效连接')
  if (
    !cred.swarm &&
    (request.agent ||
      request.layers ||
      request.stack !== undefined ||
      request.combined ||
      ['swarm', 'team'].includes(request.cmd))
  )
    throw Error('当前连接仍是单机旧版。请保留正在进行的任务，完成后再打开新版绘动。')
  const sock = net.connect(cred.pipe)
  let buf = ''
  sock.setEncoding('utf8')
  sock.setTimeout(300000, () => sock.destroy(Error('绘动没有响应')))
  sock.on('connect', async () => {
    try {
      if (
        ['render', 'frame', 'frames', 'check', 'edit', 'query', 'compare'].includes(request.cmd) &&
        cred.chunks
      )
        request = { ...request, pulse: true }
      const upload =
        cred.chunks &&
        ['project', 'src', 'text'].find((k) => typeof request[k] === 'string' && request[k].length > 2097152)
      const send = (part) =>
        new Promise((ok, fail) => sock.write(JSON.stringify(part) + '\n', (e) => (e ? fail(e) : ok())))
      if (!upload) {
        await send({ token: cred.key, request })
        return
      }
      const payload = request[upload]
      await send({
        token: cred.key,
        request: { ...request, [upload]: undefined },
        upload,
        length: payload.length,
      })
      for (let off = 0; off < payload.length; off += 2097152) await send(payload.slice(off, off + 2097152))
    } catch (e) {
      sock.destroy(e)
    }
  })
  try {
    for await (const part of sock) {
      buf += part
      if (!part.includes('\n')) continue
      let end
      while ((end = buf.indexOf('\n')) !== -1) {
        const res = JSON.parse(buf.slice(0, end))
        buf = buf.slice(end + 1)
        if (res.pulse === true) {
          const p = res.progress
          process.stderr.write(
            '[绘动] ' +
              (p
                ? p.stage + ' · ' + p.frame + '/' + p.total + ' · ' + Math.floor(p.fraction * 100) + '%'
                : request.cmd + ' 处理中') +
              '\n',
          )
          continue
        }
        if (res.chunk !== undefined && write) {
          await write(Buffer.from(res.chunk, 'base64'))
          continue
        }
        if (!res.ok) {
          const error = Error(res.error || '请求失败')
          if (res.details) Object.assign(error, { code: res.details.code, details: res.details })
          throw error
        }
        return res.data
      }
    }
    throw Error('连接中断，请检查绘动的运行状态')
  } catch (e) {
    if (['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw offline()
    throw e
  } finally {
    sock.destroy()
  }
}
// Explicit startup only. Ordinary reads must never resurrect an old draft
// when a user has paused the connection or closed the editor.
async function start() {
  const status = () => request({ cmd: 'status' })
  try {
    return await status()
  } catch (e) {
    if (e.code !== 'LILT_OFFLINE') throw e
  }
  const kit = path.resolve(__dirname, '..')
  const packaged = path.join(kit, '绘动.exe')
  const dev = path.basename(kit) === 'dist' ? path.dirname(kit) : kit
  const exe = existsSync(packaged)
    ? packaged
    : path.join(dev, 'node_modules', 'electron', 'dist', 'electron.exe')
  if (!existsSync(exe)) throw Error('找不到绘动启动程序，请保留 AI 文件夹与绘动.exe 的原有位置')
  const args = exe === packaged ? [] : [dev]
  args.push('--lilt-background')
  if (process.env.LILT_PROFILE) args.push('--user-data-dir=' + path.resolve(profile()))
  const child = spawn(exe, args, {
    cwd: path.dirname(exe),
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    shell: false,
  })
  let failure
  child.once('error', (e) => {
    failure = e
  })
  child.unref()
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    await delay(100)
    if (failure) throw failure
    try {
      return await status()
    } catch (e) {
      if (e.code !== 'LILT_OFFLINE') throw e
    }
  }
  throw Error('绘动后台启动超过 30 秒，请查看当前档案的 renderer-crash.log 或用 status 确认状态。')
}
module.exports = { request, start }
