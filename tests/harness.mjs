import { temporary } from './temporary.mjs'
import { _electron as electron } from 'playwright-core'
import path from 'node:path'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
const run = promisify(execFile)
const require = createRequire(import.meta.url)
export async function session(name, w = 1480, h = 940, userProfile) {
  const out = path.resolve('checks', name)
  await fs.mkdir(out, { recursive: true })
  const profile = userProfile ?? (await temporary('session'))
  const exe = process.env.LILT_EXE
  const app = await electron.launch({
    executablePath: exe || require('electron'),
    args: [
      ...(exe ? [] : ['.']),
      ...(process.env.LILT_SHOW_TESTS ? [] : ['--lilt-background']),
      '--user-data-dir=' + profile,
      '--mute-audio',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  if (!process.env.LILT_SHOW_TESTS) {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setSkipTaskbar(true)
      win.setOpacity(0)
      win.setFocusable(false)
      win.setIgnoreMouseEvents(true)
    })
    await page.waitForFunction(() => document.title.endsWith(' · 绘动 Lilt'), undefined, {
      polling: 50,
      timeout: 12000,
    })
    await page.evaluate(() => window.lilt.windowMode('show'))
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSkipTaskbar(true)
      win.setFocusable(true)
    })
  }
  const messages = []
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) {
      messages.push(m.text())
      console.log(m.type(), m.text().slice(0, 300))
    }
  })
  page.on('pageerror', (e) => {
    messages.push(e.message)
    console.error('PAGE', e.message, e.stack?.slice(0, 360))
  })
  async function size(w, h) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.setContentSize(w, h)
        win.center()
      },
      [w, h],
    )
    await page.waitForTimeout(200)
  }
  await size(w, h)
  const shot = async (name) => {
    await page.waitForTimeout(130)
    await page.screenshot({ path: path.join(out, name + '.png') })
  }
  const by = (name) => page.getByRole('button', { name, exact: true })
  const click = async (name) => by(name).click({ timeout: 4000 })
  const field = (name) => page.getByLabel(name, { exact: true })
  const setField = async (name, val) => {
    const el = field(name)
    await el.fill(String(val), { timeout: 5000 })
    const read = await el.inputValue()
    if (read !== String(val)) console.error('Input mismatch before enter', name, val, read)
    await el.press('Enter')
  }
  const ready = async () => {
    await page.waitForSelector('.workspace', { timeout: 10000 })
    if (await by('暂停  空格').count()) await click('暂停  空格')
    await page.waitForTimeout(200)
  }
  const aiFolder = exe ? path.join(path.dirname(exe), 'AI') : path.resolve('dist', 'AI')
  const cli = async (...args) => {
    const { stdout } = await run(process.execPath, [path.join(aiFolder, 'lilt.cjs'), ...args], {
      env: { ...process.env, LILT_PROFILE: profile },
      encoding: 'utf8',
      maxBuffer: 16e6,
    })
    return args[0] === 'protocol' && !args.includes('--out') ? stdout : JSON.parse(stdout)
  }
  // Default desktop sessions expose a ready bridge without opening settings.
  const connect = async () => cli('state')
  const close = async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy()).catch(() => {})
    await app.close().catch(() => {})
  }
  const dialogs = async () =>
    app.evaluate(({ dialog }, dir) => {
      dialog.showSaveDialog = async (w, o) => ({ canceled: false, filePath: dir + '\\' + o.defaultPath })
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, out)
  return {
    page,
    app,
    out,
    profile,
    aiFolder,
    by,
    click,
    field,
    setField,
    ready,
    shot,
    connect,
    cli,
    close,
    size,
    dialogs,
    messages,
  }
}
