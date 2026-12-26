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

export function jobStatus(busy = false) {
  return active
    ? {
        busy: true,
        task: active.task,
        taskId: active.taskId,
        progress: active.progress,
        stopping: !!active.cancelled,
      }
    : { busy, task: null, progress: null }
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
  if (active) throw Error('已有导出或检查正在进行。请用 status 查看进度或用 abort 停止任务。')
  const job: Task = {
    task,
    taskId: uid(),
    progress: { stage: '准备', fraction: 0, frame: 0, total },
    cancel(reason) {
      if (active !== job || job.cancelled) return
      job.cancelled = reason || 'abort'
      if (task === 'render') void window.lilt?.movie('reset').catch(() => {})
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
    if (job.cancelled && task !== 'check')
      throw Error(job.cancelled === 'timeout' ? '任务长时间无进展，已停止' : '已停止任务')
  }
  try {
    report(0, '准备')
    return await run(report, () => job.cancelled)
  } finally {
    if (active === job) active = undefined
  }
}
