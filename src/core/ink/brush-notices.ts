import { parse, type Node, type Program } from 'acorn'
import type { Project, Layer } from '../model'
import { paintResults } from './stage'
import { seekSequence } from './program'

type FunctionInfo = { calls: Set<string>; mutable: boolean; readsTime: boolean }
type SourceInfo = { names: Map<string, FunctionInfo>; calls: Set<string>; readsTime: boolean }
const memo = new WeakMap<{ code: string }, SourceInfo>()
function analyse(source: { code: string }) {
  const prior = memo.get(source)
  if (prior) return prior
  const names = new Map<string, FunctionInfo>()
  const root: SourceInfo = { names, calls: new Set(), readsTime: false }
  let body: Program['body']
  try {
    body = parse(source.code, { ecmaVersion: 'latest', allowReturnOutsideFunction: true }).body
  } catch {
    return root
  } // Syntax diagnostics come from the actual interpreter.
  function scan(v: unknown, scope: Pick<FunctionInfo, 'calls' | 'readsTime'>, clock?: string) {
    if (!v || typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const q of v) scan(q, scope, clock)
      return
    }
    const n = v as Node & {
      name?: string
      callee?: Node & { name?: string }
      property?: Node & { name?: string; value?: unknown }
    }
    if (n.type === 'CallExpression' && n.callee?.type === 'Identifier') scope.calls.add(n.callee.name!)
    if (
      n.type === 'MemberExpression' &&
      ['frame', 'time', 'beat', 'slot', 'anchor', 'since', 'cord'].includes(
        String(n.property?.name ?? n.property?.value),
      )
    )
      scope.readsTime = true
    if (n.type === 'Identifier' && clock && n.name === clock) scope.readsTime = true
    for (const child of Object.values(n)) scan(child, scope, clock)
  }
  for (const st of body) {
    if (st.type === 'FunctionDeclaration' && st.id) {
      const info = { calls: new Set<string>(), mutable: true, readsTime: false }
      names.set(st.id.name, info)
      const f = st.params[1]
      scan(st.body, info, st.id.name === 'draw' && f?.type === 'Identifier' ? f.name : undefined)
    } else if (st.type === 'VariableDeclaration') {
      for (const v of st.declarations) {
        if (v.id.type !== 'Identifier') continue
        const info = { calls: new Set<string>(), mutable: st.kind !== 'const', readsTime: false }
        names.set(v.id.name, info)
        scan(v.init, info)
        if (!['FunctionExpression', 'ArrowFunctionExpression'].includes(v.init?.type ?? '')) scan(v.init, root)
      }
    } else scan(st, root)
  }
  memo.set(source, root)
  return root
}
export type BrushNotice = { layer: string; kind: string; label: string; frame?: number }
export function analyseBrush(p: Project, l: Layer): BrushNotice[] {
  const brush = l.live!.program!,
    notes: BrushNotice[] = []
  if (!brush.static && !brush.modules?.length && !brush.override?.length) return notes
  const own = analyse(brush)
  const defs = new Map<string, FunctionInfo & { source: string }>()
  const modules = new Set<string>()
  let readsTime = own.readsTime
  const warn = (kind: string, label: string) => notes.push({ layer: l.id, kind, label: l.name + '：' + label })
  for (const id of brush.modules ?? []) {
    const m = p.production?.flat?.modules?.find((v) => v.id === id)!
    const info = analyse(m)
    readsTime ||= info.readsTime
    for (const n of info.calls) modules.add(n)
    for (const [n, v] of info.names) {
      const seen = defs.get(n)
      if (seen) warn('duplicate', '模块 ' + seen.source + ' 和 ' + id + ' 同名：' + n + '，后加载的定义优先')
      defs.set(n, { ...v, source: id })
    }
  }
  for (const key of brush.override ?? []) {
    const old = defs.get(key)
    if (!old || !own.names.has(key)) throw Error(l.name + '：override 的 ' + key + ' 需要在模块和图层中都声明')
    if (!old.mutable)
      throw Error('模块 ' + old.source + ' 使用 const 声明 ' + key + '，不能替换；请用 function 或 let')
  }
  const called = new Set(['draw', ...own.calls])
  for (const n of called) {
    const f = own.names.get(n)
    if (!f) {
      modules.add(n)
      continue
    }
    readsTime ||= f.readsTime
    for (const next of f.calls) called.add(next)
  }
  for (const n of modules) {
    const fn = defs.get(n)
    if (!fn) continue
    readsTime ||= fn.readsTime
    for (const next of fn.calls) {
      if (own.names.has(next) && defs.has(next) && !brush.override?.includes(next))
        warn(
          'shadow',
          '图层里的 ' +
            next +
            ' 与模块 ' +
            defs.get(next)!.source +
            ' 同名，' +
            fn.source +
            ' 内部仍用模块版；要一起替换请设 override',
        )
      modules.add(next)
    }
  }
  if (brush.static && (readsTime || Object.values(brush.parameters).some((a) => a.track.keys.length)))
    warn('static', 'static:true 读取了帧号或动态数据，只会采用第 0 帧的内容')
  return notes
}
export function* probeBrushes(p: Project, times: Set<number>, sample: (t: number) => Project) {
  const warnings: BrushNotice[] = []
  const blank = new Set<string>(),
    reported = new Set<string>()
  for (const l of p.layers) {
    if (!l.live?.program?.enabled) continue
    warnings.push(...analyseBrush(p, l))
    blank.add(l.id)
  }
  for (const t of times) {
    for (const step of seekSequence(p, t)) yield step.frame
    for (const l of sample(t).layers) {
      const hit = paintResults.get(l)
      if (!hit) continue
      if (hit.all.length || Object.keys(hit.points).length || Object.keys(hit.stats).length) blank.delete(l.id)
      if (hit.metrics?.warning && !reported.has(l.id)) {
        warnings.push({
          layer: l.id,
          kind: 'size',
          label: l.name + ' 第 ' + t + ' 帧接近单帧上限：' + hit.metrics.warning,
          frame: t,
        })
        reported.add(l.id)
      }
    }
    yield t
  }
  if (p.frames === times.size)
    for (const id of blank)
      warnings.push({
        layer: id,
        kind: 'empty',
        label: (p.layers.find((l) => l.id === id)?.name ?? id) + '：整段没有画出图形或申报接点、标记',
      })
  return warnings
}
