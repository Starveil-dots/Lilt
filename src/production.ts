import { produce } from 'immer'
import { seekSequence } from './core/ink/program'
import { waitFrame } from './core/png'
import { showCommandPreview } from './studio'
import { requestReview, writeNote } from './core/review'
import { get, update, replace, problem, notify, editingGesture, type Studio } from './studio'
import { working } from './core/swarm'
import { execute, executeAsync, queryProject, type Query, type StudioCommand } from './core/production/edit'
import { type Project, uid } from './core/model'
import { selectiveRevert, publicReceipt } from './core/production/revert'
import type { RemoteRequest } from './desktop'
import { type Scope, shotCamera, shotFrame, productionView, readyFrame } from './core/production/cuts'
import { autoLip, addSound } from './core/production/audio'
import { clipID } from './core/production/data'
import { readInk, inkTopics, anchorRange } from './core/ink/inspect'
import { prepareText } from './core/ink/type-edit'
import { clipProject } from './core/clips'
import { library, preloadOperation, assetUse, dependencies } from './library'
import { listAssets } from './core/production/references'
import { assetsIndex, projectIndex, searchIndex } from './core/production/find'
import { influence, readContext } from './core/production/scope'
import { warningText } from './core/production/shot-clock'
import { busyError, WorkError } from './remote-work'
import { voiceWarnings, stale } from './core/production/voice'
import { z } from 'zod'

function checkReady(s: Studio, linked: boolean) {
  changeAllowed(get())
  if (s.revision !== get().revision || (linked && !get().linked)) throw Error('工程或连接已变化，请重新读取')
}
export async function importSound(
  src: string,
  name: string,
  options: unknown,
  action?: string,
  linked = false,
) {
  const s = get()
  changeAllowed(s)
  const added = await addSound(clipProject(s.p, action), src, name, options)
  checkReady(s, linked)
  commitProduction('添加声音片段', clipProject(added.p, clipID(s.p)))
  const staleVoices = voiceWarnings(added.p)
  const staleMouths = added.p.production?.mouths?.filter((m) => stale(added.p, m)).map((m) => m.layer)
  if (staleVoices.length || staleMouths?.length)
    notify('录音已更换，原口型仍保留。请在制作台核对开度与锁闭区间。')
  return { revision: get().revision, id: added.id, staleVoices, staleMouths }
}
export async function lips(op: unknown, action?: string, linked = false, agent?: string) {
  const s = get()
  changeAllowed(s)
  const { p, changes } = await autoLip(clipProject(s.p, action), op)
  checkReady(s, linked)
  const who = agent ? { agent, id: uid(), action: clipID(p) } : undefined
  commitProduction('对白口型', clipProject(p, clipID(s.p)), who)
  return { revision: get().revision, documentId: s.documentId, id: who?.id, changes }
}

