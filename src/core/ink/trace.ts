import type { Layer, Shape } from '../model'

// The evaluated cel may be recoloured or skinned after the program emits
// paths. Preserve original order before that, without annotating the artwork.
type Origin = {
  emitted: Shape[]
  visible: Shape[]
  parts?: Record<string, Shape[]>
  owner?: string
  letters?: unknown
  glyphs?: Map<Shape, number>
}
export type StrokeRef = { layer: string; part?: string; stroke?: number; glyph?: number; after?: number }
export type InkFilter = StrokeRef & { mode: 'only' | 'hide' | 'fade' }
type Mark = { index: number; order: number; part?: string; within?: number; owner?: string; glyph?: number }
const origins = new WeakMap<Layer, Origin>()
const cached = new WeakMap<Layer, Mark[]>()
const cuts = new WeakMap<Shape[], number[]>()
export function traceLayer(layer: Layer, origin: Origin) {
  origins.set(layer, origin)
  cached.delete(layer)
}
export function traceLetters(l: Layer, marks: { index: number; matrix: number[] }[]) {
  const glyphs = new Map<Shape, number>()
  const letters = new Map(marks.map((row) => [row.matrix, row.index]))
  const paths = l.cells[0].paths
  for (const s of paths) if (s.matrix && letters.has(s.matrix)) glyphs.set(s, letters.get(s.matrix)!)
  traceLayer(l, { emitted: paths, visible: paths, glyphs })
}
export function strokeInfo(layer: Layer, index: number): Mark {
  const src = origins.get(layer)
  if (!src) return { index, order: index + 1 }
  let marks = cached.get(layer)
  if (!marks) {
    const orders = new Map(src.emitted.map((s, i) => [s, i + 1]))
    const glyphs = src.glyphs ?? new Map<Shape, number>()
    if (Array.isArray(src.letters))
      src.letters.forEach((row, n) => {
        if (Number.isSafeInteger(row?.stroke) && src.emitted[row.stroke]) glyphs.set(src.emitted[row.stroke], n)
      })
    const parts = new Map<Shape, { part: string; within: number }>()
    for (const [part, group] of Object.entries(src.parts ?? {}))
      group.forEach((s, i) => parts.set(s, { part, within: i + 1 }))
    marks = src.visible.map((s, i) => ({
      index: i,
      order: orders.get(s) ?? i + 1,
      owner: src.owner,
      glyph: glyphs.get(s),
      ...parts.get(s),
    }))
    cached.set(layer, marks)
  }
  return marks[index] ?? { index, order: index + 1 }
}
export function matchesStroke(l: Layer, i: number, ref: StrokeRef) {
  return (
    (ref.stroke === undefined || i === ref.stroke) &&
    (ref.after === undefined || i > ref.after) &&
    (ref.glyph === undefined || strokeInfo(l, i).glyph === ref.glyph) &&
    (!ref.part || strokeInfo(l, i).part === ref.part)
  )
}
export function selectInk(l: Layer, paths: Shape[], ref?: InkFilter) {
  if (!ref || l.id !== ref.layer) return paths
  if (ref.mode === 'only' && ref.stroke !== undefined) {
    const s = paths[ref.stroke]
    if (!s || !matchesStroke(l, ref.stroke, ref)) return []
    let indices = cuts.get(paths)
    if (!indices) {
      indices = []
      for (let i = 0; i < paths.length; i++) if (paths[i].erase) indices.push(i)
      cuts.set(paths, indices)
    }
    return [s, ...indices.filter((i) => i > ref.stroke!).map((i) => paths[i])]
  }
  if (ref.mode === 'fade')
    return paths.map((s, i) => (matchesStroke(l, i, ref) ? { ...s, alpha: (s.alpha ?? 1) * 0.32 } : s))
  return paths.filter(
    (s, i) => (ref.mode === 'only' && !!s.erase) || matchesStroke(l, i, ref) === (ref.mode === 'only'),
  )
}
