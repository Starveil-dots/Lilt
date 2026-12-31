import { type Layer, type Cel, type Shape, type Project, activeCell, insertCell, near } from './model'
import { normalize } from './art'
import { easeAt } from './motion'

export const modes = [
  ['hold', '逐格保持'],
  ['linear', '线性形变'],
  ['smooth', '平滑形变'],
] as const
const mix = (a: number, b: number, t: number) => a + t * (b - a)
type Template = ReturnType<typeof normalize>['segments']
const cache = new WeakMap<Shape, Template>()
function segments(s: Shape): Template {
  const old = cache.get(s)
  if (old) return old
  const arr = normalize(s.d).segments
  if (Object.isFrozen(s)) cache.set(s, arr)
  return arr
}
export function compatible(a: Shape, b: Shape) {
  if (
    !a ||
    !b ||
    a.blend !== b.blend ||
    !!a.erase !== !!b.erase ||
    !!a.fill !== !!b.fill ||
    !!a.stroke !== !!b.stroke
  )
    return false
  if (a.gradient?.kind !== b.gradient?.kind || a.gradient?.stops.length !== b.gradient?.stops.length)
    return false
  if (a.d === b.d) return true
  const x = segments(a),
    y = segments(b)
  return x.length === y.length && x.every((seg, i) => seg[0] === y[i][0] && seg.length === y[i].length)
}
function colorParts(s: string) {
  const str = s.length < 6 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1)
  return [0, 2, 4, 6].map((i) => (i >= str.length ? 255 : parseInt(str.slice(i, i + 2), 16)))
}
function color(a: string | undefined, b: string | undefined, u: number) {
  if (!a || !b || a === b) return a
  const x = colorParts(a),
    y = colorParts(b)
  return (
    '#' +
    x
      .map((v, i) =>
        Math.round(mix(v, y[i], u))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}
export function morphPath(a: Shape, b: Shape, u: number): Shape {
  if (u <= 0 || !compatible(a, b)) return a
  if (u >= 1) return b
  let d = a.d
  if (a.d !== b.d) {
    const x = segments(a),
      y = segments(b)
    d = x
      .map((seg, i) => {
        let command = String(seg[0])
        for (let k = 1; k < seg.length; k++) command += ' ' + mix(Number(seg[k]), Number(y[i][k]), u)
        return command
      })
      .join('')
  }
  const g = a.gradient,
    h = b.gradient
  const gradient: Shape['gradient'] =
    g && h
      ? {
          kind: g.kind,
          from: [mix(g.from[0], h.from[0], u), mix(g.from[1], h.from[1], u)],
          to: [mix(g.to[0], h.to[0], u), mix(g.to[1], h.to[1], u)],
          stops: g.stops.map(([at, c, alpha], i) => {
            const [end, ink, last] = h.stops[i]
            const stop: [number, string, number?] = [mix(at, end, u), color(c, ink, u)!]
            if (alpha !== undefined || last !== undefined) stop.push(mix(alpha ?? 1, last ?? 1, u))
            return stop
          }),
        }
      : undefined
  return {
    ...a,
    d,
    gradient,
    stroke: color(a.stroke, b.stroke, u),
    fill: color(a.fill, b.fill, u),
    alpha: mix(a.alpha ?? 1, b.alpha ?? 1, u),
    fillAlpha: mix(a.fillAlpha ?? 1, b.fillAlpha ?? 1, u),
    strokeAlpha: mix(a.strokeAlpha ?? 1, b.strokeAlpha ?? 1, u),
    width: a.stroke ? mix(a.width ?? 1, b.width ?? 1, u) : undefined,
    erase: a.erase,
  }
}
function next(l: Layer, p: Project, cel: Cel) {
  const i = l.cells.indexOf(cel)
  const q = l.cells[i + 1]
  if (q && q.t <= p.frames) return { target: q, end: q.t }
  if (p.loop && l.cells.length > 1) return { target: l.cells[0], end: p.frames + l.cells[0].t }
}
export function mismatch(l: Layer, p: Project) {
  if (!l.morph || l.morph === 'hold') return false
  return l.cells.some((cel) => {
    const dest = next(l, p, cel)?.target
    return (
      dest &&
      (dest.paths.length !== cel.paths.length || cel.paths.some((s, i) => !compatible(s, dest.paths[i])))
    )
  })
}
export function localPaths(l: Layer, p: Project, t: number, cel = activeCell(l, t)): Shape[] {
  if (!l.morph || l.morph === 'hold' || l.cells.length < 2 || near(t, cel.t)) return cel.paths
  const span = next(l, p, cel)
  if (!span || span.end <= cel.t) return cel.paths
  const u = easeAt((t - cel.t) / (span.end - cel.t), l.morph)
  return cel.paths.map((s, i) => morphPath(s, span.target.paths[i], u))
}
/** Materialize only the edited instant, without mutating its source key. */
export function editCel(l: Layer, p: Project, t: number, make = false) {
  const cel = activeCell(l, t)
  if (near(cel.t, t) || (!make && (!l.morph || l.morph === 'hold' || l.cells.length < 2))) return cel
  const paths = localPaths(l, p, t, cel).map((a) => ({ ...a }))
  const result = insertCell(l, t)
  result.paths = paths
  return result
}
