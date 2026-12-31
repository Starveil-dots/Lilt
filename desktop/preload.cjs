const { contextBridge, ipcRenderer, webUtils } = require('electron')
const api = {}
const chunkSize = 2 * 1024 * 1024
async function sendText(text) {
  if (typeof text !== 'string' || text.length <= chunkSize) return text
  let id = null
  try {
    for (let i = 0; i < text.length; i += chunkSize)
      id = await ipcRenderer.invoke('studio:pushText', id, text.slice(i, i + chunkSize))
    return { liltChunks: id, count: Math.ceil(text.length / chunkSize) }
  } catch (e) {
    if (id) await ipcRenderer.invoke('studio:releaseText', id)
    throw e
  }
}
async function pullText(obj) {
  if (!obj?.liltChunks) return obj
  const chunks = []
  for (let i = 0; i < obj.count; i++)
    chunks.push(await ipcRenderer.invoke('studio:pullText', obj.liltChunks, i))
  return chunks.join('')
}
for (const name of [
  'info',
  'fonts',
  'catalog',
  'movie',
  'media',
  'footage',
  'open',
  'save',
  'saveBitmap',
  'auto',
  'resume',
  'protectSession',
  'begin',
  'series',
  'append',
  'nextFrame',
  'finish',
  'reveal',
  'ai',
  'stopAI',
  'connect',
  'windowMode',
  'copyText',
  'launchFile',
]) {
  api[name] = async (...args) => {
    // A single brush packet has a strict bound. Start its compression
    // without round trips for individual project-sized text chunks.
    if (
      name === 'movie' &&
      args[0] === 'vector-store' &&
      typeof args[2] === 'string' &&
      args[2].length <= 8 * 1024 * 1024
    )
      return ipcRenderer.invoke('studio:movie', ...args)
    if (['save', 'auto', 'catalog', 'movie', 'finish'].includes(name))
      args = await Promise.all(args.map(sendText))
    if (name === 'begin' && args[0]?.audio)
      args[0] = { ...args[0], audio: { ...args[0].audio, data: await sendText(args[0].audio.data) } }
    const result = await ipcRenderer.invoke('studio:' + name, ...args)
    if (result?.text?.liltChunks) return { ...result, text: await pullText(result.text) }
    return pullText(result)
  }
}
api.filePath = (file) => webUtils.getPathForFile(file)
api.onMediaProgress = (fn) => {
  const cb = (_e, id, count, total) => fn(id, count, total)
  ipcRenderer.on('studio:media-progress', cb)
  return () => ipcRenderer.removeListener('studio:media-progress', cb)
}
api.onSegment = (fn) => {
  const cb = (_e, key, n) => fn(key, n)
  ipcRenderer.on('studio:segment', cb)
  return () => ipcRenderer.removeListener('studio:segment', cb)
}
api.onClose = (handler) => {
  const cb = () => handler()
  ipcRenderer.on('studio:closing', cb)
  return () => ipcRenderer.removeListener('studio:closing', cb)
}
api.close = () => ipcRenderer.send('studio:close')
api.onStrokes = (handler) => {
  const cb = (_e, id, ops) => handler(id, ops)
  ipcRenderer.on('studio:strokes', cb)
  return () => ipcRenderer.removeListener('studio:strokes', cb)
}
api.onVisibility = (handler) => {
  const cb = (_e, mode) => handler(mode)
  ipcRenderer.on('studio:visibility', cb)
  return () => ipcRenderer.removeListener('studio:visibility', cb)
}
api.onLaunchFile = (handler) => {
  const cb = () => handler()
  ipcRenderer.on('studio:launch-file', cb)
  return () => ipcRenderer.removeListener('studio:launch-file', cb)
}
api.onRequest = (handler) => {
  const waiting = new Map()
  const cancel = (_event, id, reason) => waiting.get(id)?.(reason)
  const cb = async (_event, id, req, packedKey) => {
    let progress,
      last = 0,
      cancelled,
      stop
    waiting.set(id, (reason) => {
      cancelled = reason || 'disconnect'
      stop?.(cancelled)
    })
    const pulse = req.pulse
      ? setInterval(() => ipcRenderer.send('studio:heartbeat', id, progress, true), 30000)
      : undefined
    try {
      if (packedKey) req[packedKey] = await pullText(req[packedKey])
      if (cancelled) throw Error('已停止读取')
      const data = await handler(
        req,
        (bytes) => ipcRenderer.invoke('studio:chunk', id, bytes),
        (fn) => {
          stop = fn
          if (cancelled) fn(cancelled)
        },
        (p) => {
          if (!req.pulse) return
          const changed = !progress || p.stage !== progress.stage || p.fraction !== progress.fraction
          progress = p
          if (changed && Date.now() - last >= 250) {
            last = Date.now()
            ipcRenderer.send('studio:heartbeat', id, progress, false)
          }
        },
      )
      if (data?.liltFailure) {
        ipcRenderer.send('studio:result', id, { ok: false, ...data.liltFailure })
      } else if (data?.audio?.data?.length > chunkSize) {
        const audio = { ...data.audio, data: await sendText(data.audio.data) }
        ipcRenderer.send('studio:result', id, { ok: true, data: { ...data, audio } })
      } else if (
        req.full ||
        req.cmd === 'query' ||
        req.cmd === 'check' ||
        req.cmd === 'notes' ||
        req.cmd === 'library'
      ) {
        ipcRenderer.send('studio:result', id, { ok: true, serialized: await sendText(JSON.stringify(data)) })
      } else ipcRenderer.send('studio:result', id, { ok: true, data })
    } catch (e) {
      ipcRenderer.send('studio:result', id, { ok: false, error: String(e.message || e) })
    } finally {
      clearInterval(pulse)
      waiting.delete(id)
    }
  }
  ipcRenderer.on('studio:request', cb)
  ipcRenderer.on('studio:cancel-request', cancel)
  return () => {
    ipcRenderer.removeListener('studio:request', cb)
    ipcRenderer.removeListener('studio:cancel-request', cancel)
    for (const fn of waiting.values()) fn()
  }
}
contextBridge.exposeInMainWorld('lilt', api)
