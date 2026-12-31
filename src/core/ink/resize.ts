import svgpath from 'svgpath'
import type { Shape, Layer, Project, Track } from '../model'
import type { Matrix } from '../motion'
import type { Drawing, PoseCel, Vec } from './schema'

// Keep the dimensions of a program's own stage stable when a project is
// resized. Transforms go on the display list; a large path remains exact.
export function resizer(sx: number, sy: number) {
  const size = Math.sqrt(sx * sy)
  const pt = ([x, y]: Vec): Vec => [x * sx, y * sy]
  const points = (table: Record<string, Vec>) =>
    Object.fromEntries(Object.entries(table).map(([id, pos]) => [id, pt(pos)]))
  const matrix = ([a, b, c, d, e, f]: Matrix): Matrix => [a, (b * sy) / sx, (c * sx) / sy, d, e * sx, f * sy]
  const path = (d: string) => svgpath(d).scale(sx, sy).toString()
  const shape = (s: Shape): Shape => ({
    ...s,
    d: path(s.d),
    matrix: s.matrix && matrix(s.matrix),
    width: s.stroke ? (s.width ?? 1) * size : s.width,
    dash: s.dash?.map((n) => n * size),
    dashOffset: s.dashOffset && s.dashOffset * size,
    strokeGradient: s.strokeGradient && {
      ...s.strokeGradient,
      from: pt(s.strokeGradient.from),
      to: pt(s.strokeGradient.to),
    },
    gradient: s.gradient && { ...s.gradient, from: pt(s.gradient.from), to: pt(s.gradient.to) },
    clip: s.clip && (typeof s.clip === 'string' ? path(s.clip) : s.clip.map(path)),
    clips: s.clips?.map((c) => ({ ...c, d: path(c.d), matrix: c.matrix && matrix(c.matrix) })),
  })
  const draft = (a: Drawing): Drawing => ({
    ...a,
    points: points(a.points),
    paths: a.paths.map(shape),
    parts: a.parts && Object.fromEntries(Object.entries(a.parts).map(([id, list]) => [id, list.map(shape)])),
  })
  const pose = (k: PoseCel): PoseCel => ({
    ...k,
    position: k.position && pt(k.position),
    lift: k.lift !== undefined ? k.lift * sy : undefined,
    route: k.route?.map((row) => {
      const q = row.slice() as typeof row
      q[1] *= sx
      q[2] *= sy
      return q
    }),
  })
  const track = (tr: Track | undefined, n: number) => {
    if (!tr) return
    tr.base *= n
    for (const k of tr.keys) k.v *= n
  }
  function layer(l: Layer) {
    for (const c of l.cells) {
      c.paths = c.paths.map(shape)
      if (c.points) c.points = points(c.points)
    }
    const a = l.live
    if (!a) return
    if (a.points) a.points = points(a.points)
    if (a.clip) a.clip = path(a.clip)
    if (a.media) {
      const r = a.media.rect
      r.x *= sx
      r.y *= sy
      r.w *= sx
      r.h *= sy
    }
    if (a.panel) {
      const r = a.panel.rect
      r.x *= sx
      r.y *= sy
      r.w *= sx
      r.h *= sy
      if (a.panel.clip) a.panel.clip = path(a.panel.clip)
      for (const k of a.panel.quad ?? [])
        for (const q of k.points) {
          q[0] *= sx
          q[1] *= sy
        }
    }
    for (const k of a.clipKeys ?? []) if (k.path) k.path = path(k.path)
    if (a.dock) a.dock.offset = pt(a.dock.offset)
    if (a.cards) a.cards = a.cards.map(pose)
    if (a.program) {
      const [x, y] = a.program.outputScale ?? [1, 1]
      a.program.outputScale = [x * sx, y * sy]
    }
    if (a.text) {
      const g = a.text
      g.x *= sx
      g.y *= sy
      g.size *= size
      g.width *= size
      g.tracking *= size
      g.jitter *= size
      if (g.guide) g.guide = path(g.guide)
      for (const v of Object.values(g.chars)) {
        if (v.x !== undefined) v.x *= sx
        if (v.y !== undefined) v.y *= sy
        if (v.size !== undefined) v.size *= size
        track(v.dx, sx)
        track(v.dy, sy)
      }
    }
    if (a.cord) {
      const v = a.cord
      v.width *= size
      v.tip *= size
      v.length *= size
      v.outline *= size
      v.maxSpeed *= size
      v.wind *= sx
      v.gravity *= sy
      if (v.floor !== undefined) v.floor *= sy
      if (v.ground) v.ground = v.ground.map(pt)
      if (v.groundX !== undefined) v.groundX *= sx
      if (v.groundY !== undefined) v.groundY *= sy
      if (v.wrap) v.wrap.radius *= size
      track(v.tracks?.groundX, sx)
      track(v.tracks?.groundY, sy)
      if (v.widths) v.widths = v.widths.map((w) => w * size)
      if (v.strands) v.strands = v.strands.map((s) => ({ ...s, width: s.width * size }))
      track(v.tracks?.length, size)
      track(v.tracks?.floor, sy)
      track(v.tracks?.wind, sx)
    }
  }
  function scene(p: Project) {
    for (const fx of p.production?.effects ?? []) track(fx.radius, size)
    const b = p.production?.flat
    if (!b) return
    for (const rule of b.ignores ?? [])
      if (rule.region) {
        const [x, y, w, h] = rule.region
        rule.region = [x * sx, y * sy, w * sx, h * sy]
      }
    b.drawings = b.drawings.map(draft)
    for (const g of b.grades) {
      if (g.outline) g.outline *= size
      if (g.rim?.width) g.rim.width *= size
      if (g.rim?.minLength) g.rim.minLength *= size
      for (const k of g.clipKeys ?? []) if (k.path) k.path = path(k.path)
      for (const area of g.rim?.protect ?? []) area.path = path(area.path)
      if (g.clipPath) g.clipPath = path(g.clipPath)
    }
    for (const t of b.subtitles) {
      t.bottom *= sy
      t.size *= size
      t.outline *= size
      if (t.weight !== undefined) t.weight *= size
      for (const v of t.items) {
        if (v.x !== undefined) v.x *= sx
        if (v.y !== undefined) v.y *= sy
        if (v.size !== undefined) v.size *= size
        if (v.outline !== undefined) v.outline *= size
      }
    }
  }
  return { layer, scene, points, draft, pose, pt }
}
