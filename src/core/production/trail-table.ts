import type { Point } from '../model'
import type { Trail } from './review-lens'

export type TrailTable = {
  from: number
  to: number
  points: Map<string, Map<number, Point>>
}
type AnchorRow = { frame: number; layers: { id: string; anchors: Record<string, { screen: Point }> }[] }
export function writeTrails(rows: AnchorRow[]) {
  const owners = new Map<string, Set<string>>()
  const series = new Map<string, { id: string; name: string }>()
  const key = (layer: string, point: string) => JSON.stringify([layer, point])
  for (const row of rows)
    for (const item of row.layers)
      for (const name of Object.keys(item.anchors)) {
        if (!owners.has(name)) owners.set(name, new Set())
        owners.get(name)!.add(item.id)
        series.set(key(item.id, name), { name, id: item.id })
      }
  if (!series.size) throw Error('区间内没有接点，未生成轨迹表')
  const labels = new Set<string>()
  const head = ['F']
  for (const { name, id } of series.values()) {
    const src = owners.get(name)!.size > 1 ? id + '.' + name : name
    const label = src
      .trim()
      .replace(/[\t\r\n]/g, ' ')
      .replace(/^[=+@-]/, "'$&")
    if (!label || labels.has(label)) throw Error('接点名称重复或无效，请分层导出')
    labels.add(label)
    head.push(label + 'X', label + 'Y')
  }
  const lines = [head.join('\t')]
  for (const row of rows) {
    const map = new Map(row.layers.map((l) => [l.id, l.anchors]))
    const fields = [String(row.frame)]
    for (const { name, id } of series.values()) {
      const q = map.get(id)?.[name]?.screen
      fields.push(q ? String(q.x) : '', q ? String(q.y) : '')
    }
    lines.push(fields.join('\t'))
  }
  return lines.join('\n') + '\n'
}
const clean = (s: string) =>
  s
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
export function readTrails(text: string): TrailTable {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/[\r\n]+$/, '')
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
