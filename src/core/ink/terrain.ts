import { type Point } from '../model'
import { point, inverse, mul, identity, type Matrix } from '../motion'
import { between } from './string-motion'
import type { Cord } from './schema'

export function heightAt(c: Cord, x: number) {
  let floor = c.floor ?? Infinity
  const nodes = c.ground
  if (!nodes || x < nodes[0][0] || x > nodes.at(-1)![0]) return floor
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1],
      b = nodes[i]
    if (a[0] > x || b[0] < x) continue
    const v = a[0] === b[0] ? Math.min(a[1], b[1]) : a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0]))
    floor = Math.min(floor, v)
  }
  return floor
}

// Solve in floor-local space. A moving tread can rotate or be mirrored:
// its local X order remains meaningful even when its world X does not.
export function terrain(c: Cord, matrix: Matrix = identity) {
  const m = mul(matrix, [1, 0, 0, 1, c.groundX ?? 0, c.groundY ?? 0])
  const inv = inverse(m)
  const local = (p: Point) => point(inv, p.x, p.y)
  const world = (p: Point) => point(m, p.x, p.y)
  const floor = { ...c, floor: undefined }
  const y = (x: number) => heightAt(floor, x)
  const breaks: number[] = []
  const risers = new Map<number, number>()
  const list = c.ground ?? []
  for (let i = 0; i < list.length; i++) {
    const x = list[i][0]
    if (i && x === list[i - 1][0]) continue
    // The exact X of a riser belongs to its upper face. Resolve both
    // one-sided limits as well, including the otherwise missing inside foot.
    if (list[i + 1]?.[0] === x) {
      const delta = Math.min(
        0.00001,
        (x - (list[i - 1]?.[0] ?? x - 1)) / 4,
        ((list[i + 2]?.[0] ?? x + 1) - x) / 4,
      )
      if (i > 0) {
        breaks.push(x - delta)
        risers.set(x - delta, y(x))
      }
      breaks.push(x)
      if (i + 2 < list.length) {
        breaks.push(x + delta)
        risers.set(x + delta, y(x))
      }
    } else breaks.push(x)
  }
  const project = (p: Point) => {
    const q = local(p)
    return world({ x: q.x, y: Math.min(q.y, y(q.x)) })
  }
  function trace(raw: Point[], pinLast: boolean) {
    const points: Point[] = [],
      fractions: number[] = [],
      corners = new Set<number>()
    const n = raw.length - 1
    const nodes = raw.map(local)
    let previous: { p: Point; u: number; height: number } | undefined
    const add = (p: Point, u: number, force = false) => {
      const height = y(p.x)
      // A chord can touch a tread *between* mesh samples. Split at its
      // actual intersection, preserving contact instead of rounding above it.
      if (previous && Number.isFinite(height) && Number.isFinite(previous.height)) {
        const da = previous.p.y - previous.height,
          db = p.y - height
        if ((da < -1e-7 && db > 1e-7) || (db < -1e-7 && da > 1e-7)) {
          const alpha = da / (da - db)
          corners.add(points.length)
          const q = world(between(previous.p, p, alpha))
          points.push({ ...q, y: Math.min(c.floor ?? Infinity, q.y) })
          fractions.push(previous.u + (u - previous.u) * alpha)
        }
      }
      previous = { p, u, height }
      if (force && p.y < (risers.get(p.x) ?? height) - 1e-7) return
      const pinned = u === 0 || (u === 1 && pinLast)
      if (!pinned && (force || p.y >= height - 1e-7)) corners.add(points.length)
      const w = world({ x: p.x, y: Math.min(height, p.y) })
      points.push(pinned ? raw[u === 0 ? 0 : n] : { ...w, y: Math.min(c.floor ?? Infinity, w.y) })
      fractions.push(u)
    }
    add(nodes[0], 0)
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1],
        b = nodes[i]
      if (a.x !== b.x) {
        const step = b.x > a.x ? 1 : -1
        for (let j = step > 0 ? 0 : breaks.length - 1; j >= 0 && j < breaks.length; j += step) {
          const x = breaks[j],
            u = (x - a.x) / (b.x - a.x)
          if (u <= 0) continue
          if (u >= 1) break
          add({ x, y: between(a, b, u).y }, (i - 1 + u) / n, true)
        }
      }
      add(b, i / n)
    }
    return { points, corners, fractions }
  }
  return { project, trace }
}
