import { uid } from './core/model'

export type WorkProgress = { stage: string; frame: number; total: number; fraction: number }
type Task = {
  task: string
  taskId: string
  progress: WorkProgress
  cancelled?: string
  cancel: (reason?: string) => void
}
let active: Task | undefined
let desktop: { task: string; taskId: string } | undefined
export function markDesktop(task?: string) {
  desktop = task ? { task, taskId: uid() } : undefined
}
type Stamp = { documentId: string; revision: number }
type ReadState = Stamp & { busy: boolean }
type Ticket = {
  busy: () => boolean
  start: () => void
}
const queue: Ticket[] = []
const capacity = 8

export class WorkError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown>,
  ) {
    super(message)
  }
}

const stamp = ({ documentId, revision }: Stamp) => ({ documentId, revision })
export function checkRead(expected: Stamp, actual: Stamp) {
  if (expected.documentId === actual.documentId && expected.revision === actual.revision) return
  throw new WorkError('工程或版本已更改，未取图。请重新读取 state 后再请求。', {
    code: 'LILT_STALE',
    expected,
    actual: stamp(actual),
    canQueue: false,
  })
}

export function busyError(task = 'editor', readable = false, code = 'LILT_BUSY') {
  const status = jobStatus(true)
  const canQueue = readable && queue.length < capacity
  const names: Record<string, string> = {
    check: '检查',
    render: '导出',
    frames: '拼图',
    frame: '取图',
    plan: '重渲预估',
    hit: '追笔',
    guard: '返修核对',
    contacts: '接触检查',
    anchors: '接点导出',
    flash: '成片闪光检查',
    compare: '版本比对',
  }
  return new WorkError(
    (code === 'LILT_WAIT_TIMEOUT' ? '取图等待超时。' : '') +
      (active ? '已有' + (names[active.task] ?? '任务') + '正在进行。' : '当前预览、绘制或出片尚未结束。') +
      '请用 status 查看进度。' +
      (canQueue ? '取图可指定等待秒数。' : readable ? '取图队列已满，请稍后再试。' : ''),
    { ...status, task: active?.task ?? desktop?.task ?? task, code, canQueue },
  )
}

// Waiting clients own neither the active job nor the document. Only the
// original caller's disconnect can remove its ticket. No implicit aborts.
export function wakeReads() {
  if (!active && queue.length && !queue[0].busy()) queue.shift()!.start()
}

export function readTurn<T>(
  get: () => ReadState,
  requested: Partial<Stamp>,
  seconds: number,
  subscribe: ((cancel: (reason?: string) => void) => void) | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 120) throw Error('取图等待范围为 0 到 120 秒')
  const now = get()
  const expected = {
    documentId: requested.documentId ?? now.documentId,
    revision: requested.revision ?? now.revision,
  }
  checkRead(expected, now)
  if (!active && !now.busy && !queue.length) return run()
  if (!seconds || queue.length >= capacity) throw busyError('editor', true)
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + seconds * 1000
    const expired = () => busyError('editor', true, 'LILT_WAIT_TIMEOUT')
    const ticket: Ticket = {
      busy: () => get().busy,
      start: () => {
        clearTimeout(timer)
        try {
          if (Date.now() > deadline) throw expired()
          checkRead(expected, get())
          // Reserve the renderer in this same turn, before another job can enter.
          run().then(resolve, reject).finally(wakeReads)
        } catch (error) {
          reject(error)
          queueMicrotask(wakeReads)
        }
      },
    }
    const drop = (reason?: string) => {
      const at = queue.indexOf(ticket)
      if (at < 0) return
      clearTimeout(timer)
      queue.splice(at, 1)
      reject(reason === 'timeout' ? expired() : Error('取图请求已断开'))
      queueMicrotask(wakeReads)
    }
    const timer = setTimeout(() => drop('timeout'), seconds * 1000)
    queue.push(ticket)
    subscribe?.(drop)
  })
}

export function jobStatus(busy = false) {
  const reads = { queuedReads: queue.length, readQueueLimit: capacity, canQueue: queue.length < capacity }
  return active
    ? {
        ...reads,
        busy: true,
        task: active.task,
        taskId: active.taskId,
        cancellable: true,
        progress: active.progress,
        stopping: !!active.cancelled,
      }
    : {
        ...reads,
        busy,
        taskId: busy ? (desktop?.taskId ?? null) : null,
        task: busy ? (desktop?.task ?? 'editor') : null,
        progress: null,
        cancellable: false,
      }
}

export function abortJob(id?: string) {
  if (!active) return { stopping: false, reason: '没有可停止的导出或检查' }
  if (id && id !== active.taskId) throw Error('任务已经更换，请先查看 status')
  active.cancel('abort')
  return { stopping: true, task: active.task, taskId: active.taskId }
}

// Checks read the immutable project captured at request start. Reserve the
// renderer for a single heavy task without locking edits to a newer revision.
export async function runJob<T>(
  task: string,
  total: number,
  subscribe: ((fn: (reason?: string) => void) => void) | undefined,
  notify: ((p: WorkProgress) => void) | undefined,
  run: (
    report: (fraction: number, stage: string, frame?: number, total?: number) => void,
    reason: () => string | undefined,
  ) => Promise<T>,
) {
  if (active) throw busyError()
  const job: Task = {
    task,
    taskId: uid(),
    progress: { stage: '准备', fraction: 0, frame: 0, total },
    cancel(reason) {
      if (active !== job || job.cancelled) return
      job.cancelled = reason || 'abort'
      if (task === 'render') void window.lilt?.movie('reset').catch(() => {})
      if (task === 'flash') void window.lilt?.media('abortFlash', { id: job.taskId }).catch(() => {})
    },
  }
  active = job
  subscribe?.(job.cancel)
  const report = (fraction: number, stage: string, frame = Math.floor(fraction * total), length = total) => {
    job.progress = {
      stage,
      frame: Math.round(frame),
      total: length,
      fraction: Math.min(1, Math.max(0, fraction)),
    }
    notify?.(job.progress)
    if (job.cancelled && task !== 'check' && task !== 'flash')
      throw Error(job.cancelled === 'timeout' ? '任务长时间无进展，已停止' : '已停止任务')
  }
  try {
    report(0, '准备')
    return await run(report, () => job.cancelled)
  } finally {
    if (active === job) {
      active = undefined
      queueMicrotask(wakeReads)
    }
  }
}

export function checkFlashFile(
  file: string,
  range: { from?: number; to?: number } = {},
  subscribe?: Parameters<typeof runJob>[2],
  notify?: Parameters<typeof runJob>[3],
) {
  const native = window.lilt
  if (!native) throw Error('请在桌面版用本机 FFmpeg 检查成片')
  return runJob('flash', 1, subscribe, notify, async (report, reason) => {
    const id = active!.taskId
    if (reason()) throw Error('已取消成片检查')
    const release = native.onMediaProgress((key, n, total) => {
      if (key === id) report(n / total, '检查成片闪光', n, total)
    })
    try {
      return (await native.media('flash', {
        id,
        file,
        from: range.from,
        to: range.to,
      })) as import('./core/ink/flash-report').FlashReport
    } finally {
      release()
    }
  })
}