export function changeAllowed(s: Studio) {
  if (s.preview || s.busy || s.aiRunning || s.team.some(working))
    throw busyError(s.preview ? 'preview' : s.busy ? 'editor' : 'drawing')
}
export function commitProduction(
  label: string,
  p: Project,
  member?: { agent: string; id: string; action: string },
) {
  const s = get()
  if (p === s.p) return false
  if (
    !replace(label, p, {
      records: member
        ? [
            ...s.records,
            { ...member, title: label, revision: s.revision + 1, before: s.p, after: p, layers: [] },
          ]
        : s.records,
      time: Math.min(p.frames - 1, s.time),
      ...(member && p.layers.some((l) => l.live?.program)
        ? { drawing: undefined, primaryWork: undefined }
        : {}),
      pinId: undefined,
      shape: -1,
      node: -1,
      selection: undefined,
      selected: p.layers.some((l) => l.id === s.selected) ? s.selected : p.layers[0].id,
      channel: 'x',
    })
  )
    throw Error('未能提交修改')
  return true
}
export function executeHere(ops: unknown, action?: string, title?: string, agent?: string) {
  const s = get()
  changeAllowed(s)
  return finishExecution(s, execute(s.p, ops, action), action, title, agent)
}
function finishExecution(
  s: Studio,
  result: ReturnType<typeof execute>,
  action?: string,
  title?: string,
  agent?: string,
) {
  const { p, label, results, warnings, brushWarnings } = result
  const who = agent ? { agent, id: uid(), action: clipID(clipProject(s.p, action)) } : undefined
  const changed = commitProduction(title || label, p, who)
  if (warnings.length) notify(warningText(warnings[0]))
  else if (brushWarnings.length) notify(brushWarnings[0].label)
  return {
    revision: get().revision,
    documentId: s.documentId,
    changed,
    results,
    warnings: [...warnings, ...brushWarnings],
    id: changed ? who?.id : undefined,
  }
}
export async function modelCommands(data: unknown, title: string, preview: boolean, noteId?: string) {
  const s = get()
  const ensure = () => {
    const t = get()
    if (
      t.busy ||
      t.preview ||
      editingGesture() ||
      t.drawing?.live ||
      t.team.some(working) ||
      t.documentId !== s.documentId ||
      t.revision !== s.revision ||
      t.modal !== s.modal
    )
      throw Error('工程已变化或仍有画师作画。请核对指令后重新提交。')
  }
  ensure()
  await preloadOperation(s.p, data)
  const ops = await prepareText(s.p, data, s.revision)
  ensure()
  const result = await executeAsync(s.p, ops, undefined, ensure)
  ensure()
  const name = title || result.label
  const warning = result.warnings.length
    ? warningText(result.warnings[0])
    : (result.brushWarnings[0]?.label ??
      result.results.find(
        (v): v is { warning: string } =>
          !!v && typeof v === 'object' && 'warning' in v && typeof v.warning === 'string',
      )?.warning)
  if (preview) {
    showCommandPreview(result.p, name, noteId)
    if (warning) notify(warning)
    return
  }
  if (s.p === result.p) return
  const review = noteId && requestReview(result.p, noteId, name)
  const p = review ? produce(result.p, (d) => writeNote(d, review)) : result.p
  commitProduction(name, p, { agent: '内置画师', action: clipID(p), id: uid() })
  if (noteId) update({ noteId, tool: 'note' })
  return warning
}
export async function dispatchAsync(cmd: StudioCommand | StudioCommand[], title?: string) {
  const s = get()
  try {
    changeAllowed(s)
    await preloadOperation(s.p, cmd)
    const ops = await prepareText(s.p, cmd, s.revision)
    checkReady(s, false)
    const result = await executeAsync(s.p, ops, undefined, () => checkReady(s, false))
    checkReady(s, false)
    return finishExecution(s, result, undefined, title)
  } catch (error) {
    problem(error)
  }
}
export function dispatch(cmd: StudioCommand | StudioCommand[], title?: string) {
  try {
    const result = executeHere(cmd, undefined, title)
    if (!result.changed) notify('没有变化')
    return result
  } catch (e) {
    problem(e)
  }
}
export function revertSubmission(request: { id?: string; agent?: string }) {
  const s = get()
  changeAllowed(s)
  if (editingGesture() || s.modal) throw Error('请先完成当前操作')
  const { p, records, agent, ids } = selectiveRevert(s.p, s.records, request, s.revision + 1)
  if (
    !replace('单独撤回 · ' + agent, p, {
      records,
      selected: p.layers.some((l) => l.id === s.selected) ? s.selected : p.layers[0].id,
      pinId: undefined,
      shape: -1,
      node: -1,
      channel: 'x',
      selection: undefined,
      noteId: undefined,
    })
  )
    throw Error('撤回未提交')
  return { revision: get().revision, documentId: s.documentId, agent, ids }
}
export function openHistory() {
  const s = get()
  if (s.busy || s.modal || s.preview) return
  update({
    desk: true,
    deskPage: 'history',
    watching: false,
    hud: true,
    playing: false,
    renderScope: undefined,
  })
}
export type InkPage = Exclude<Studio['deskPage'], 'history' | undefined>
export function openInk(page?: InkPage) {
  const s = get()
  if (s.busy || s.modal || s.preview) return
  if (!page && s.desk && s.deskPage && s.deskPage !== 'history') return openDesk()
  const l = s.p.layers.find((l) => l.id === s.selected)?.live
  const deskPage =
    page ??
    (l?.program && !Object.keys(l.program.cards ?? {}).length
      ? 'programs'
      : l?.cord
        ? 'cords'
        : l?.text
          ? 'lyrics'
          : 'art')
  update({ desk: true, deskPage, watching: false, hud: true, playing: false, renderScope: undefined })
}
export function openMainDesk() {
  const s = get()
  if (s.busy || s.modal || s.preview) return
  if (s.desk && s.deskPage && s.deskPage !== 'history') update({ deskPage: undefined, renderScope: undefined })
  else openDesk()
}
export function openDesk() {
  const s = get()
  if (s.busy || s.modal || s.preview) return
  update({
    desk: !s.desk,
    deskPage: undefined,
    watching: false,
    hud: true,
    playing: false,
    renderScope: undefined,
  })
}
export function outputScope(scope: Scope, time: number) {
  update({ modal: 'export', renderScope: { ...scope, time }, playing: false })
}
async function inspect(
  s: Studio,
  o: Query = {},
  aborted?: () => boolean,
  report?: (n: number, label: string, f: number, total: number) => void,
) {
  async function history(p: Project, t: number, shot?: unknown) {
    if (!o.topic || !['programs', 'anchors', 'performance', 'cords', 'context'].includes(o.topic)) return
    if (!Number.isFinite(t) || t < 0 || t >= p.frames) return
    let tick = performance.now()
    for (const _ of seekSequence(p, t, shot)) {
      if (performance.now() - tick >= 45) {
        await waitFrame()
        if (aborted?.()) throw Error('已取消查询')
        tick = performance.now()
      }
    }
  }
  const { p } = s
  const span = o.from !== undefined || o.to !== undefined
  if (span && o.topic !== 'context' && o.topic !== 'anchors')
    throw Error((o.topic ?? 'overview') + ' 不支持区间查询，请去掉 from / to')
  if (o.format !== undefined && o.format !== 'json' && o.format !== 'tsv')
    throw Error('查询格式仅支持 json 或 tsv')
  if (o.format === 'tsv' && o.topic !== 'anchors') throw Error('只有 anchors 可导出 TSV')
  if (o.film && o.topic !== 'anchors') throw Error('只有接点查询支持 film，拍表用 query beats 的 film 字段')
  if (o.topic === 'anchors' && (span || o.format === 'tsv'))
    return anchorRange(
      productionView(clipProject(p, o.action), { film: o.film, shot: o.shot }),
      o,
      aborted,
      report,
    )
  if (o.limit !== undefined && (!Number.isSafeInteger(o.limit) || o.limit <= 0)) throw Error('数量应为正整数')
  if (o.topic === 'history')
    return s.records
      .filter((v) => (!o.text || v.agent.includes(o.text)) && (!o.id || v.id === o.id))
      .slice()
      .reverse()
      .slice(0, o.limit)
      .map(publicReceipt)
  if (o.topic === 'search') {
    const project = projectIndex(p, o.action ? clipID(clipProject(p, o.action)) : undefined)
    const assets = assetsIndex(await listAssets())
    return searchIndex([...project, ...assets], o.text ?? o.id ?? '', o.limit)
  }
  if (
    (o.shot || o.film) &&
    o.topic &&
    [...inkTopics, 'style', 'letters', 'beats', 'grades', 'voices', 'panels', 'audio', 'media'].includes(
      o.topic,
    )
  ) {
    const view = productionView(clipProject(p, o.action), { shot: o.shot, film: o.film }),
      at = o.time ?? 0
    if (!Number.isFinite(at) || at < 0 || at >= view.frames) throw Error('查询时间超出镜头')
    await readyFrame(view, at)
    const { p: scene, t, shot } = shotFrame(view, at)
    await history(scene, t, shot)
    const req = { ...o, action: undefined, time: t }
    if (inkTopics.includes(o.topic)) return readInk(scene, o.topic, req, view, at)
    if (o.topic === 'grades')
      return [
        ...(scene.production?.flat?.grades.filter((g) => !g.shot && g.clip === clipID(scene)) ?? []),
        ...(p.production?.flat?.grades.filter((g) => g.shot === o.shot) ?? []),
      ]
    return queryProject(scene, req)
  }
  if (o.topic === 'camera' && o.shot) {
    const view = productionView(p, { shot: o.shot })
    await readyFrame(view, 0)
    const { p: source, shot } = shotFrame(view, 0)
    return shotCamera(source, shot!, view.fps) ?? null
  }
  if (!o.shot && o.time !== undefined) await history(clipProject(p, o.action), o.time)
  if (o.topic === 'context') return readContext(p, o, s.selected)
  if (o.topic === 'impact') {
    const local = influence(p, o.id ?? o.layers?.[0] ?? s.selected, o.action)
    const current = dependencies(p).filter((v) => v.id === local.asset)
    const saved = await assetUse(local.asset)
    return { ...local, current, saved }
  }
  return queryProject(p, o)
}
export async function productionRequest(
  req: RemoteRequest,
  aborted?: () => boolean,
  progress?: (fraction: number, stage: string, frame: number, total: number) => void,
) {
  const s = get()
  if (req.cmd === 'query') {
    const o = req.payload as Query
    const data = await inspect(s, o, aborted, progress)
    return { documentId: s.documentId, revision: s.revision, data }
  }
  if (req.cmd === 'library') {
    const topic = req.topic ?? 'list'
    if (!['list', 'refs', 'usage', 'publish'].includes(topic) && req.revision === undefined)
      throw Error('修改引用前请先读 state 并带上 revision')
    if (s.modal && !['list', 'refs', 'usage'].includes(topic)) throw Error('请先完成当前对话框')
    const data = await library(topic, req.payload, req.project, true)
    const current = ['list', 'refs', 'usage', 'publish'].includes(topic) ? s : get()
    return {
      revision: current.revision,
      documentId: current.documentId,
      data,
      ...(data && typeof data === 'object' && 'warnings' in data ? { warnings: data.warnings } : {}),
    }
  }
  if (s.modal || editingGesture()) throw busyError(s.modal === 'export' ? 'desktop-render' : 'editor')
  if (req.revision === undefined) throw Error('请先读取 state，提交制作操作时带上 revision')
  if (req.cmd === 'revert') return revertSubmission({ id: req.id, agent: req.agent })
  const one = Array.isArray(req.payload) && req.payload.length === 1 ? req.payload[0] : req.payload
  if (req.agent !== undefined && (!req.agent.trim() || req.agent.length > 64))
    throw Error('请使用 1–64 字的成员名')
  const who = req.agent?.trim() || '制作台 AI'
  if (req.guard && one?.op === 'lip') throw Error('口型粗排请单独提交，不使用程序层返修窗')
  if (one?.op === 'lip') return lips(one, req.action, true, who)
  await preloadOperation(s.p, req.payload)
  const ops = await prepareText(
    clipProject(s.p, req.action),
    req.payload,
    s.revision,
    req.guard ? undefined : req.project,
  )
  const ensure = () => {
    if (aborted?.()) throw Error('制作指令已取消，未提交')
    checkReady(s, true)
    if (editingGesture() || get().modal !== s.modal) throw Error('编辑状态已变化，未提交')
  }
  ensure()
  const result = await executeAsync(s.p, ops, req.action, ensure)
  ensure()
  if (req.guard !== undefined) {
    const guard = z
      .strictObject({
        layer: z.string().min(1),
        from: z.int().nonnegative(),
        to: z.int().positive(),
        tolerance: z.number().min(0).max(255).default(0),
        film: z.boolean().optional(),
        baseline: z.enum(['current', 'previous', 'file']).default('current'),
      })
      .parse(req.guard)
    const base = guard.baseline === 'previous' ? s.past.at(-1)?.p : s.p
    if (!base || (guard.baseline === 'file' && !req.project)) throw Error('找不到返修基线')
    const { compare } = await import('./core/production/review-images')
    const r = await compare(
      base,
      guard.baseline === 'file' ? req.project! : '',
      { allow: [guard.from, guard.to], layer: guard.layer, tolerance: guard.tolerance },
      { film: guard.film },
      (n, label, f, t) => {
        ensure()
        progress?.(n, label, f, t)
      },
      req.action,
      result.p,
    )
    ensure()
    const bounds = r.guard!.outside
    if (bounds.count)
      throw new WorkError(
        '已拦截本次提交：' +
          guard.layer +
          ' 窗外变化 ' +
          bounds.count +
          ' 帧，首尾 F' +
          bounds.first +
          ' / F' +
          bounds.last,
        { code: 'LILT_OUTSIDE_RANGE', guard: r.guard, documentId: s.documentId, revision: s.revision },
      )
    return { ...finishExecution(s, result, req.action, req.name, who), guard: r.guard }
  }
  return finishExecution(s, result, req.action, req.name, who)
}
