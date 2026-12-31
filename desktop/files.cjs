const fs = require('node:fs/promises')
const path = require('node:path')
const { SessionStore } = require('./draft.cjs')
const { readProjectFile, compress } = require('./project-io.cjs')
const { randomUUID } = require('node:crypto')
const { videoEncoder } = require('./video.cjs')
const { discard, sweepEmpty } = require('./render-temp.cjs')
const { checkSidecars, publish } = require('./sidecar.cjs')
const { ffmpeg } = require('./assist.cjs')
const basename = (name) =>
  String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 120) || '绘动'
function schemaVersion(text) {
  const head = /^\s*\{\s*"version"\s*:\s*(\d+)/.exec(text)
  if (head) return Number(head[1])
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')).version
  } catch {
    return undefined
  }
}
async function atomic(file, data) {
  const temp = path.join(path.dirname(file), '.' + randomUUID() + '.partial')
  try {
    await fs.writeFile(temp, data, { flag: 'wx', flush: true })
    await fs.rename(temp, file)
  } catch (e) {
    await discard(temp).catch(() => {})
    throw e
  }
}
const names = {
  srt: 'SubRip 字幕',
  png: 'PNG 图像',
  svg: 'SVG 矢量图',
  game: '游戏精灵包',
  gif: 'GIF 动画',
  mp4: 'MP4 视频',
  mov: 'ProRes 4444 透明视频',
  html: '独立动画播放器',
}
class FileSession {
  constructor(win, dir, dialog, shell) {
    this.win = win
    this.session = new SessionStore(dir)
    this.dialog = dialog
    this.shell = shell
    this.projects = new Map()
  }
  async open() {
    const o = await this.dialog.showOpenDialog(this.win, {
      title: '打开工程',
      properties: ['openFile'],
      filters: [{ name: '绘动工程', extensions: ['lilt', 'json'] }],
    })
    if (o.canceled) return null
    return this.readProject(o.filePaths[0])
  }
  async readProject(file) {
    const { text, compressed } = await readProjectFile(file)
    return { text, ...(await this.remember(file, text, compressed)) }
  }
  async saveBitmap(src, name, source) {
    if (typeof src !== 'string' || !src.startsWith('data:image/png;base64,')) throw Error('需要 PNG 位图')
    const base =
      source && path.isAbsolute(source) && path.extname(source).toLowerCase() === '.png'
        ? source
        : basename(name) + '.png'
    const r = await this.dialog.showSaveDialog(this.win, {
      title: '保存原始位图 · 如果覆盖，将先保留备份',
      defaultPath: base,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    })
    if (r.canceled) return null
    const file = r.filePath
    if (path.extname(file).toLowerCase() !== '.png') throw Error('请选择 .png 文件')
    let backup = false
    try {
      const target = path.join(
        path.dirname(file),
        path.basename(file, '.png') + '.before-' + Date.now() + '.png',
      )
      await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL)
      backup = true
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    await atomic(file, Buffer.from(src.split(',')[1], 'base64'))
    this.last = file
    return { path: file, name: path.basename(file), backup }
  }
  async remember(file, text, compressed = false) {
    const token = randomUUID(),
      s = await fs.stat(file)
    this.projects.set(token, {
      file,
      stamp: s.mtimeMs,
      size: s.size,
      version: schemaVersion(text),
      compressed,
    })
    return { name: path.basename(file), token, path: file }
  }
  async save(text, name, token, gzip) {
    const old = token && this.projects.get(token)
    let file = old?.file
    if (file) {
      const s = await fs.stat(file).catch(() => null)
      if (!s || old.stamp !== s.mtimeMs || old.size !== s.size) file = undefined
    }
    if (!file) {
      const o = await this.dialog.showSaveDialog(this.win, {
        title: old ? '文件有外部变化，请另存为' : '保存工程',
        defaultPath: basename(name) + (old ? '-副本' : '') + '.lilt',
        filters: [{ name: '绘动工程', extensions: ['lilt'] }],
      })
      if (o.canceled) return null
      file = o.filePath
    }
    const nextVersion = schemaVersion(text)
    if (old && file === old.file && [1, 2, 3, 4].includes(old.version) && nextVersion > old.version) {
      const copy = path.join(
        path.dirname(file),
        path.parse(file).name + '.before-v' + nextVersion + '-' + Date.now() + '.lilt',
      )
      await fs.copyFile(file, copy, fs.constants.COPYFILE_EXCL)
    }
    const packed = gzip ?? old?.compressed ?? false
    await atomic(file, packed ? await compress(text) : text)
    return this.remember(file, text, packed)
  }
  auto(text, layout) {
    return this.session.save(text, layout)
  }
  resume() {
    return this.session.resume()
  }
  protectSession() {
    return this.session.protect()
  }
  async series(name, subs) {
    if (!name) {
      this.batch = undefined
      return null
    }
    if (this.job || this.batch) throw Error('已有多版导出任务')
    if (typeof subs?.zh !== 'string' || typeof subs?.en !== 'string') throw Error('缺少中英文字幕')
    const pick = await this.dialog.showOpenDialog(this.win, {
      title: '选择多版视频的父文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (pick.canceled) return null
    const dir = await fs.mkdtemp(path.join(pick.filePaths[0], basename(name) + '-多版-'))
    for (const key of ['zh', 'en'])
      await fs.writeFile(path.join(dir, key + '.srt'), subs[key], { encoding: 'utf8', flag: 'wx' })
    this.batch = dir
    return dir
  }
  async begin({ name, kind, fps, frames, audio, assembled, variant, wav }) {
    if (this.job) throw Error('请等待上一个导出任务结束')
    const job = { kind }
    if (kind === 'sequence') {
      const o = await this.dialog.showOpenDialog(this.win, {
        title: '选择帧序列的父文件夹',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (o.canceled) return null
      job.output = await fs.mkdtemp(path.join(o.filePaths[0], basename(name) + '-frames-'))
      this.job = job
      return job.output
    }
    if (!Object.hasOwn(names, kind)) throw Error('不支持的格式')
    const video = ['mp4', 'mov'].includes(kind)
    if (video && (!ffmpeg || !Number.isFinite(fps) || fps <= 0)) throw Error('未找到 FFmpeg 或帧率错误')
    const ext = kind === 'game' ? 'zip' : kind
    if (variant !== undefined && (!this.batch || !video || !['zh', 'en', 'none'].includes(variant)))
      throw Error('无效的批量导出目标')
    const o = variant
      ? { canceled: false, filePath: path.join(this.batch, variant + '.' + ext) }
      : await this.dialog.showSaveDialog(this.win, {
          title: '导出 ' + names[kind],
          defaultPath: basename(name) + '.' + ext,
          filters: [{ name: names[kind], extensions: [ext] }],
        })
    if (o.canceled) return null
    job.output = o.filePath
    if (wav && video) {
      await checkSidecars(job.output)
      job.wav = true
    }
    await sweepEmpty(path.dirname(job.output), job.output).catch(() => {})
    job.partial = path.join(path.dirname(job.output), '.lilt-' + randomUUID() + '.' + ext)
    if (video && !assembled) job.video = await videoEncoder(ffmpeg, job.partial, { kind, fps, frames, audio })
    this.job = job
    return job.output
  }
  async nextFrame(index) {
    const j = this.job
    if (j?.kind !== 'sequence' || !Number.isSafeInteger(index) || index < 0) throw Error('序列编号不正确')
    if (j.file) {
      await j.file.close()
      await fs.rename(j.partial, j.frame)
      j.file = undefined
    }
    j.frame = path.join(j.output, 'frame_' + String(index).padStart(6, '0') + '.png')
    j.partial = j.frame + '.partial'
    j.file = await fs.open(j.partial, 'wx')
  }
  async append(bytes) {
    const j = this.job
    if (!j || !(bytes instanceof Uint8Array)) throw Error('没有可写的导出任务')
    if (j.video) await j.video.write(bytes)
    else {
      if (!j.partial) throw Error('请先指定帧编号')
      j.file ??= await fs.open(j.partial, 'wx')
      await j.file.writeFile(bytes)
    }
  }
  async finish(cancel, wave) {
    const j = this.job
    if (!j) return ''
    try {
      if (j.video) await j.video.finish(cancel)
      else if (j.file) await j.file.close()
      if (!cancel) {
        if (!j.file && !j.video) throw Error('没有收到输出数据')
        if (j.wav && !wave) throw Error('编码前 WAV 未送达')
        await publish(j.output, j.wav ? JSON.parse(wave) : undefined, () =>
          fs.rename(j.partial, j.frame || j.output),
        )
        this.last = j.output
      }
      return j.output
    } finally {
      if (j.partial && (j.file || j.video)) await discard(j.partial).catch(() => {})
      this.job = undefined
    }
  }
  reveal() {
    if (this.last) this.shell.showItemInFolder(this.last)
  }
}
module.exports = { FileSession, atomic }
