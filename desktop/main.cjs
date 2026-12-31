const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, session, clipboard } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { Bridge, connectModel, stopAI, codex, ffmpeg } = require('./assist.cjs')
const { FileSession } = require('./files.cjs')
const { MediaSession } = require('./media.cjs')
const { FootageStore } = require('./footage.cjs')
const { Transfers } = require('./transfer.cjs')
const { Catalog } = require('./catalog.cjs')
const { Movie } = require('./movie.cjs')

// Resolve the profile before requesting the per-profile instance lock.
// A direct desktop launch must use the same files and bridge as CLI start.
const explicit = app.commandLine.getSwitchValue('user-data-dir')
const selected = explicit || process.env.LILT_PROFILE
const isolated = !!selected
const profile = selected
  ? path.resolve(selected)
  : path.join(process.env.APPDATA || app.getPath('appData'), 'LiltStudio-Clean')
require('node:fs').mkdirSync(profile, { recursive: true })
app.setPath('sessionData', profile)
if (isolated) {
  if (!explicit) app.commandLine.appendSwitch('user-data-dir', profile)
  // Batch workers often get a different profile for every shot. Keep the
  // actual GPU and persistent settings; avoid a disk shader/HTTP cache per shot.
  app.commandLine.appendSwitch('disable-http-cache')
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
}
app.setPath('userData', profile)
app.setAppUserModelId('Lilt.DrawingStudio.Clean')
// Prefer the discrete adapter for accelerated canvas/video when available.
// CPU-only renders select a separate readback surface at job time.
app.commandLine.appendSwitch('force_high_performance_gpu')
const backgroundLaunch = (argv) =>
  argv.some((arg) => ['--lilt-background', '--background', '--headless'].includes(arg))
let background = backgroundLaunch(process.argv)
let lastCrash,
  recovering = false
let win,
  tray,
  bridge,
  files,
  canQuit = false
