import { z } from 'zod'
import { type Layer, type Project, type Point, activeCell, clamp, fmt } from '../model'
import { point, transform, mul, value } from '../motion'
import { render, snapshot } from '../render'
import { canvas, getImage, imageCrop, type Bitmap } from '../images'
import { evaluate } from '../production/evaluate'
import { normalize } from '../art'
import { windowFlash } from './window-flash'
import { continuity } from './continuity'
import { workload } from './workload'
import { applies, rememberScan } from './approval'
import { readyFrame, atSegment, viewOf, timeline } from '../production/cuts'
import { clipID } from '../production/data'
import { matte } from '../production/matte'
import { waitFrame } from '../png'
import type { CheckException } from './schema'
import { flashMonitor } from './flash'
import { partFrames, paintResults } from './stage'
import { wires, localStrand, type Wire } from './cord'
import { measuredLetters, flattenPath } from './letters'
import { hex, rgba } from '../pixel'
import { finishes, blinkColors, gradeImage } from './grade'
import { rimColor } from './rim'
import { looks } from '../production/look'

const options = z.object({
  from: z.int().nonnegative().optional(),
  to: z.int().positive().optional(),
  montage: z.boolean().optional(),
  points: z.array(z.string().min(1)).optional(),
  at: z
    .array(
      z.object({ frame: z.int().nonnegative(), x: z.number(), y: z.number(), name: z.string().optional() }),
    )
    .optional(),
  corners: z.boolean().optional(),
  join: z.array(z.string().min(1)).optional(),
  freeze: z.int().min(2).default(8),
  degrees: z.number().min(0).max(180).default(85),
  gap: z.number().nonnegative().default(2),
  margin: z.number().nonnegative().optional(),
  size: z.int().min(64).max(768).default(320),
  span: z.number().positive().optional(),
  page: z.int().positive().default(1),
  limit: z.int().positive().max(96).default(36),
  layers: z.array(z.string()).optional(),
})
export type FlatOptions = z.input<typeof options>
type Crop = { layer: string; name: string; where: Point; frame: number; shot?: string; reason: string }
type Problem = {
  kind: string
  label: string
  frame: number
  at?: number
  layer?: string
  shot?: string
  end?: number
  amount?: number
  where?: Point
  fingerprint?: string
  crossCut?: boolean
}
const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y)
function* angles(points: Point[]) {
  let prev = points[0]
  for (let i = 1; i + 1 < points.length; i++) {
    const a = prev,
      b = points[i],
      c = points[i + 1]
    const ab = distance(a, b),
      bc = distance(b, c)
    if (ab < 0.02) continue
    prev = b
    if (bc < 0.02) continue
    const dot = ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (ab * bc)
    const angle = (Math.acos(clamp(dot, -1, 1)) * 180) / Math.PI
    yield { angle, index: i, where: b }
  }
}
// Parse before splitting: a relative 'm' after a prior subpath is relative
// to its current point, not to the origin of the canvas.
function openStrokes(d: string) {
  if (!/[mM]/.test(d.slice(1))) return /[zZ]/.test(d) ? [] : [d]
  const strokes: string[] = []
  let path = ''
  for (const seg of normalize(d).segments) {
    if (seg[0] === 'M') {
      if (path) strokes.push(path)
      path = ''
    }
    if (seg[0] === 'Z') {
      path = ''
      continue
    }
    path += seg[0] + seg.slice(1).join(' ')
  }
  if (path) strokes.push(path)
  return strokes
}
function knownPoint(q: unknown): Point | undefined {
  if (Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])) return { x: q[0], y: q[1] }
  if (
    typeof q === 'object' &&
    q &&
    'x' in q &&
    'y' in q &&
    typeof q.x === 'number' &&
    typeof q.y === 'number' &&
    Number.isFinite(q.x) &&
    Number.isFinite(q.y)
  )
    return { x: q.x, y: q.y }
}
function sequences(l: Layer): Pick<Wire, 'points' | 'start' | 'end' | 'fault'>[] {
  const current = wires.get(l),
    records = partFrames.get(l)?.stats?.threads
  const all: Pick<Wire, 'points' | 'start' | 'end' | 'fault'>[] = current ? [current] : []
  if (Array.isArray(records))
    for (const mark of records) {
      const start = knownPoint(mark?.start),
        end = knownPoint(mark?.end)
      if (!start || !Array.isArray(mark?.points)) continue
      const pts = mark.points.map(knownPoint).filter(Boolean) as Point[]
      if (pts.length) all.push({ start, end, points: pts })
    }
  return all
}
type Ignored = Problem & { rule: string; reason: string }
export async function audit(
  source: Project,
  settings: FlatOptions = {},
  progress?: (n: number) => void,
  cancelled?: () => boolean,
  retain = false,
) {
  const inspected = new WeakMap<Bitmap, Map<string, string[]>>()
  function chart(im: Bitmap, rect: readonly [number, number, number, number]) {
    const key = rect.join('-')
    const table = inspected.get(im) ?? new Map<string, string[]>()
    if (table.has(key)) return table.get(key)!
    const [x, y, w, h] = rect,
      tones = new Set<number>()
    const step = Math.min(h, 256)
    const ctx = canvas(w, step).getContext('2d', { willReadFrequently: true })!
    // Count uniform opaque patches, not the antialiasing between fills.
    for (let top = 0; top < h && tones.size < 4096; top += step) {
      const dy = Math.min(step, h - top)
      ctx.clearRect(0, 0, w, step)
      ctx.drawImage(im, x, y + top, w, dy, 0, 0, w, dy)
      const pixels = new Uint32Array(ctx.getImageData(0, 0, w, dy).data.buffer)
      for (let i = 0; i < pixels.length && tones.size < 4096; i++) {
        const v = pixels[i]
        if (v >>> 24 !== 255) continue
        if (
          w > 1 &&
          dy > 1 &&
          (i % w === w - 1 || pixels[i + 1] !== v || pixels[i + w] !== v || pixels[i + w + 1] !== v)
        )
          continue
        tones.add(v)
      }
    }
    const result = [...tones].map(hex)
    inspected.set(im, table)
    table.set(key, result)
    return result
  }
  const opt = options.parse(settings),
    from = opt.from ?? 0,
    to = opt.to ?? source.frames
  if (from >= to || to > source.frames) throw Error('检查范围超出动作或所选镜头')
  if (opt.at?.some((q) => q.frame < from || q.frame >= to)) throw Error('临时放大帧号超出检查范围')
  const sample = Math.min(1, 320 / Math.max(source.width, source.height))
  const paper = canvas(
    Math.max(1, Math.round(source.width * sample)),
    Math.max(1, Math.round(source.height * sample)),
  )
  const ctx = paper.getContext('2d', { willReadFrequently: true })!
  const issues: Problem[] = [],
    series = new Map<string, Problem>()
  const ignored: Ignored[] = []
  const unverified = new Set<string>()
  const capped = new Map<string, number>()
  const transparent: number[] = []
  let maxClear = 0,
    firstFill: string | undefined
  const flash = flashMonitor(paper.width, paper.height, source.fps)
  const view = viewOf(source)
  const origin = view?.scope.shot
    ? timeline(view.root).find((r) => r.shot.id === view.segments[0].shot.id)!.start
    : 0
  const filmRules = view ? (view.root.production?.flat?.ignores ?? []).filter((e) => e.clip === '@film') : []
  const rules = new Map<number, CheckException[]>()
  const windows = windowFlash(paper.width, paper.height, source.fps)
  const motion = continuity(opt.join, opt.gap),
    meter = workload()
  const declared = new Set<string>(),
    included = new Set<string>()
  const warnings = new Set<string>()
  const covered = (at: number, kind: string, layer?: string, where?: Point, amount?: number, cross = false) =>
    rules
      .get(at)
      ?.find(
        (e) =>
          e.kind === kind &&
          (!cross || e.clip === '@film') &&
          applies(e, where, amount) &&
          (!e.layers.length ||
            (layer !== undefined && e.layers.includes(layer)) ||
            (kind === 'freeze' && (!opt.layers?.length || opt.layers.some((id) => e.layers.includes(id))))),
      )
  const historical = new Map<string, Set<string>>()
  const reviews: Problem[] = [],
    newlyIgnored: Ignored[] = [],
    unknownRules = new Set<string>()
  const noLimit = new Map<string, number>()
  function add(problem: Problem, rule?: CheckException, review = false) {
    if (!rule) {
      if (review) reviews.push(problem)
      else issues.push(problem)
      return
    }
    const item = Object.assign(problem, { rule: rule.id, reason: rule.reason })
    ignored.push(item)
    if (!rule.seen) {
      unknownRules.add(rule.id)
      return
    }
    const keys = historical.get(rule.id) ?? new Set(rule.seen)
    historical.set(rule.id, keys)
    if (problem.fingerprint && !keys.has(problem.fingerprint)) newlyIgnored.push(item)
  }
  const colors = new Map<string, { count: number; frame: number; layer: string }>(),
    outside = new Set<string>()
  const margins = new Map<
    string,
    {
      frame: number
      shot?: string
      layer: string
      char: string
      index: number
      margin: number
      left: number
      top: number
      right: number
      bottom: number
    }
  >()
  const hands = new Map<string, { first: Crop; last: Crop; mid: Crop; visible: boolean; trouble?: Crop }>()
  const candidates: { id: string; crop: Crop; trouble: boolean }[] = []
  const span = opt.span ?? Math.min(source.width, source.height) * 0.16
  // Prefer visible contact poses over blank frames under a cut or door.
  // Keep a sample even for contacts that remain fully obscured.
  const hasDetail = (q: Point, rgba: Uint8ClampedArray) => {
    const w = paper.width,
      h = paper.height
    const lo = Math.max(0, Math.floor(((q.x - span * 0.42) * w) / source.width))
    const hi = Math.min(w, Math.ceil(((q.x + span * 0.42) * w) / source.width))
    const top = Math.max(0, Math.floor(((q.y - span * 0.42) * h) / source.height))
    const bottom = Math.min(h, Math.ceil(((q.y + span * 0.42) * h) / source.height))
    const first = (top * w + lo) * 4
    let n = 0
    for (let y = top; y < bottom; y++)
      for (let x = lo; x < hi; x++) {
        const offset = (y * w + x) * 4
        if (
          Math.abs(rgba[first] - rgba[offset]) +
            Math.abs(rgba[first + 1] - rgba[offset + 1]) +
            Math.abs(rgba[first + 2] - rgba[offset + 2]) +
            Math.abs(rgba[first + 3] - rgba[offset + 3]) >
            48 &&
          ++n >= 4
        )
          return true
      }
    return false
  }
  const threshold = opt.margin ?? Math.min(source.width, source.height) * 0.04
  let freezeAt = from,
    corners = 0,
    lines = 0,
    largestGap = 0,
    hasPalette = false
  let shot: string | undefined
  let tick = performance.now()
  let frame = from
  function report(
    kind: string,
    key: string,
    label: string,
    layer?: string,
    amount?: number,
    where?: Point,
    at = frame,
    atShot = shot,
    review = false,
    cross = false,
  ) {
    const rule = covered(at, kind, layer, where, amount, cross)
    const fingerprint = JSON.stringify([kind, layer, key])
    const id = JSON.stringify([atShot, fingerprint, rule?.id, review])
    const last = series.get(id)
    if (rule && rule.max === undefined && /flash|red/i.test(kind))
      noLimit.set(rule.id, Math.max(noLimit.get(rule.id) ?? 0, amount ?? 0))
    if (last && (last.end ?? last.frame) >= at - 1) {
      last.end = at
      if (amount !== undefined && amount > (last.amount ?? -Infinity)) {
        last.amount = amount
        last.label = label
        last.where = where
        last.at = at
      }
    } else {
      const item: Problem = {
        kind,
        frame: at,
        shot: atShot,
        layer,
        label,
        amount,
        where,
        fingerprint,
        crossCut: cross || undefined,
      }
      series.set(id, item)
      add(item, rule, review)
    }
  }
  const finishHold = (end: number) => {
    if (end - freezeAt < opt.freeze) return
    for (let a = freezeAt; a < end; ) {
      const rule = covered(a, 'freeze')
      let n = a + 1
      while (n < end && covered(n, 'freeze')?.id === rule?.id) n++
      if (rule || n - a >= opt.freeze)
        add(
          {
            kind: 'freeze',
            fingerprint: 'freeze:' + a,
            frame: a,
            end: n - 1,
            shot,
            label: '画面连续 ' + (n - a) + ' 帧未变',
            amount: n - a,
          },
          rule,
        )
      a = n
    }
  }
  const hand = (layer: Layer, name: string, where: Point, reason: string, trouble = false) => {
    if (
      !Number.isFinite(where.x + where.y) ||
      where.x < 0 ||
      where.y < 0 ||
      where.x >= source.width ||
      where.y >= source.height
    )
      return
    const id = JSON.stringify([shot, layer.id, name])
    const crop = { layer: layer.id, name: layer.name + ' · ' + name, where, frame, shot, reason }
    candidates.push({ id, crop, trouble })
  }
  const choose = (id: string, crop: Crop, trouble: boolean, visible: boolean) => {
    const old = hands.get(id)
    if (old?.visible && !visible && !trouble) return
    const group =
      old && (!visible || old.visible)
        ? old
        : { first: crop, mid: crop, last: crop, visible, trouble: old?.trouble }
    group.last = crop
    if (trouble) group.trouble = crop
    const section = atSegment(source, frame)
    const center = section
      ? (Math.max(section.start, from) + Math.min(section.end, to) - 1) / 2
      : (from + to - 1) / 2
    if (Math.abs(center - frame) < Math.abs(center - group.mid.frame)) group.mid = crop
    hands.set(id, group)
  }
  const flashes: {
    at: number
    shot?: string
    legacy: number
    red: number
    net: number
    netRed: number
    cross: boolean
  }[] = []
  const blank = new Map<string, Problem>()
  const declaredArt = new Set<string>()
  const failed = new Set<number>()
  for (; frame < to; frame++) {
    if (cancelled?.()) break
    const seg = atSegment(source, frame)
    if (shot !== seg?.shot.id) {
      finishHold(frame)
      freezeAt = frame
      shot = seg?.shot.id
    }
    await readyFrame(source, frame)
    let sampleFrame
    try {
      sampleFrame = await meter.sample(
        source,
        frame,
        () => evaluate(source, frame),
        frame,
        () => {
          if (cancelled?.()) throw Error('已停止检查')
          progress?.((frame - from) / (to - from))
        },
      )
    } catch (e) {
      if (cancelled?.()) break
      const message = String((e as Error).message)
      report('program', message, message)
      failed.add(frame)
      if (performance.now() - tick > 45) {
        progress?.((frame + 1 - from) / (to - from))
        await waitFrame()
        tick = performance.now()
      }
      continue
    }
    const { p, t } = sampleFrame
    for (const l of p.layers) {
      const label = partFrames.get(l)?.error
      if (label) {
        failed.add(frame)
        report('program', label.replace(/第 [0-9.]+ 帧/, '当前帧'), label, l.id)
      }
    }
    if (filmRules.length || p.production?.flat?.ignores?.length) {
      const filmAt = frame + origin
      const matching = [
        ...filmRules.filter((e) => e.from <= filmAt && filmAt < e.to),
        ...(p.production?.flat?.ignores ?? []).filter((e) => e.clip === clipID(p) && e.from <= t && t < e.to),
      ]
      if (matching.length)
        rules.set(
          frame,
          matching.filter(
            (e) => !e.layers.length || e.layers.some((id) => p.layers.some((l) => l.id === id && l.visible)),
          ),
        )
    }
    if (!failed.has(frame))
      for (const v of motion.push(p, t, frame, shot, opt.layers))
        report(v.kind, v.key, v.label, v.layer, v.amount, v.where, v.frame, v.shot)
    for (const q of opt.at ?? [])
      if (q.frame === frame) {
        if (q.x < 0 || q.y < 0 || q.x >= source.width || q.y >= source.height)
          throw Error('临时放大框中心超出画布：' + q.x + ',' + q.y)
        const crop = {
          frame,
          shot,
          name: q.name || '临时放大',
          layer: '',
          where: { x: q.x, y: q.y },
          reason: '临时标记',
        }
        choose('manual:' + JSON.stringify(q), crop, true, true)
      }
    const palette = source.production?.flat?.colors.length
      ? source.production.flat.colors
      : (p.production?.flat?.colors ?? [])
    const allowed = new Set(palette.map((c) => hex(rgba(c))))
    if (allowed.size) hasPalette = true
    const pigment = (l: string, c?: string) => {
      if (!c || !/^#[0-9a-f]{3,8}$/i.test(c)) return
      const key = hex(rgba(c))
      const record = colors.get(key) ?? { frame, layer: l, count: 0 }
      record.count++
      colors.set(key, record)
      if (allowed.size && !allowed.has(key)) {
        outside.add(key)
        report('palette', key, '色表外 ' + key, l)
      }
    }
    pigment('背景', p.background ?? undefined)
    for (const l of p.layers) {
      if (opt.layers?.length && !opt.layers.some((v) => v === l.id || v === l.name)) continue
      const visibleOutput = paintResults.get(l)
      if (visibleOutput) {
        const key = JSON.stringify([shot, l.id])
        if (
          visibleOutput.all.length ||
          Object.keys(visibleOutput.points).length ||
          Object.keys(visibleOutput.stats).length
        )
          declaredArt.add(key)
        else if (!blank.has(key))
          blank.set(key, {
            kind: 'empty',
            layer: l.id,
            label: l.name + ' · 整段没有画出图形或申报接点、标记',
            shot,
            frame,
          })
        if (visibleOutput.metrics?.warning)
          report('size', 'bytes', visibleOutput.metrics.warning, l.id, visibleOutput.metrics.bytes)
      }
      const wire = wires.get(l)
      if (wire?.fault) report('detach', 'fault', wire.fault, l.id)
      if (wire && l.live?.cord && !l.live.cord.end) {
        const cap = wire.maxSpeed ?? l.live.cord.maxSpeed
        const id = JSON.stringify([shot, l.id])
        const duration = wire.capped ? (capped.get(id) ?? 0) + 1 : 0
        capped.set(id, duration)
        if (duration >= Math.max(3, Math.ceil(source.fps * 0.1)))
          report('speed', 'limit', '发束持续触及 ' + fmt(cap, 1) + ' px/s 限速，建议启用自动限速', l.id, cap)
      }
      if (!l.visible || value(l.opacity, t, p) <= 0) continue
      const mat = transform(l, p, t),
        meta = partFrames.get(l)
      const project = (q: Point) => point(mat, q.x, q.y)
      const cropIt = (name: string, q: Point, manual = false) => {
        declared.add(name)
        if (
          opt.points
            ? !opt.points.some((v) => name.includes(v))
            : !manual && !/手|指|袖|腕|握|hand|finger|wrist|cuff|grab/i.test(name)
        )
          return
        const before = candidates.length
        hand(l, name, project(q), '接点')
        if (candidates.length > before) included.add(name)
      }
      for (const [name, ref] of meta?.points ?? []) cropIt(name, ref.local)
      const marked = meta?.stats?.hands
      if (marked && typeof marked === 'object')
        for (const [name, raw] of Object.entries(marked)) {
          const q = knownPoint(raw)
          if (q) cropIt(name, q, true)
        }
      const inspect = (pts: Point[], name: string) => {
        if (pts.length < 3) return
        for (const { index, angle, where } of angles(pts)) {
          corners++
          if (angle >= opt.degrees || where.x < 0 || where.y < 0 || where.x >= p.width || where.y >= p.height)
            continue
          const key = name + ':' + index
          report('corner', key, '线条夹角 ' + fmt(angle, 1) + '°', l.id, 180 - angle, where)
          if (opt.corners) hand(l, '尖角 ' + key, where, '尖角', true)
        }
      }
      for (const [n, r] of sequences(l).entries()) {
        if (!r.points.length) continue
        lines++
        // Measure after the camera and layer-specific parallax. Two
        // points coinciding in world space need not coincide on screen.
        const points = (wire === r ? (localStrand.get(l) ?? []) : r.points).map(project)
        if (!points.length) continue
        if (wire === r && wire?.parts) {
          const split = wire.parts[0].length
          inspect(points.slice(0, split), '线A' + n)
          inspect(points.slice(split), '线B' + n)
        } else inspect(points, '线' + n)
        for (const [key, a, b] of [
          ['起点', r.start, points[0]],
          ['终点', r.end, points.at(-1)!],
        ] as const) {
          if (!a) continue
          if (wire === r && key === '起点' && wire?.exit) continue
          const ref = wire === r ? (key === '起点' ? l.live?.cord?.start : l.live?.cord?.end) : undefined
          const anchor = ref && p.layers.find((q) => q.id === ref.layer)
          const basis = anchor && ref && partFrames.get(anchor)?.points.get(ref.point)?.local
          const aim = basis && anchor ? point(transform(anchor, p, t), basis.x, basis.y) : project(a)
          const gap = distance(aim, b)
          largestGap = Math.max(largestGap, gap)
          const name = n + 1 + ' · ' + key
          if (gap > opt.gap) report('detach', name, '线头相差 ' + fmt(gap, 2) + ' px', l.id, gap, aim)
          if (r.end && !opt.points) hand(l, name, aim, '线头', gap > opt.gap)
        }
      }
      const letters = measuredLetters(p, l, t)
      const labels = meta?.stats?.letters
      if (l.live?.program?.enabled && !Array.isArray(labels) && activeCell(l, t).paths.length) {
        unverified.add(l.id)
        if (
          /大字|文字|字体|字形|歌词|标题|字幕|题字|排字|海报|text|lyric|title|glyph|letters|caption/i.test(
            l.name + ' ' + l.id,
          ) ||
          /(?:fillText|strokeText|drawText|glyph|排字|画字|绘字|文字|字形)\s*\(/i.test(l.live.program.code)
        ) {
          report(
            'undeclaredText',
            'letters',
            '未申报文字：' + l.name + '，请用 c.letter 或 c.mark("letters", …) 提供字框',
            l.id,
          )
        }
      }
      if (Array.isArray(labels))
        for (const [i, mark] of labels.entries()) {
          const a = knownPoint(mark?.min),
            b = knownPoint(mark?.max)
          if (!a || !b) continue
          const coords = [a.x, b.x].flatMap((x) => [a.y, b.y].map((y) => project({ x, y })))
          const left = Math.min(...coords.map((q) => q.x)),
            top = Math.min(...coords.map((q) => q.y))
          const right = p.width - Math.max(...coords.map((q) => q.x)),
            bottom = p.height - Math.max(...coords.map((q) => q.y))
          letters.push({
            char: String(mark.char ?? i + 1),
            index: i,
            left,
            top,
            right,
            bottom,
            margin: Math.min(left, right, top, bottom),
            onset: 0,
          })
        }
      for (const m of letters) {
        const key = JSON.stringify([shot, l.id, m.index, m.char, m.onset])
        if (!margins.has(key) || margins.get(key)!.margin > m.margin)
          margins.set(key, { frame, shot, layer: l.id, ...m })
        if (m.margin < threshold) {
          const sub = l.id === '__lilt_captions'
          report(
            'margin',
            sub ? '字幕' + m.onset : key,
            (sub ? '字幕 ' : '') + '「' + m.char + '」距画边 ' + fmt(m.margin, 1) + ' px',
            l.id,
            threshold - m.margin,
          )
        }
      }
      for (const g of finishes.get(l)?.groups ?? []) pigment(l.id, g.color)
      for (const g of finishes.get(l)?.rims ?? []) pigment(l.id, g.light.color ?? rimColor)
      const inks = looks.get(l)?.inks ?? []
      for (const ink of inks) pigment(l.id, ink.color)
      const solid = inks.some((i) => i.amount === 1)
      if (!solid && l.image) {
        const im = gradeImage(l, getImage(l.image.asset), true)
        for (const color of chart(im, imageCrop(im, l.image, activeCell(l, t).tile ?? 0))) pigment(l.id, color)
      }
      for (const [n, s] of activeCell(l, t).paths.entries()) {
        if (s.erase || s.alpha === 0) continue
        if (!solid) {
          pigment(l.id, s.fill)
          pigment(l.id, s.stroke)
          for (const [, c] of s.gradient?.stops ?? []) pigment(l.id, c)
          for (const [, c] of s.strokeGradient?.stops ?? []) pigment(l.id, c)
        }
        if (!wire && s.stroke && !s.fill && !s.gradient) {
          const m = s.matrix ? mul(mat, s.matrix) : mat
          for (const [sub, d] of openStrokes(s.d).entries())
            inspect(
              flattenPath(d).map((q) => point(m, q.x, q.y)),
              n + ':' + sub,
            )
        }
      }
      for (const pin of l.pins)
        if (pin.enabled && pin.kind === 'blink' && value(pin.close, t, p) > 0) {
          const b = blinkColors(p, l, pin)
          pigment(l.id, b.skin)
          pigment(l.id, b.lash)
        }
    }
    if (failed.has(frame)) {
      candidates.length = 0
      finishHold(frame)
      freezeAt = frame + 1
      if (performance.now() - tick > 45) {
        progress?.((frame + 1 - from) / (to - from))
        await waitFrame()
        tick = performance.now()
      }
      continue
    }
    render(ctx, p, t)
    const pixels = ctx.getImageData(0, 0, paper.width, paper.height).data
    for (const { id, crop, trouble } of candidates) choose(id, crop, trouble, hasDetail(crop.where, pixels))
    candidates.length = 0
    let clear = 0
    const fill = matte(source, p),
      bg = rgba(fill)
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i + 3] !== 255) {
        clear++
        const a = pixels[i + 3] / 255
        for (let j = 0; j < 3; j++) pixels[i + j] = pixels[i + j] * a + ((bg >>> (j * 8)) & 255) * (1 - a)
      }
    if (clear) {
      const area = clear / (paper.width * paper.height)
      transparent.push(frame)
      firstFill ??= fill
      maxClear = Math.max(maxClear, area)
      report(
        'transparent',
        'alpha',
        '画面有透明区 · MP4 底色 ' + fill + ' · ' + fmt(area * 100, 1) + '%',
        undefined,
        area,
      )
    }
    const diff = flash.push(pixels, frame)
    if (diff.changed) {
      finishHold(frame)
      freezeAt = frame
    }
    const net = windows.push(pixels, frame)
    flashes.push({
      at: frame,
      shot,
      legacy: diff.peak,
      red: diff.red,
      net: net.light.rate,
      netRed: net.red.rate,
      cross: !!(seg && seg.start > from && frame - seg.start < Math.max(1, Math.round(source.fps))),
    })
    if (performance.now() - tick > 45) {
      progress?.((frame + 1 - from) / (to - from))
      await waitFrame()
      tick = performance.now()
    }
  }
  const partial = frame < to
  finishHold(frame)
  await meter.settle()
  const metrics = meter.result()
  if (metrics.cacheError) warnings.add(metrics.cacheError)
  if (metrics.dropped.boxes || metrics.dropped.frames) warnings.add('内存达到预算，部分旧帧或沙箱已回收')
  if (!partial)
    for (const [key, item] of blank)
      if (!declaredArt.has(key)) {
        // A cropped check may cover only the pause before an effect starts.
        const span = atSegment(source, item.frame)
        if (from <= (span?.start ?? 0) && to >= (span?.end ?? source.frames))
          add(item, covered(item.frame, 'empty', item.layer))
      }
  // Preserve simultaneous net flashes and the legacy area statistic.
  // A burst that only the legacy detector sees is a separate review,
  // including counter-phase checkerboards that cancel in the sliding window.
  for (let i = 0; i < flashes.length; ) {
    const any = (f: (typeof flashes)[number]) => f.legacy > 3 || f.red > 0 || f.net > 3 || f.netRed > 3
    if (!any(flashes[i])) {
      i++
      continue
    }
    let j = i,
      high = 0
    while (j < flashes.length && any(flashes[j])) {
      const v = flashes[j++]
      high = Math.max(high, v.legacy, v.red, v.net, v.netRed)
    }
    for (; i < j; i++) {
      const f = flashes[i],
        rate = Math.max(f.net, f.netRed),
        old = Math.max(f.legacy, f.red)
      const entries = rules.get(f.at) ?? []
      for (const rule of entries)
        if (
          (rule.kind === 'flash' || rule.kind === 'red') &&
          rule.max === undefined &&
          (!f.cross || rule.clip === '@film')
        ) {
          const n = rule.kind === 'flash' ? old : f.red
          if (n) noLimit.set(rule.id, Math.max(noLimit.get(rule.id) ?? 0, n))
        }
      if (rate > 3) {
        const red = f.netRed > f.net
        report(
          red ? 'windowRed' : 'windowFlash',
          'window',
          '滑窗一秒内 ' + rate + ' 次' + (red ? '饱和红' : '明暗') + '往返' + (f.cross ? ' · 跨切点' : ''),
          undefined,
          rate,
          undefined,
          f.at,
          f.shot,
          false,
          f.cross,
        )
      } else if (old > 3) {
        report(
          'flash',
          'legacy',
          '分区一秒内 ' + old + ' 次往返，可能是平移，也可能是反相闪',
          undefined,
          old,
          undefined,
          f.at,
          f.shot,
          true,
          f.cross,
        )
      } else if (high <= 3 && f.red) {
        report(
          'red',
          'red',
          '一秒内 ' + f.red + ' 次大面积饱和红往返',
          undefined,
          f.red,
          undefined,
          f.at,
          f.shot,
          false,
          f.cross,
        )
      }
    }
  }
  for (const [id, amount] of noLimit) warnings.add('例外 ' + id + '：现在 ' + amount + ' 次，放行没记上限')
  if (!partial && !view?.scope.shot)
    rememberScan(view?.root ?? source, !!view?.scope.film, from, to, [...issues, ...ignored, ...reviews])
  const all = [...hands.values()].sort((a, b) => Number(!a.trouble) - Number(!b.trouble))
  const block = flash.summary(),
    windowed = windows.summary()
  const extraRed = windowed.red > block.red
  const skipped = [...declared].filter((k) => !included.has(k))
  const pages: Crop[] = []
  const added = new Map<number, Point[]>()
  for (const mode of ['trouble', 'mid', 'first', 'last'] as const)
    for (const item of all) {
      const c = item[mode]
      if (!c || (!item.visible && mode !== 'mid' && mode !== 'trouble')) continue
      const positions = added.get(c.frame) ?? []
      if (positions.some((q) => distance(q, c.where) < 1)) continue
      positions.push(c.where)
      added.set(c.frame, positions)
      pages.push(c)
    }
  const counts: Record<string, number> = {}
  for (const i of issues) counts[i.kind] = (counts[i.kind] ?? 0) + 1
  const ignoredCounts: Record<string, number> = {}
  for (const i of ignored) ignoredCounts[i.kind] = (ignoredCounts[i.kind] ?? 0) + 1
  const letters = [...margins.values()].sort((a, b) => a.margin - b.margin)
  const totalPages = Math.ceil(pages.length / opt.limit)
  if (opt.page > 1 && opt.page > totalPages) throw Error('接点拼图只有 ' + totalPages + ' 页')
  const tiles = pages.slice((opt.page - 1) * opt.limit, opt.page * opt.limit)
  const montage =
    opt.montage && !partial ? await contactSheet(source, tiles, opt.size, span, cancelled) : undefined
  if (!partial) progress?.(1)
  return {
    from,
    to: frame,
    ...(partial && { partial: true, requestedTo: to }),
    frames: frame - from,
    fps: source.fps,
    counts,
    ignoredCounts,
    ignoredCount: ignored.length,
    ignored: ignored.sort((a, b) => a.frame - b.frame),
    newlyIgnoredCount: newlyIgnored.length,
    newlyIgnored,
    untrackedRules: [...unknownRules],
    reviews,
    reviewCount: reviews.length,
    warnings: [...warnings],
    cuts: motion.cuts,
    failedFrames: [...failed],
    programs: metrics.rows,
    computeSeconds: metrics.compute,
    total: issues.length,
    issues: issues.sort((a, b) => a.frame - b.frame),
    sample: [paper.width, paper.height],
    flash: {
      ...block,
      block,
      window: windowed,
      red: Math.max(windowed.red, block.red),
      redFrame: extraRed ? windowed.redFrame : block.redFrame,
      redTimes: extraRed ? windowed.redTimes : block.redTimes,
    },
    transparent: {
      first: transparent[0] ?? null,
      frames: transparent,
      count: transparent.length,
      maxArea: maxClear,
      fill: firstFill,
    },
    lines: { samples: lines, corners, largestGap },
    text: {
      count: letters.length,
      margin: threshold,
      worst: letters.slice(0, 64),
      unverified: [...unverified],
      notice: unverified.size ? '部分程序层未申报文字框；若手绘了文字，请用 c.letter 申报边距。' : undefined,
    },
    palette: {
      defined: hasPalette,
      distinct: colors.size,
      outside: [...outside].slice(0, 100),
      colors: [...colors.keys()].slice(0, 100),
    },
    contacts: {
      points: all.length,
      skipped,
      notice: opt.montage && !tiles.length ? '没有可放大的接点，未生成拼图' : undefined,
      obscured: all.filter((q) => !q.visible).length,
      tiles,
      span,
      size: opt.size,
      limit: opt.limit,
      total: pages.length,
      page: opt.page,
      pages: totalPages,
      other: retain ? pages : undefined,
    },
    montage,
  }
}
export async function contactSheet(
  source: Project,
  tiles: Crop[],
  size: number,
  span: number,
  cancelled?: () => boolean,
) {
  let montage: HTMLCanvasElement | undefined
  if (tiles.length) {
    const cols = Math.min(4, tiles.length),
      rows = Math.ceil(tiles.length / cols),
      bottom = 32
    montage = canvas(cols * size, rows * (size + bottom))
    const pen = montage.getContext('2d')!
    pen.fillStyle = '#171624'
    pen.fillRect(0, 0, montage.width, montage.height)
    pen.font = '14px "Microsoft YaHei UI", sans-serif'
    for (const [i, crop] of tiles.entries()) {
      if (cancelled?.()) throw Error('已停止检查')
      await readyFrame(source, crop.frame)
      if (i % 4 === 3) await waitFrame()
      const x = (i % cols) * size,
        y = Math.floor(i / cols) * (size + bottom)
      const { x: u, y: v } = crop.where
      const image = snapshot(source, crop.frame, size, undefined, [u - span * 0.5, v - span * 0.5, span, span])
      pen.drawImage(image, x, y)
      pen.fillStyle = '#e8e4fa'
      pen.fillText('F' + crop.frame + '  ' + crop.name, x + 7, y + size + 21, size - 14)
    }
  }

  return montage
}
export type FlatReport = Awaited<ReturnType<typeof audit>>
