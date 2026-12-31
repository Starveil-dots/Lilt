import { dispatchAsync, modelCommands } from './production'
import { DraftWriter } from './core/drafts'
import { readProjectFile, projectBlob } from './core/project-file'
import {
  get,
  update,
  install,
  modal,
  isDirty,
  notify,
  problem,
  apply,
  canChange,
  confirmPlan,
  useStudio,
} from './studio'
import { dataURL, loadImage, prepare } from './core/images'
import { type Project, uid, blank } from './core/model'
import { parsePlan } from './core/plan'
import { serializeProject, readStored, portable } from './core/production/references'
import { register } from './library'
import { importSvg } from './core/svg'
import { pixelizeLegacy } from './core/pixel'
import { rememberPath } from './core/images'
import { attachSound, prepareSound, wavFile, soundAccept, isSound } from './core/audio'
import { edit } from './studio'
import { working } from './core/swarm'

const native = window.lilt
// Pipe publication and updating the store are separate IPC turns. The
// first request can arrive between them, including start's own status.
let finishBoot: () => void
export const bridgeReady = new Promise<void>((resolve) => {
  finishBoot = resolve
})
async function webStore(text?: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('lilt-project', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('projects')
    r.onerror = () => reject(r.error)
    r.onsuccess = () => {
      const db = r.result,
        tx = db.transaction('projects', text !== undefined ? 'readwrite' : 'readonly'),
        store = tx.objectStore('projects')
      const op = text !== undefined ? store.put(text, 'last') : store.get('last')
      tx.oncomplete = () => {
        db.close()
        resolve(op.result ?? null)
      }
      tx.onabort = () => {
        db.close()
        reject(tx.error)
      }
    }
  })
}
let autosaveTimer: number | undefined,
  lastStored: Project | undefined,
  lastDirty = false,
  holdRecovery = false