const icon = path.join(__dirname, '../dist/lilt.ico')
const canStop = () => (win.isMinimized() ? isolated || background : !win.isVisible())
function windowMode(mode = 'status') {
  const contents = win.webContents
  if (mode === 'hide') {
    // A cold headless launch needs no shell UI. When a person hides an
    // existing window keep one tray affordance for getting it back.
    if (!background && !tray) {
      tray = new Tray(icon)
      tray.setToolTip('绘动 Lilt · 后台运行中')
      tray.on('click', () => windowMode('show'))
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '回到绘动', click: () => windowMode('show') },
          { label: '看 AI 作画', click: () => windowMode('watch') },
          { label: '蜂群总览', click: () => windowMode('swarm') },
          { type: 'separator' },
          { label: '退出绘动', click: () => win.close() },
        ]),
      )
    }
    background = true
    contents.setAudioMuted(true)
    win.hide()
    win.setSkipTaskbar(true)
    contents.send('studio:visibility', 'hide')
  } else if (mode === 'show' || mode === 'watch' || mode === 'swarm') {
    tray?.destroy()
    tray = undefined
    background = false
    win.setSkipTaskbar(false)
    contents.setAudioMuted(false)
    if (win.isMinimized()) win.restore()
    win.show()
    // Windows can consume the first ShowWindow call with SW_HIDE when
    // launched by a detached CLI. A requested live view must actually surface.
    if (!win.isVisible()) win.show()
    win.focus()
    contents.send('studio:visibility', mode)
  }
  return {
    background: canStop(),
    isolated,
    ...(isolated && { profile }),
    minimized: win.isMinimized(),
    visible: win.isVisible() && !win.isMinimized(),
    version: app.getVersion(),
    ...(lastCrash && { recovery: lastCrash }),
  }
}
function argumentFile(argv, cwd) {
  const arg = argv.slice(1).find((s) => !s.startsWith('-') && /\.lilt$/i.test(s))
  return arg ? path.resolve(cwd, arg) : undefined
}
let pending = argumentFile(process.argv, process.cwd())
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (backgroundLaunch(argv)) return
    const file = argumentFile(argv, cwd)
    if (file) pending = file
    background = false
    if (!win || win.isDestroyed()) return
    windowMode('show')
    if (file) win.webContents.send('studio:launch-file')
  })
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    session.defaultSession.setPermissionRequestHandler((_c, _p, reply) => reply(false))
    win = new BrowserWindow({
      width: 1536,
      height: 978,
      minWidth: 1000,
      minHeight: 660,
      backgroundColor: '#191b21',
      title: '绘动 Lilt',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#1c1e24', symbolColor: '#ccd1da', height: 50 },
      show: false,
      skipTaskbar: background,
      icon,
      autoHideMenuBar: true,
      webPreferences: {
        backgroundThrottling: false,
        preload: path.join(__dirname, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    const contents = win.webContents
    if (background) contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (e) => e.preventDefault())
    contents.on('will-attach-webview', (e) => e.preventDefault())
    files = new FileSession(win, app.getPath('userData'), dialog, shell)
    const transfers = new Transfers(ipcMain, win)
    const catalog = new Catalog(app.getPath('userData'))
    const media = new MediaSession((id, count, total) => {
      if (!contents.isDestroyed() && !contents.isCrashed())
        contents.send('studio:media-progress', id, count, total)
    })
    const footage = new FootageStore()
    const movie = new Movie(
      app.getPath('userData'),
      (key, n) => {
        if (!contents.isDestroyed() && !contents.isCrashed()) contents.send('studio:segment', key, n)
      },
      footage,
    )
    const shutdown = async () => {
      if (canQuit) return
      canQuit = true
      footage.stop()
      media.stop()
      stopAI()
      bridge.close()
      await files.finish(true).catch(() => {})
      await movie.cancel().catch(() => {})
      if (!win.isDestroyed()) win.close()
    }
    bridge = new Bridge(
      app.getPath('userData'),
      win,
      ipcMain,
      () => {
        if (canStop()) void shutdown()
      },
      transfers,
    )
    // Re-use the profile and let the ordinary boot path recover the draft.
    // A crash loop must not keep an invisible single-instance lock.
    contents.on('render-process-gone', async (_e, details) => {
      if (canQuit) return
      footage.stop()
      media.stop()
      bridge.close()
      stopAI()
      const repeat = recovering || (lastCrash && Date.now() - lastCrash.at < 30000)
      recovering = true
      lastCrash = {
        at: Date.now(),
        reason: details.reason,
        message: '画面进程崩溃，' + (repeat ? '已退出，重新启动可恢复草稿' : '已重开编辑器并尝试恢复草稿'),
      }
      try {
        await fs
          .appendFile(path.join(profile, 'renderer-crash.log'), JSON.stringify(lastCrash) + '\n', 'utf8')
          .catch(() => {})
        await Promise.allSettled([files.finish(true), movie.cancel()])
        if (canQuit || win.isDestroyed()) return
        if (repeat) return await shutdown()
        await win.loadFile(path.join(__dirname, '../dist/index.html'))
      } catch {
        await shutdown()
      } finally {
        recovering = false
      }
    })
    const kit = app.isPackaged
      ? path.join(path.dirname(process.execPath), 'AI')
      : path.join(__dirname, '../dist/AI')
    const actions = {
      fonts: (...args) => require('./fonts.cjs').fontData(...args),
      catalog: (...args) => catalog.call(...args),
      movie: (...args) => movie.call(...args),
      media: (op, args) => transfers.reply(media.call(op, args)),
      footage: async (op, args) => {
        if (op === 'open') return footage.open(args)
        if (op === 'frame') return footage.frame(args.token, args.index, 0, !!args.portable)
        if (op === 'choose') {
          const dir = args.kind === 'sequence'
          const response = await dialog.showOpenDialog(win, {
            title: dir ? '选择 PNG 序列目录' : '选择本机视频',
            properties: [dir ? 'openDirectory' : 'openFile'],
            filters: dir ? [] : [{ name: '本机视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] }],
          })
          return response.canceled ? null : response.filePaths[0]
        }
        throw Error('未知素材请求')
      },
      copyText: (text) => {
        if (typeof text === 'string') clipboard.writeText(text)
      },
      launchFile: () => {
        const file = pending
        pending = undefined
        return file ? files.readProject(file) : null
      },
      info: () => ({
        background,
        codex: !!codex,
        ffmpeg: !!ffmpeg,
        cli: path.join(kit, 'lilt.cjs'),
        mcp: path.join(kit, 'lilt-mcp.cjs'),
        version: app.getVersion(),
      }),
      ai: (job) =>
        connectModel(job, (ops) => {
          if (!contents.isDestroyed()) contents.send('studio:strokes', job.id, ops)
        }),
      stopAI,
      windowMode,
      connect: (on) => bridge.connect(on),
    }
    for (const k of [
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
      'reveal',
    ])
      actions[k] = files[k].bind(files)
    actions.finish = async (cancel, receipt, wave) => {
      const output = await files.finish(cancel, wave)
      if (output && !cancel && receipt) await movie.delivered(receipt)
      return output
    }
    for (const [key, fn] of Object.entries(actions)) {
      ipcMain.handle('studio:' + key, (e, ...args) => {
        if (e.senderFrame !== contents.mainFrame) throw Error('仅可从编辑器操作')
        const values = args.map((v) => transfers.unpack(v))
        if (key === 'begin' && values[0]?.audio) values[0].audio.data = transfers.unpack(values[0].audio.data)
        const result = fn(...values)
        return ['open', 'launchFile', 'resume', 'catalog', 'fonts'].includes(key)
          ? transfers.reply(result)
          : result
      })
    }
    ipcMain.on('studio:close', async (e) => {
      if (e.sender !== contents) return
      await shutdown()
    })
    win.on('close', (e) => {
      if (!canQuit && !contents.isDestroyed() && !contents.isCrashed()) {
        e.preventDefault()
        contents.send('studio:closing')
      }
    })
    win.once('ready-to-show', () => {
      if (!background) win.show()
    })
    await win.loadFile(path.join(__dirname, '../dist/index.html'))
  })
  app.on('will-quit', () => {
    tray?.destroy()
    stopAI()
    bridge?.close()
  })
  app.on('window-all-closed', () => app.quit())
}
