import type { Project, Point } from '../model'
import { activeCell } from '../model'
import { transform, point, value } from '../motion'
import { partFrames } from './stage'

type Sample = {
  frame: number
  shot?: string
  bodies: Map<string, string>
  anchors: Map<string, { name: string; layer: string; where: Point }>
  impact: boolean
}
type Event = {
  kind: 'gap' | 'jump' | 'cut'
  key: string
  frame: number
  shot?: string
  label: string
  amount?: number
  layer?: string
  where?: Point
}
type Cut = {
  frame: number
  before?: string
  after?: string
  points: { name: string; layer: string; dx: number; dy: number }[]
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export function continuity(expected: string[] = [], gap = 2) {
  let prev: Sample | undefined, mid: Sample | undefined, older: Sample | undefined
  const cuts: Cut[] = []
  const push = (p: Project, t: number, frame: number, shot: string | undefined, only?: string[]) => {
    const row: Sample = { frame, shot, bodies: new Map(), anchors: new Map(), impact: false }
    const events: Event[] = []
    for (const l of p.layers) {
      const data = partFrames.get(l),
        stats = data?.stats
      if (stats && (stats.impact === true || stats['冲击'] === true || stats['冲击帧'] === true))
        row.impact = true
      if (only?.length && !only.includes(l.id) && !only.includes(l.name)) continue
      if (!l.visible || value(l.opacity, t, p) <= 0 || data?.error) continue
      if (l.image || activeCell(l, t).paths.some((s) => !s.erase && s.alpha !== 0)) row.bodies.set(l.id, l.name)
      if (!data?.points.size) continue
      const m = transform(l, p, t)
      for (const [name, ref] of data.points)
        row.anchors.set(l.id + '\0' + name, { name, layer: l.id, where: point(m, ref.local.x, ref.local.y) })
    }
    if (mid && mid.shot !== shot) {
      const cut: Cut = { frame, before: mid.shot, after: shot, points: [] }
      const matched = new Set<string>()
      const index = cuts.length + 1
      const wanted = expected
        .filter((n) => !/^\d+:/.test(n) || n.startsWith(index + ':'))
        .map((n) => n.replace(/^\d+:/, ''))
      for (const [k, anchor] of row.anchors) {
        const before = mid.anchors.get(k) ?? [...mid.anchors.values()].find((a) => a.name === anchor.name)
        if (!before) continue
        const { layer, name, where } = anchor
        const dx = where.x - before.where.x,
          dy = where.y - before.where.y
        cut.points.push({ name, layer, dx, dy })
        matched.add(name)
        if (wanted.includes(name) && Math.hypot(dx, dy) > gap)
          events.push({
            kind: 'cut',
            key: k,
            frame,
            shot,
            layer,
            label: '切点 ' + index + ' · ' + name + ' 位移 (' + dx.toFixed(1) + ', ' + dy.toFixed(1) + ') px',
            amount: Math.hypot(dx, dy),
            where,
          })
      }
      for (const name of wanted)
        if (!matched.has(name))
          events.push({
            kind: 'cut',
            key: name,
            frame,
            shot,
            label: '切点 ' + index + ' 两侧没有同名接点：' + name,
          })
      cuts.push(cut)
      prev = mid = older = undefined
    }
    if (prev && mid && !mid.impact && row.frame === prev.frame + 2) {
      for (const [id, name] of prev.bodies)
        if (!mid.bodies.has(id) && row.bodies.has(id))
          events.push({
            kind: 'gap',
            key: id,
            frame: mid.frame,
            shot,
            layer: id,
            label: name + ' · 疑似闪没一帧',
          })
      for (const [key, a] of mid.anchors) {
        const b = prev.anchors.get(key),
          c = row.anchors.get(key),
          d = older?.anchors.get(key)
        if (!b || !c) continue
        const step = distance(a.where, b.where)
        const next = distance(c.where, a.where),
          prior = d ? distance(b.where, d.where) : next
        const threshold = Math.max(12, Math.min(p.width, p.height) * 0.04)
        const returns = distance(b.where, c.where) < Math.max(threshold, 0.2 * step)
        if (step > threshold && ((returns && step > 4 * prior) || step > 4 * Math.max(prior, next))) {
          events.push({
            kind: 'jump',
            key,
            frame: mid.frame,
            shot,
            layer: a.layer,
            amount: step,
            where: a.where,
            label: a.name + ' · 接点单帧跳变 ' + step.toFixed(1) + ' px',
          })
        }
      }
    }
    older = prev
    prev = mid
    mid = row
    return events
  }
  return { cuts, push }
}
