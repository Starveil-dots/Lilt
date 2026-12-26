import { produce } from 'immer'
import { requestReview, writeNote } from './core/review'
import {
  type Base,
  type Assignment,
  type Work,
  working,
  beginWork,
  extendWork,
  assertAvailable,
  mergeWork,
  publicWork,
  stopped,
  leaseMs,
  Clash,
} from './core/swarm'
import { drawingEnd, releaseDrawing } from './core/drawing'
import { type Plan, explain } from './core/plan'
import { current } from './core/clips'
import { get, update, useStudio, replace, target, editingGesture, type Studio } from './studio'

type Job = Assignment & { revision?: number; documentId?: string }
const versions = new Map<number, Base>()
let expiry: number | undefined
const snapshot = (s: Studio): Base => ({
  documentId: s.documentId,
  revision: s.revision,
  p: s.p,
  focus: target(s),
})

function readBase(s: Studio, job: Job) {
  if (job.documentId !== undefined && s.documentId !== job.documentId)
    throw Error('已切换工程，请重新读取 state')
  if (job.revision === undefined || job.revision === s.revision) return snapshot(s)
  const found = versions.get(job.revision)
  if (!found || found.documentId !== s.documentId) throw Error('版本已过期，请重新读取 state')
  return found
}
function remember(team: Work[], entry: Work) {
  const recent = team.filter(
    (w) => w.id !== entry.id && (working(w) || !entry.named || entry.agent !== w.agent),
  )
  const keep = new Set(recent.filter((w) => !working(w)).slice(-11))
  return [...recent.filter((w) => working(w) || keep.has(w)), entry]
}
export function activeWork(s: Studio) {
  return s.team.find((w) => w.id === s.primaryWork) ?? s.team.findLast(working)
}
export function reportTeam(s: Studio) {
  return {
    documentId: s.documentId,
    revision: s.revision,
    project: s.p.name,
    active: s.team.filter(working).length,
    members: s.team.map((w) => ({
      ...publicWork(w),
      reverted: s.records.find((r) => r.id === w.id)?.reverted,
    })),
  }
}
export function findWork(token: string | undefined, owner?: string) {
  const w = get().team.find((w) => w.drawing.id === token)
  if (!w || owner !== w.owner) throw Error('没有属于此客户端的画稿，请核对 strokeId')
  return w
}
export function removeWork(id: string) {
  const s = get()
  const w = s.team.find((w) => w.id === id)
  if (!w) return
  update({
    team: s.team.filter((w) => w.id !== id),
    primaryWork: s.primaryWork === id ? undefined : s.primaryWork,
    watchId: s.watchId === id ? '*' : s.watchId,
  })
}
export function cancelExternal() {
  const s = get()
  update({ team: s.team.filter((w) => w.model || !working(w)), linked: false })
}
function blocked(w: Work, error: unknown) {
  const conflict = stopped(w, explain(error))
  update({ team: remember(get().team, conflict), primaryWork: conflict.id })
}
function ensureRunning(w: Work) {
  if (!working(w)) throw Error(w.conflict || '这份画稿已提交')
  if (w.documentId !== get().documentId || !get().team.includes(w)) throw Error('工作台会话已更改')
  if (w.updated + leaseMs <= Date.now()) {
    const err = Error('任务空闲过久，锁已释放，请重新读取 state')
    blocked(w, err)
    throw err
  }
}
function verify(w: Work) {
  const s = get()
  assertAvailable(w, s.team)
  return mergeWork(s.p, s.revision, w)
}
function editable() {
  const s = get()
  if (s.preview || s.busy || editingGesture() || (s.modal && s.modal !== 'ai'))
    throw Error('编辑器正在编辑、预览或导出，稍后再提交')
  return s
}
export function startWork(job: Job) {
  const s = get()
  if (s.busy || s.preview) throw Error('工程正在切换、预览或导出')
  const w = beginWork(readBase(s, job), job)
  verify(w)
  update({ team: remember(s.team, w), primaryWork: w.id, drawing: s.drawing?.live ? s.drawing : undefined })
  return w
}
export function feedWork(w: Work, plan?: Plan) {
  ensureRunning(w)
  let next = w
  try {
    next = plan ? extendWork(w, plan) : { ...w, updated: Date.now() }
    verify(next)
  } catch (e) {
    if (e instanceof Clash) blocked(next, e)
    else {
      if (next !== w) releaseDrawing(next.drawing, false)
      removeWork(w.id)
    }
    throw e
  }
  update({ team: get().team.map((v) => (v.id === w.id ? next : v)), primaryWork: w.id })
  return next
}
function publish(w: Work, noteId?: string) {
  const s = editable()
  if (!w.drawing.steps.length) throw Error('请先添加绘图指令')
  let p
  try {
    p = verify(w)
    if (noteId && w.model && p !== s.p) {
      const review = requestReview(p, noteId, w.drawing.title)
      p = produce(p, (d) => writeNote(d, review))
    }
  } catch (e) {
    blocked(w, e)
    throw e
  }
  const d = w.drawing,
    end = drawingEnd(d)
  const changed = p !== s.p
  const result = s.revision + Number(changed)
  const completed = { ...w, result, updated: Date.now(), drawing: { ...d, live: false } }
  const team = remember(s.team, completed)
  const meta = { team, primaryWork: w.id, drawing: s.drawing?.live ? s.drawing : undefined }
  if (changed) {
    // Named workers never change the human's current layer, clock or action.
    const keep =
      !w.model &&
      (w.named || w.action !== current(s.p).action.id || s.team.some((v) => v.id !== w.id && working(v)))
    const focus = keep
      ? { playing: s.playing }
      : {
          selected: end.selected,
          pinId: end.pinId,
          channel: 'x' as const,
          tool: noteId ? ('note' as const) : ('move' as const),
          ...(w.model ? { time: Math.min(d.before.time, p.frames - 1) } : {}),
          ...(noteId ? { noteId } : {}),
        }
    const label = (w.named ? w.agent + ' · ' : '') + d.title
    const records = [
      ...s.records,
      {
        id: w.id,
        agent: w.agent,
        title: d.title,
        action: w.action,
        revision: result,
        layers: w.locks,
        before: s.p,
        after: p,
      },
    ]
    if (!replace(label, p, { ...meta, records, ...focus, shape: -1, node: -1, selection: undefined }))
      throw Error('提交失败，工程未改变')
  } else update(meta)
  return {
    id: w.id,
    agent: w.agent,
    title: d.title,
    notices: d.steps.flatMap((s) => s.notices ?? []),
    revision: result,
    baseRevision: w.baseRevision,
    merged: s.revision !== w.baseRevision,
    changed,
    documentId: w.documentId,
  }
}
export function submitWork(w: Work, options: { title?: string; noteId?: string } = {}) {
  ensureRunning(w)
  if (options.title) w = { ...w, drawing: { ...w.drawing, title: options.title } }
  return publish(w, options.noteId)
}
export function applyWork(job: Job, plan: Plan) {
  const s = editable()
  const item = beginWork(readBase(s, job), { ...job, title: plan.title })
  assertAvailable(item, s.team)
  const w = extendWork(item, plan)
  return publish(w)
}

