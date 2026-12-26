import { type Project, projectSpec } from '../model'
import { clipProject, actions } from '../clips'
import { clipID } from './data'
import type { Claim } from '../swarm'
import { validateProduction } from './edit'

// Snapshots share the immutable editor roots. Never put them in the .lilt
// file, the catalog, or the JSON sent to a client.
export type Receipt = {
  id: string
  agent: string
  title: string
  action: string
  revision: number
  layers: Claim[]
  before: Project
  after: Project
  reverted?: number
}
export function publicReceipt({ before, after, ...summary }: Receipt) {
  return summary
}

type Dict = Record<string, unknown>
const object = (v: unknown): v is Dict => v != null && typeof v === 'object' && !Array.isArray(v)
const keys = (a: Dict, b: Dict) => new Set([...Object.keys(a), ...Object.keys(b)])
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
  if (object(a) && object(b)) {
    for (const k of keys(a, b)) if (!same(a[k], b[k])) return false
    return true
  }
  return false
}
function clash(where: string): never {
  throw Error('不能单独撤回：' + where + ' 有后续修改，请先核对。工程未改变')
}
function rowKey(v: unknown) {
  if (!object(v)) return
  if (typeof v.id === 'string') return v.id
  if (object(v.action) && typeof v.action.id === 'string') return v.action.id
  if (typeof v.t === 'number') return v.t
  if (typeof v.layer === 'string') return v.layer
  if (typeof v.group === 'string' && v.at !== undefined) return [v.clip, v.group, v.at].join('/')
  if (typeof v.name === 'string') return v.name
}
function index(a: unknown[]) {
  const map = new Map<string | number, unknown>()
  for (const v of a) {
    const key = rowKey(v)
    if (key === undefined || map.has(key)) return
    map.set(key, v)
  }
  return map
}
function reverseList(a: unknown[], b: unknown[], live: unknown[], path: string): unknown[] {
  const before = index(a),
    after = index(b),
    now = index(live)
  if (before && after && now) {
    const orig = [...before.keys()],
      commit = [...after.keys()],
      head = [...now.keys()]
    const shared = orig.filter((id) => after.has(id))
    const orderChanged = !same(
      shared,
      commit.filter((id) => before.has(id)),
    )
    // Sorting a time track below is safe; changing stack order never silently
    // moves a newly added layer in front of something it used to be behind.
    if (orderChanged && !same(commit, head)) clash(path + ' 的顺序')
    for (const id of new Set([...orig, ...commit])) {
      const old = before.get(id),
        made = after.get(id)
      if (same(old, made)) continue
      const value = inverse(old, made, now.get(id), path + '[' + id + ']', false)
      if (value === undefined) now.delete(id)
      else now.set(id, value)
    }
    const order = orderChanged ? orig : head.filter((id) => now.has(id))
    for (const [i, id] of orig.entries()) {
      if (!now.has(id) || order.includes(id)) continue
      const right = orig.slice(i + 1).find((s) => order.includes(s))
      order.splice(right === undefined ? order.length : order.indexOf(right), 0, id)
    }
    if (order.every((v) => typeof v === 'number')) order.sort((x, y) => Number(x) - Number(y))
    return order.map((k) => now.get(k))
  }
  // Paths have no ids. An append can be removed while retaining later strokes.
  // Prefer object identity so two identical strokes from different artists
  // cannot cause an earlier, still wanted stroke to disappear.
  if (
    (path.endsWith('.paths') || path.endsWith('.retouch')) &&
    a.length < b.length &&
    a.every((v, i) => same(v, b[i]))
  ) {
    const kept = live.slice()
    for (let i = b.length - 1; i >= a.length; i--) {
      const pos = kept.indexOf(b[i])
      if (pos >= 0) kept.splice(pos, 1)
      else if (same(kept[i], b[i]) && b.slice(0, i).every((v, j) => same(v, kept[j]))) kept.splice(i, 1)
      else clash(path + ' 的笔画 ' + (i + 1))
    }
    return kept
  }
  if (a.length === b.length && live.length >= b.length) {
    return live.map((v, i) => (i < b.length ? inverse(a[i], b[i], v, path + '[' + i + ']', false) : v))
  }
  return clash(path)
}
// Invert only the delta that actually reached the shared canvas, not all
// differences from the agent's (possibly much older) private base.
function inverse(a: unknown, b: unknown, c: unknown, path: string, container = true): unknown {
  if (same(a, b) || same(a, c)) return c
  if (same(b, c)) return a
  if (container && a === undefined) {
    if (Array.isArray(b) && Array.isArray(c)) a = []
    else if (object(b) && object(c) && !('id' in b)) a = {}
  }
  if (Array.isArray(a) && Array.isArray(b) && Array.isArray(c)) return reverseList(a, b, c, path)
  if (object(a) && object(b) && object(c)) {
    const out = { ...c }
    for (const k of keys(a, b)) {
      if (same(a[k], b[k])) continue
      const v = inverse(a[k], b[k], c[k], path + '.' + k)
      if (v === undefined) delete out[k]
      else out[k] = v
    }
    return out
  }
  return clash(path)
}
function undoOne(p: Project, r: Receipt) {
  const active = clipID(p),
    id = clipID(r.before)
  const cur = clipProject(p, id)
  const after = clipProject(r.after, id)
  let before = r.before
  // Schema upgrades are not artwork. A later editor can be using v3 even
  // when the contribution was the first one to add a v2 marker or v3 rig.
  if (cur.version !== after.version || (cur.production && cur.production !== after.production)) {
    before = { ...before, version: after.version }
    if (!before.production && after.production)
      before.production = { id: after.production.id, exposures: [], shots: [], cameras: {} }
  }
  const result = inverse(before, after, cur, '工程') as Project
  return clipProject(result, active)
}
export function selectiveRevert(
  p: Project,
  records: Receipt[],
  request: { id?: string; agent?: string },
  revision: number,
) {
  const { id, agent } = request
  if (!id && !agent) throw Error('请指定提交编号或成员名')
  const matches = records.filter((r) => !r.reverted && (!id || r.id === id) && (!agent || r.agent === agent))
  if (!matches.length) throw Error('未找到可撤回的提交，请查看本次工程的历史')
  let out = p
  for (const r of matches.reverse()) out = undoOne(out, r)
  if (out === p || same(out, p)) throw Error('这次提交的内容已经不在当前工程中')
  const q = projectSpec.safeParse(out)
  if (!q.success) throw Error('后续编辑依赖这次提交，工程未改变：' + q.error.issues[0].message)
  validateProduction(out)
  const prior = actions(p),
    current = actions(out)
  for (const n of out.notes ?? []) {
    const was = prior.find((a) => a.action.id === n.clip),
      now = current.find((a) => a.action.id === n.clip)
    if (was?.layers.some((l) => l.id === n.layer) && !now?.layers.some((l) => l.id === n.layer))
      clash('批注「' + n.text.slice(0, 24) + '」的目标层')
  }
  for (const face of out.expressions ?? []) {
    for (const ref of [
      face.head,
      ...Object.keys(face.tiles),
      ...Object.values(face.byHead ?? {}).flatMap((m) => Object.keys(m)),
    ]) {
      if (
        ref &&
        prior.some((a) => a.layers.some((l) => l.id === ref)) &&
        !current.some((a) => a.layers.some((l) => l.id === ref))
      )
        clash('表情「' + face.name + '」的部件')
    }
  }
  return {
    p: out,
    ids: matches.map((r) => r.id),
    agent: matches[0].agent,
    records: records.map((r) => (matches.includes(r) ? { ...r, reverted: revision } : r)),
  }
}
