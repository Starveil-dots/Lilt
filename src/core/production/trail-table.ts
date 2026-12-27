import type { Point } from '../model'
import type { Trail } from './review-lens'

export type TrailTable = {
  from: number
  to: number
  points: Map<string, Map<number, Point>>
}
const clean = (s: string) =>
  s
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
export function readTrails(text: string): TrailTable {
  const lines = text
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/)
  const sep = lines[0]?.includes('\t') ? '\t' : ','
  const head = lines[0].split(sep).map(clean)
  const frame = head.findIndex((v) => /^(F|frame|帧|帧号)$/i.test(v))
  if (frame < 0) throw Error('轨迹表需要 F 或 frame 帧号列')
  const cols = head.flatMap((v, x) => {
    const name = v.match(/^(.+?)[ ._-]*[xX]$/)?.[1]
    if (!name) return []
    const y = head.findIndex((col) => col.match(/^(.+?)[ ._-]*[yY]$/)?.[1] === name)
    return y === -1 ? [] : [{ name, x, y }]
  })
  if (!cols.length) throw Error('轨迹表需要成对坐标列，例如 肩X、肩Y')
  if (new Set(cols.map((c) => c.name)).size !== cols.length) throw Error('轨迹列名重复')
  const points = new Map(cols.map((c) => [c.name, new Map<number, Point>()]))
  const seen = new Set<number>()
  let from = Infinity,
    to = 0
  for (const [i, line] of lines.entries()) {
    if (!i || !line.trim()) continue
    const row = line.split(sep).map(clean)
    const id = row[frame]?.replace(/^F\s*/i, '')
    const f = Number(id)
    if (!id || !Number.isSafeInteger(f) || f < 0 || seen.has(f))
      throw Error('第 ' + (i + 1) + ' 行帧号无效或重复')
    seen.add(f)
    for (const col of cols) {
      const a = row[col.x],
        b = row[col.y]
      if (!a && !b) continue
      if (!a || !b || !Number.isFinite(+a) || !Number.isFinite(+b))
        throw Error('F' + f + ' 的 ' + col.name + ' 坐标不完整')
      points.get(col.name)!.set(f, { x: +a, y: +b })
      from = Math.min(from, f)
      to = Math.max(to, f + 1)
    }
  }
  if (!Number.isFinite(from)) throw Error('轨迹表没有坐标')
  return { from, to, points }
}
export function tableTrails(table: TrailTable, from: number, to: number, keys: string[]): Trail[] {
  const groups = [...table.points]
  const filtered = groups.filter(([key]) =>
    keys.length ? keys.includes(key) : /肩|髋|胯|骨盆|脚|足|踝|hip|shoulder|ankle|foot/i.test(key),
  )
  return (!keys.length && !filtered.length ? groups : filtered).flatMap(([name, data]) => {
    const samples = Array.from({ length: to - from }, (_, i) => data.get(i + from))
    return samples.some(Boolean) ? [{ name, samples, layer: '' }] : []
  })
}