function schedule(team: Work[]) {
  clearTimeout(expiry)
  const next = team.filter(working).reduce((t, w) => Math.min(t, w.updated + leaseMs), Infinity)
  if (Number.isFinite(next))
    expiry = window.setTimeout(
      () => {
        const now = Date.now()
        update({
          team: get().team.map((w) =>
            working(w) && w.updated + leaseMs <= now ? stopped(w, '任务空闲超过 10 分钟，已自动释放图层') : w,
          ),
        })
      },
      Math.max(0, next - Date.now()),
    )
}
useStudio.subscribe((s, old) => {
  if (old.documentId !== s.documentId) versions.clear()
  else if (s.revision !== old.revision && !old.preview) {
    versions.set(old.revision, snapshot(old))
    if (versions.size > 64) versions.delete(versions.keys().next().value!)
  }
  if (s.team !== old.team) {
    for (const prior of old.team)
      if (!s.team.some((w) => w.id === prior.id)) releaseDrawing(prior.drawing, prior.result !== undefined)
    schedule(s.team)
  }
  if (s.p === old.p || s.preview || !s.team.some(working)) return
  let change = false
  const team = s.team.map((w) => {
    if (!working(w)) return w
    try {
      if (w.model && s.team === old.team && s.revision !== old.revision)
        throw Error('编辑过程中工程已改变，请核对后再发送')
      mergeWork(s.p, s.revision, w)
      return w
    } catch (e) {
      change = true
      return stopped(w, explain(e))
    }
  })
  if (change) update({ team })
})