const writer = new DraftWriter()
let saving: Promise<void> = Promise.resolve()
function auto() {
  clearTimeout(autosaveTimer)
  return (saving = saving.catch(() => {}).then(writeCurrent))
}
async function writeCurrent() {
  const s = get()
  const dirty = s.saved !== s.p
  if (!s.loaded || !s.documentOpen || s.preview || (lastStored === s.p && lastDirty === dirty)) return
  if (holdRecovery) {
    if (dirty) throw Error('自动恢复文件不可读，请按 Ctrl + S 另存工程')
    return
  }
  update({ status: 'saving' })
  try {
    if (native) await writer.write(s.p, dirty, (pieces, index) => native.auto(pieces, index))
    else await webStore(serializeProject(s.p, dirty))
    lastStored = s.p
    lastDirty = dirty
    if (get().p === s.p) update({ status: 'saved' })
  } catch (e) {
    update({ status: 'error' })
    throw e
  }
}
export async function start() {
  if (native) {
    const info = await native.info()
    update({ info, background: info.background })
    native.onVisibility((mode) => {
      update({
        background: mode === 'hide',
        ...(mode === 'hide' ? { playing: false } : {}),
        ...(mode === 'watch' || mode === 'swarm'
          ? { watching: true, watchId: mode === 'swarm' ? '*' : undefined, hud: true, playing: false }
          : {}),
      })
    })
  }
  let resumed = false
  try {
    const text = await (native ? native.resume() : webStore())
    if (text) {
      const data = JSON.parse(text)
      const p = pixelizeLegacy(await prepare(await readStored(data)))
      lastDirty = data.unsaved === true
      install(p, undefined, false, lastDirty)
      lastStored = p
      resumed = true
      update({ status: 'saved' })
      if (lastDirty) notify('已恢复本机草稿 · Ctrl + S 保存为工程文件')
    }
  } catch (e) {
    try {
      if (native) await native.protectSession()
      else holdRecovery = true
    } catch {
      holdRecovery = true
    }
    notify('未能恢复上次的工程，旧草稿已保留：' + (e instanceof Error ? e.message : String(e)), true)
  }
  if (!resumed) {
    install(blank('未打开工程'))
    update({ documentOpen: false })
    lastStored = get().p
  }
  useStudioSubscribe()
  async function launch() {
    try {
      const file = await native?.launchFile()
      if (!file) return
      if (get().aiRunning || get().busy || get().modal || get().preview) {
        notify('请先结束当前操作，再打开 ' + file.name)
        return
      }
      await openText(file.text, file.token)
    } catch (e) {
      problem(e)
    }
  }
  native?.onLaunchFile(launch)
  await launch()
  if (native) {
    try {
      update({ linked: await native.connect() })
    } catch (e) {
      problem(e)
    } finally {
      finishBoot()
    }
  }
}
export async function flushBackground() {
  const s = get()
  if (!(await native?.windowMode('status'))?.background) throw Error('只能停止后台绘动，前台窗口请由用户关闭')
  if (s.busy || s.aiRunning || s.modal || s.preview || s.drawing?.live || s.team.some(working))
    throw Error('还有操作未完成。请先处理当前任务，必要时用 show 回到绘动。')
  update({ busy: true, playing: false })
  try {
    await auto()
    if (!(await native?.windowMode('status'))?.background || get().p !== s.p)
      throw Error('编辑器已回到前台或工程已变动')
    return { stopped: true }
  } finally {
    update({ busy: false })
  }
}
function useStudioSubscribe() {
  useStudio.subscribe((s, prev) => {
    if (s.p.name !== prev.p.name) document.title = s.p.name + ' · 绘动 Lilt'
    if (s.preview || (s.p === prev.p && s.saved === prev.saved && !prev.preview)) return
    clearTimeout(autosaveTimer)
    autosaveTimer = window.setTimeout(() => auto().catch(problem), 950)
  })
  document.title = get().p.name + ' · 绘动 Lilt'
  native?.onClose(async () => {
    const s = get()
    const live = s.team.some(working)
    if (s.background && (s.busy || s.aiRunning || s.preview || s.drawing?.live || s.modal || live)) {
      await native.windowMode('show')
    }
    if (
      (live || s.drawing?.live) &&
      !s.aiRunning &&
      !window.confirm('蜂群仍有任务在绘制。丢弃未提交的笔画并退出？')
    )
      return
    if (s.busy || s.aiRunning) {
      if (!window.confirm('仍在导出或请求 AI。确定停止并关闭绘动？')) return
    }
    if (s.preview) {
      if (!window.confirm('有一份 AI 预览没有应用。放弃预览并退出？')) return
      confirmPlan(false)
    }
    try {
      await auto()
    } catch {
      if (get().background) await native.windowMode('show')
      if (!window.confirm('自动保存失败。退出会丢失最近的修改。仍然退出？')) return
    }
    native.close()
  })
}
export function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
}
export async function save(as = false, embedded = false, gzip?: boolean) {
  if (!canChange()) return false
  const { p, token } = get()
  try {
    const text = serializeProject(embedded ? await portable(p) : p)
    if (native) {
      const result = await native.save(text, p.name, as ? undefined : token, gzip)
      if (!result) return false
      if (!embedded) update({ token: result.token, saved: p })
      if (!embedded) await register(p, result.path)
      notify(
        '已保存 · ' +
          result.name +
          (embedded ? ' · 内嵌工程 ' + (new Blob([text]).size / 1048576).toFixed(2) + ' MiB' : ''),
      )
    } else {
      download(await projectBlob(text, !!gzip), p.name + '.lilt')
      if (!embedded) update({ saved: p })
      notify('工程已下载')
    }
    return true
  } catch (e) {
    problem(e)
    return false
  }
}
let deferred: (() => void) | undefined
export function switchProject(run: () => void | Promise<void>) {
  if (!canChange()) return
  if (get().team.some(working)) {
    notify('请先完成或在蜂群中取消绘制，再切换工程', true)
    return
  }
  if (isDirty()) {
    deferred = run
    modal('saveFirst')
  } else return run()
}
export async function resumeSwitch(persist: boolean) {
  if (persist && !(await save())) return
  const next = deferred
  deferred = undefined
  modal()
  next?.()
}
export async function openProject() {
  if (!native) {
    pick('.lilt,.json')
    return
  }
  try {
    update({ playing: false, modal: undefined })
    const file = await native.open()
    if (!file) return
    await openText(file.text, file.token)
  } catch (e) {
    problem(e)
  }
}
async function openText(text: string, token?: string) {
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (raw?.commands) {
    if (raw.operations) throw Error('请分别提交演出指令和绘图操作')
    await modelCommands(raw.commands, typeof raw.title === 'string' ? raw.title : '', true)
    return
  }
  if (raw?.operations) {
    apply(parsePlan(text), true)
    return
  }
  const p = await readStored(raw)
  await switchProject(async () => {
    update({ busy: true, playing: false })
    try {
      await prepare(p)
      install(pixelizeLegacy(p), token)
    } catch (e) {
      problem(e)
    } finally {
      update({ busy: false })
    }
  })
}
export async function loadFile(file: File) {
  if (!canChange()) return
  update({ playing: false })
  try {
    if (/\.(mp4|m4v|mov|mkv|webm|avi)$/i.test(file.name)) {
      const source = native?.filePath(file)
      if (!source) throw Error('请在绘动桌面版导入视频')
      const layer = uid()
      if (
        await dispatchAsync({
          op: 'media',
          layer,
          create: file.name.slice(0, 96),
          file: source,
          start: get().time,
          extend: true,
        })
      ) {
        update({ selected: layer })
        notify('视频画面已链接 · 在 F2 分窗 → 素材片段调整时间')
      }
      return
    }
    if (isSound(file.name)) {
      const s = get(),
        a = await prepareSound(await wavFile(file), file.name)
      if (s.revision !== get().revision || s.documentId !== get().documentId)
        throw Error('工程已变化，请重新导入音频')
      edit('导入音频', (p) => attachSound(p, a), { modal: 'audio' }, true)
      return
    }
    if (/\.(lilt|json)$/i.test(file.name)) {
      await openText(await readProjectFile(file))
      return
    }
    if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
      const vectorFile = await importSvg(await file.text(), file.name.replace(/\.svg$/i, '') || '矢量图')
      update({ vectorFile, file: undefined, modal: 'import' })
      return
    }
    if (!/^image\/(png|jpeg|webp|avif|bmp|gif)$/.test(file.type))
      throw Error('请选择图片、.lilt 工程或 JSON 画稿')
    const src = await dataURL(file),
      id = uid()
    const im = await loadImage(id, src)
    if (native && file.type === 'image/png') rememberPath(im, native.filePath(file))
    update({
      file: { src, id, name: file.name.replace(/\.[^.]+$/, '') || '导入图片' },
      vectorFile: undefined,
      modal: 'import',
    })
  } catch (e) {
    problem(e)
  }
}
export function pick(
  accept = 'image/png,image/jpeg,image/webp,image/avif,image/bmp,image/svg+xml,.svg,.mp4,.m4v,.mov,.mkv,.webm,.avi,' +
    soundAccept,
) {
  if (!canChange()) return
  update({ playing: false, modal: undefined })
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = accept
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) void loadFile(f)
  }
  input.click()
}
