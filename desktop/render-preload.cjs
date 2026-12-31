// A render helper has no project-file, catalog, shell, AI or clipboard API.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('renderHelper', {
  material: (token, index) => ipcRenderer.invoke('film:material', token, index),
  cache: (op, id, text) => ipcRenderer.invoke('film:cache', op, id, text),
  progress: (n) => ipcRenderer.send('film:progress', n),
  run: (fn) => {
    ipcRenderer.on('film:job', async (_, meta, count) => {
      try {
        const chunks = []
        for (let i = 0; i < count; i++) chunks.push(await ipcRenderer.invoke('film:input', i))
        const input = chunks.join('')
        chunks.length = 0
        const transparent = await fn(meta, input, (bytes) => ipcRenderer.invoke('film:bytes', bytes))
        ipcRenderer.send('film:complete', null, transparent)
      } catch (e) {
        ipcRenderer.send('film:complete', String(e.message || e).slice(-1200))
      }
    })
    ipcRenderer.send('film:ready')
  },
})
