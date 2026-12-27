import { z } from 'zod'
import { activeCell, type Project, type Layer, type Point } from '../model'
import { point, transform } from '../motion'
import { canvas } from '../images'
import { layerBy } from '../clips'
import { snapshot } from '../render'
import { measuredLetters } from '../ink/letters'
import { partFrames } from '../ink/stage'
import { matchesStroke } from '../ink/trace'
import { waitFrame } from '../png'
import { requireFrame } from './evaluate'
import { readyFrame, atSegment } from './cuts'
import { cropAround, screenAnchor, hitStack } from './review-lens'
import { nearest, silhouette, overlap, type ShapeMask } from './silhouette'
const label = z.string().trim().min(1)
const ref = z.strictObject({
  layer: label,
  part: label.optional(),
  stroke: z.int().nonnegative().optional(),
  point: label.optional(),
  glyph: z.int().nonnegative().optional(),
})
const interval = { from: z.int().nonnegative(), to: z.int().positive() }
const ruleSpec = z.strictObject({
  ...interval,
  id: label,
  kind: z.enum(['touch', 'separate', 'gap', 'readable']),
  a: ref,
  b: ref.optional(),
  px: z.number().nonnegative().optional(),
  maxCovered: z.number().min(0).max(1).optional(),
  alpha: z.int().min(1).max(255).optional(),
  except: z.array(z.strictObject({ ...interval, reason: label })).optional(),
})
export type ContactRule = z.infer<typeof ruleSpec>
type Ref = ContactRule['a'] & { after?: number }
type Finding = {
  frame: number
  shot?: string
  failed: boolean
  reason?: string
  severity: number
  at: Point
  a: Ref
  b?: Ref
  distance?: number
  overlap?: number
  covered?: number
  space: 'stage' | 'screen'
  exception?: string
}
function glyphBox(p: Project, l: Layer, t: number, n: number) {
  const g = measuredLetters(p, l, t).find((q) => q.index === n)
  if (g) return [g.left, g.top, p.width - g.right, p.height - g.bottom]
  const labels = partFrames.get(l)?.stats?.letters
  const row = Array.isArray(labels) ? labels[n] : undefined
  const xy = (a: any) => [a?.x ?? a?.[0], a?.y ?? a?.[1]]
  const [left, top] = xy(row?.min),
    [right, bottom] = xy(row?.max)
  if (![left, top, right, bottom].every(Number.isFinite)) return
  const m = transform(l, p, t),
    corners = [left, right].flatMap((x) => [top, bottom].map((y) => point(m, x, y)))
  return [
    Math.min(...corners.map((q) => q.x)),
    Math.min(...corners.map((q) => q.y)),
    Math.max(...corners.map((q) => q.x)),
    Math.max(...corners.map((q) => q.y)),
  ]
}
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
function geometry(view: Project, frame: number) {
  const { p, t } = requireFrame(view, frame)
  const w = p.width,
    h = p.height
  const cache = new Map<string, ShapeMask>()
  const lastStroke = (l: Layer, r: Ref) =>
    activeCell(l, t).paths.findLastIndex((_s, i) => matchesStroke(l, i, r))
  const mask = (r: Ref, alpha: number) => {
    const k = JSON.stringify([r, alpha])
    const saved = cache.get(k)
    if (saved) return saved
    const l = layerBy(p, r.layer)
    // Built-in text and c.text supply exact paths. For hand-lettered
    // artwork with only c.letter metadata, clip to its declared box.
    const exact = r.glyph !== undefined && lastStroke(l, r) >= 0
    const area = r.glyph === undefined || exact ? undefined : glyphBox(p, l, t, r.glyph)
    if (!l.visible || (r.glyph !== undefined && !area && !exact))
      return { w, h, count: 0, data: new Uint8Array(w * h) }
    const img = snapshot(
      p,
      t,
      Math.max(w, h),
      l.id,
      undefined,
      r.part || r.stroke !== undefined || r.after !== undefined || exact
        ? { ...r, glyph: exact ? r.glyph : undefined, layer: l.id, mode: 'only' }
        : undefined,
    )
    const data = img.getContext('2d')!.getImageData(0, 0, w, h)
    img.width = img.height = 1
    const v = silhouette(data.data, w, h, alpha, area)
    if (memory + v.data.byteLength <= 64 * 1024 * 1024) {
      cache.set(k, v)
      memory += v.data.byteLength
    }
    return v
  }
  let memory = 0
  function inspect(rule: ContactRule): Finding {
    const { a, b, kind, alpha = 16 } = rule
    const L = layerBy(p, a.layer),
      R = b ? layerBy(p, b.layer) : undefined
    const exception = rule.except?.find((e) => frame >= e.from && frame < e.to)?.reason
    const entry: Finding = {
      a,
      b,
      space: 'screen',
      frame,
      shot: atSegment(view, frame)?.shot.id,
      failed: false,
      severity: 0,
      at: { x: w / 2, y: h / 2 },
      exception,
    }
    const missing = (why: string): Finding => ({
      ...entry,
      failed: true,
      reason: why,
      severity: Number.MAX_SAFE_INTEGER,
    })
    const distance = (d: number, at: Point): Finding => {
      const delta = kind === 'touch' ? d - (rule.px ?? 0) : (rule.px ?? 1) - d
      return {
        ...entry,
        distance: d,
        at,
        failed: delta > 0,
        severity: delta,
        reason: delta > 0 ? (kind === 'touch' ? '未接触' : '间距不足') : undefined,
      }
    }
    if (a.point && b?.point && R) {
      entry.space = 'stage'
      const u = screenAnchor(p, L, t, a.point),
        v = screenAnchor(p, R, t, b.point)
      if (!u || !v) return missing('缺少接点')
      return distance(Math.hypot(u.stage.x - v.stage.x, u.stage.y - v.stage.y), middle(u.screen, v.screen))
    }
    const left = mask(a, alpha)
    if (!left.count)
      return kind === 'separate' || kind === 'gap'
        ? { ...entry, reason: '一侧未出场' }
        : missing('目标无可见轮廓')
    const pick = (at: number) => ({ x: (at % w) + 0.5, y: Math.floor(at / w) + 0.5 })
    if (kind === 'readable') {
      const start = p.layers.indexOf(L)
      const firstStroke = lastStroke(L, a)
      const targets: Ref[] = b
        ? [b]
        : p.layers
            .slice(start + 1)
            .filter((l) => l.visible)
            .map((l) => ({ layer: l.id }))
      if (!b && firstStroke >= 0 && firstStroke < activeCell(L, t).paths.length - 1)
        targets.unshift({ layer: L.id, after: firstStroke })
      let total = 0,
        maxHits = 0,
        at = left.data.indexOf(1),
        blocker: Ref | undefined
      const covered = new Uint8Array(w * h)
      for (const source of targets) {
        const other = layerBy(p, source.layer)
        if (p.layers.indexOf(other) < start) continue
        if (other === L && (firstStroke < 0 || lastStroke(L, source) <= firstStroke)) continue
        const right = mask(other === L ? { ...source, after: firstStroke } : source, alpha)
        let hits = 0,
          first = -1
        for (let i = 0; i < left.data.length; i++)
          if (left.data[i] && right.data[i]) {
            if (!covered[i]) {
              covered[i] = 1
              total++
            }
            if (first < 0) first = i
            hits++
          }
        if (hits > maxHits) {
          maxHits = hits
          at = first
          blocker = other === L && source.after !== undefined ? { layer: L.id } : source
        }
      }
      const ratio = total / left.count,
        failed = ratio > (rule.maxCovered ?? 0)
      return {
        ...entry,
        at: pick(at),
        b: blocker ?? b,
        failed,
        covered: ratio,
        overlap: total,
        severity: ratio,
        reason: failed ? '读数被遮挡' : undefined,
      }
    }
    const right = mask(b!, alpha)
    if (!right.count) return kind === 'touch' ? missing('另一侧无可见轮廓') : { ...entry, reason: '一侧未出场' }
    const shared = overlap(left, right)
    if (kind === 'separate')
      return {
        ...entry,
        failed: !!shared.pixels,
        severity: shared.pixels,
        overlap: shared.pixels,
        at: pick(shared.at < 0 ? left.data.indexOf(1) : shared.at),
        reason: shared.pixels ? '轮廓交叠' : undefined,
      }
    if (shared.pixels) return { ...distance(0, pick(shared.at)), overlap: shared.pixels }
    const pair = nearest(left, right)!
    return distance(pair.gap, middle(pair.left, pair.right))
  }
  return inspect
}
export async function checkContacts(
  view: Project,
  raw: unknown,
  progress: (n: number, s: string, f: number, total: number) => void,
  options: { montage?: boolean; span?: number } = {},
) {
  const rules = z.array(ruleSpec).min(1).max(256).parse(raw)
  if (new Set(rules.map((r) => r.id)).size !== rules.length) throw Error('规则 ID 不能重复')
  for (const r of rules) {
    if (
      r.to > view.frames ||
      r.to <= r.from ||
      r.except?.some((e) => e.from < r.from || e.to > r.to || e.to <= e.from)
    )
      throw Error(r.id + '：检查区间或例外超出范围')
    if (!r.b && r.kind !== 'readable') throw Error(r.id + '：需指定另一侧 b')
    for (const s of [r.a, r.b])
      if (s?.point && (s.part || s.stroke !== undefined || s.glyph !== undefined))
        throw Error(r.id + '：接点不能与笔画或字形混用')
    if ((r.a.point || r.b?.point) && (!r.a.point || !r.b?.point || !['gap', 'touch'].includes(r.kind)))
      throw Error(r.id + '：接点距离请同时指定两侧 point，使用 touch 或 gap')
  }
  const reports = rules.map((rule) => ({
    id: rule.id,
    kind: rule.kind,
    checked: 0,
    failed: 0,
    ignored: 0,
    first: null as number | null,
    last: null as number | null,
    worst: undefined as Finding | undefined,
    exceptions: [] as Finding[],
  }))
  const start = Math.min(...rules.map((r) => r.from)),
    end = Math.max(...rules.map((r) => r.to))
  let tick = performance.now()
  for (let f = start; f < end; f++) {
    let read: ReturnType<typeof geometry> | undefined
    for (const [i, r] of rules.entries()) {
      if (f < r.from || f >= r.to) continue
      if (!read) {
        await readyFrame(view, f)
        read = geometry(view, f)
      }
      const finding = read(r),
        s = reports[i]
      s.checked++
      if (finding.exception) {
        if (finding.failed) {
          s.ignored++
          if (s.exceptions.length < 16) s.exceptions.push(finding)
        }
        continue
      }
      if (finding.failed) {
        s.failed++
        s.first ??= f
        s.last = f
      }
      if (
        !s.worst ||
        Number(finding.failed) > Number(s.worst.failed) ||
        (finding.failed === s.worst.failed && finding.severity > s.worst.severity)
      )
        s.worst = finding
    }
    progress((f - start + 1) / (end - start), '检查接触与遮挡', f - start + 1, end - start)
    if (performance.now() - tick > 35) {
      await waitFrame()
      tick = performance.now()
    }
  }
  const span = z.number().min(4).max(8192).default(144).parse(options.span)
  for (const s of reports) {
    const f = s.worst
    if (!f?.overlap || s.kind !== 'readable' || !f.b || f.b.stroke !== undefined || f.b.part !== undefined)
      continue
    const { hits } = await hitStack(view, f.frame, { ...f.at, layer: f.b.layer, limit: 1 })
    const hit = hits[0]
    if (hit) f.b = { ...f.b, stroke: hit.stroke, part: hit.part }
  }
  const worst = reports
    .filter((r) => r.worst)
    .sort((a, b) => Number(!!b.failed) - Number(!!a.failed))
    .slice(0, 24)
  let montage: string | undefined
  if (options.montage && worst.length) {
    const cols = Math.min(worst.length, 3),
      board = canvas(cols * 320, Math.ceil(worst.length / cols) * 354)
    const g = board.getContext('2d')!
    g.fillStyle = '#151621'
    g.fillRect(0, 0, board.width, board.height)
    for (const [i, r] of worst.entries()) {
      const f = r.worst!,
        x = (i % cols) * 320,
        y = Math.floor(i / cols) * 354
      await readyFrame(view, f.frame)
      const crop = cropAround(view, f.at, span)
      const tile = snapshot(view, f.frame, 320, undefined, crop)
      g.drawImage(tile, x + (320 - tile.width) / 2, y + (320 - tile.height) / 2)
      g.fillStyle = r.failed ? '#ffc177' : '#8edcb9'
      g.font = '16px "Microsoft YaHei UI"'
      g.fillText(r.id + ' · F' + f.frame + ' · ' + (f.reason ?? '通过'), x + 8, y + 342, 304)
    }
    montage = board.toDataURL('image/png').split(',')[1]
  }
  return {
    rules: reports,
    total: reports.reduce((s, r) => s + r.failed, 0),
    ignored: reports.reduce((s, r) => s + r.ignored, 0),
    montage,
  }
}
