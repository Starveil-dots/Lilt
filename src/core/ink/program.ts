import { z } from 'zod'
import { type Project, type Layer, type Shape, colorSpec, shapeSpec } from '../model'
import { resizer } from './resize'
import { value, type Matrix, mul, identity } from '../motion'
import { anchorsSpec, type Program } from './schema'
import { clockAt, score } from './score'
import { cacheDescription } from '../production/cache-key'
import { samplingTime } from '../production/timing'
import { clipID, type Shot } from '../production/data'
import { cameraAt, cameraPose, cameraRate } from '../production/cuts'
import { mouthValues } from './live-inputs'
import type { VectorPacket } from './machine'
import { spriteBox, spriteTransform } from './sprite'

type Start = Awaited<ReturnType<typeof import('./machine').startMachine>>
type Machine = ReturnType<Start>
let engine: Start | undefined, loading: Promise<void> | undefined
export async function initPrograms() {
  if (!loading)
    loading = import('./machine')
      .then((m) => m.startMachine())
      .then((q) => {
        engine = q
      })
      .catch((e) => {
        loading = undefined
        throw e
      })
  return loading
}
export async function preparePrograms(p: Project) {
  if ([p, ...(p.clips ?? [])].some((c) => c.layers.some((l) => l.live?.program))) await initPrograms()
}
export type Recipe = {
  skipped?: boolean
  metrics?: { bytes: number; ms: number; steps: number; warning?: string }
  paths: Shape[]
  points: z.infer<typeof anchorsSpec>
  parts: Record<string, Shape[]>
  stats: Record<string, unknown>
  all: Shape[]
}
export function retainedPaths(r: Recipe, split?: Set<string>) {
  if (!split?.size) return r.all
  const named = Object.keys(r.parts)
  if (named.every((k) => split.has(k))) return r.paths
  const separated = new Set(named.filter((k) => split.has(k)).flatMap((k) => r.parts[k]))
  return r.all.filter((s) => !separated.has(s))
}
type FrameInput = {
  anchors?: Record<string, [number, number]>
  cords?: Record<string, [number, number][][]>
  axes?: Record<string, Matrix>
}
type Entry = {
  program: Program
  layer: string
  revision: unknown[]
  sources: unknown[]
  fixed: string
  code: string
  usesVoice: boolean
  usesCamera: boolean
  shot?: Shot
  box?: Machine
  heap?: number
  sampled?: number
  cost?: number
  frames: Map<string, Recipe>
  refs: string[]
  constant: boolean
  // The local interpreter's cursor and the contiguous cached prefix can
  // differ: a worker can have drawn frames this interpreter hasn't visited.
  last: number
  through: number
  evicted: boolean
  pending?: (t: number) => Promise<void> | undefined
  bytes: number
  texts: Map<string, number>
}
const pool = new Map<Program, Entry>()
let serial = 0
let observe: ((id: string) => void) | undefined
export function countDraws<T>(count: (id: string) => void, render: () => T) {
  const old = observe
  observe = count
  try {
    return render()
  } finally {
    observe = old
  }
}
const written = new WeakMap<Recipe, number>()
// Disk packets for a single frame arrive in arbitrary layer order. A
// layer-level LRU could discard the very sample that just came back, while
// another layer still held a hundred old frames. Order by individual use.
const touched = new WeakMap<Recipe, number>()
let access = 0
function cached(e: Entry, key: string) {
  const item = e.frames.get(key)
  if (item) {
    e.frames.delete(key)
    e.frames.set(key, item)
    touched.set(item, ++access)
  }
  return item
}
const inputs = new WeakMap<Recipe, string>()
const recordSize = new WeakMap<Recipe, number>()
export function vectorSlot(p: Project, l: Layer, view?: unknown) {
  const pr = l.live?.program
  if (!pr?.enabled) return
  const e = acquire(p, l, pr, view)
  return {
    token: e,
    fixed: e.constant,
    // Only glyph-bearing packets need to refresh the per-character stroke map.
    identity: () =>
      cacheDescription([
        pr.images ? 3 : pr.glyphs ? 2 : 1,
        e.layer,
        pr,
        JSON.parse(e.fixed),
        e.code,
        e.sources,
      ]),
    hot: (t: number) => !!cached(e, e.constant ? 'still' : input(p, e, t, {})),
    read: (at: number, raw: string) => {
      const { key, json, metrics } = JSON.parse(raw)
      if (typeof key !== 'string' || typeof json !== 'string' || pool.get(pr) !== e) return
      // A standalone disk frame uses only its own dictionary. It was
      // stored in output coordinates; never apply outputScale a second time.
      const result = convert({ json, ...metrics }, { program: { ...pr, outputScale: undefined }, refs: [] })
      remember(e, at, key, result)
      written.set(result, 0)
    },
  }
}
export function standalone(r: Recipe) {
  return JSON.stringify({ key: inputs.get(r), metrics: r.metrics, json: recipeOutput(r) })
}
export function recipeOutput(r: Recipe) {
  const ids = new Map<string, number>(),
    extra: string[] = []
  function ref(d: string) {
    if (!ids.has(d)) {
      ids.set(d, 4096 + extra.length)
      extra.push(d)
    }
    return ids.get(d)!
  }
  const sections = new Map<Shape, string>()
  for (const [name, parts] of Object.entries(r.parts)) for (const item of parts) sections.set(item, name)
  const clipSets: Cut[][] = [],
    lookup = new Map<Shape['clips'], number>()
  const shapes = r.all.map((shape) => {
    const { d, matrix, clips, sprite, ...style } = shape
    let cut: number | undefined
    if (clips) {
      cut = lookup.get(clips)
      if (cut === undefined) {
        cut = clipSets.length
        lookup.set(clips, cut)
        clipSets.push(clips.map((c) => ({ d: ref(c.d), m: c.matrix ?? identity, rule: c.rule ?? 'nonzero' })))
      }
    }
    return {
      ...style,
      m: matrix ?? 0,
      d: ref(d),
      cut,
      section: sections.get(shape),
      sprite: sprite && { name: sprite.name, tile: sprite.tile, motion: sprite.motion },
    }
  })
  return JSON.stringify({ shapes, points: r.points, stats: r.stats, clipSets, added: [], extra })
}
export const programEpoch = () => serial
export const availableAt = (result: Recipe, epoch: number) => (written.get(result) ?? Infinity) <= epoch
// A lit character can be drawn by many independent script layers. Treat
// them as one per-frame workload; avoid starting workers for a few simple
// strokes that already fit comfortably in the display interval.
export function needsLookahead(p: Pick<Project, 'layers' | 'fps' | 'production'>) {
  let total = 0,
    count = 0
  for (const l of p.layers) {
    const pr = l.live?.program
    if (!pr?.enabled) continue
    if (pr.sequence) return true
    if (Object.keys(pr.inputs ?? {}).length) continue
    const e = pool.get(pr)
    if (e?.constant) continue
    count++
    total += e?.cost ?? 0
  }
  return count >= 2 && (total * p.fps >= 320 || (count >= 4 && !!p.production?.flat?.grades.some((g) => g.rim)))
}
// Sequenced brushes must visit every preceding frame even when playback
// drops a frame. A late clock can otherwise create an ever-growing backlog.
export function sequenceCursor(p: Project) {
  let next = Infinity
  for (const l of p.layers) {
    const pr = l.live?.program
    if (!pr?.enabled || !pr.sequence) continue
    const entry = pool.get(pr)
    if (!entry || entry.layer !== l.id) return 0
    // Don't fill beyond retention: that would evict the start of the shot.
    if (entry.evicted || entry.bytes >= 92 * 1024 * 1024) return
    next = Math.min(next, entry.through)
  }
  return next === Infinity ? undefined : next
}
export function releaseProgram(program: Program) {
  const e = pool.get(program)
  if (e) {
    e.box?.close()
    pool.delete(program)
  }
}
export function clearPrograms() {
  for (const e of pool.values()) e.box?.close()
  pool.clear()
}
export function layerSeed(id: string) {
  let n = 17
  for (const ch of id) n = (Math.imul(n, 31) + ch.codePointAt(0)!) | 0
  return n
}
function staticScene(code: string) {
  // Optimise only ordinary draw functions that never read time or a
  // parameter. Computed property access and reflection stay on the clock.
  const signature = /^\s*function\s+draw\s*\(\s*([\p{L}\p{N}_$,\s]*)\)\s*\{/u.exec(code)
  if (!signature || !code.trimEnd().endsWith('}')) return false
  const body = code.slice(signature[0].length)
  if (/[\[\]\\]|arguments|eval|globalThis|Function|Reflect|Object|\.constructor/.test(body)) return false
  const dynamic = new Set([
    'f',
    'values',
    'frame',
    'params',
    'now',
    'time',
    'beat',
    'slot',
    'since',
    'anchor',
    'camera',
    'mouth',
    'transformOf',
    'curve',
    ...signature[1]
      .split(',')
      .slice(1)
      .map((n) => n.trim()),
  ])
  return !(body.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []).some((token) => dynamic.has(token))
}
const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i])

// A sequential program consumes the entire history of its input anchors.
// A layer which moves an upstream hand must invalidate the rope; unrelated
// typography, backgrounds and unused library entries must not.
function driverInputs(p: Project, pr: Program, view: unknown) {
  const refs: unknown[] = [p.loop, p.frames]
  if (!pr.sequence || !Object.keys(pr.inputs ?? {}).length) return refs
  const clip = clipID(p),
    b = p.production
  refs.push(view, b?.rigs?.[clip])
  // A mixed or turned clip can take its transforms from another action.
  if (b?.strips?.some((s) => s.clip === clip) || b?.turns?.some((s) => s.clip === clip))
    return [...refs, p.layers, b, ...(p.clips ?? []).map((c) => c.layers)]
  const layers = new Map(p.layers.map((v) => [v.id, v]))
  const ids = new Set(Object.values(pr.inputs ?? {}).map((v) => v.layer))
  const art = new Set<string>(),
    code = new Set<string>()
  for (const id of ids) {
    const l = layers.get(id)
    if (!l) continue
    refs.push(l)
    const live = l.live
    for (const parent of [l.parent, live?.dock?.source.layer, live?.part?.owner]) if (parent) ids.add(parent)
    for (const a of Object.values(live?.program?.inputs ?? {})) ids.add(a.layer)
    for (const id of [
      live?.cord?.start.layer,
      live?.cord?.end?.layer,
      live?.cord?.groundLayer,
      live?.cord?.wrap?.layer,
    ])
      if (id) ids.add(id)
    for (const name of Object.values(live?.program?.cards ?? {})) ids.add(name)
    for (const pose of live?.cards ?? []) art.add(pose.art)
    for (const name of Object.values(live?.program?.uses ?? {})) art.add(name)
    for (const name of live?.program?.modules ?? []) code.add(name)
  }
  for (const d of b?.flat?.drawings ?? []) if (art.has(d.id)) refs.push(d)
  for (const m of b?.flat?.modules ?? []) if (code.has(m.id)) refs.push(m)
  for (const x of b?.exposures ?? []) if (x.clip === clip && x.layers.some((id) => ids.has(id))) refs.push(x)
  return refs
}
function compile(p: Project, l: Layer, pr: Program, actors: Layer[], prev?: Entry, view?: unknown) {
  if (!engine) throw Error('程序画笔尚未准备好')
  const flat = p.production?.flat
  const assets = flat?.drawings
  const grid = score(p)
  const shot = view as Shot | undefined
  const revision: unknown[] = [
    p.fps,
    p.width,
    p.height,
    p.frames,
    p.loop,
    flat?.modules,
    assets,
    grid,
    p.production?.voices,
    p.production?.cameras,
    shot,
    p.production?.filmFps,
  ]
  for (const actor of actors) revision.push(actor.live?.cards)
  if (pr.images) revision.push(p.assets)
  if (pr.sequence && Object.keys(pr.inputs ?? {}).length) {
    revision.push(p.layers, p.production, view)
    for (const c of p.clips ?? []) revision.push(c.layers)
  }
  if (prev && prev.layer === l.id && same(revision, prev.revision)) return prev
  const sources = driverInputs(p, pr, view)
  const moduleLines: { name: string; from: number }[] = []
  let offset = 0
  const modules = (pr.modules ?? [])
    .map((id) => {
      const file = flat?.modules?.find((m) => m.id === id)
      if (!file) throw Error('公用代码不存在：' + id)
      moduleLines.push({
        name: file.name === file.id ? file.id : file.id + '（' + file.name + '）',
        from: offset,
      })
      offset += file.code.split('\n').length + 1
      return file.code
    })
    .join('\n;\n')
  const [sx, sy] = pr.outputScale ?? [1, 1]
  const usesVoice = /\bmouth\b/.test(pr.code) || /\bmouth\b/.test(modules)
  const usesCamera = /\bcamera\b/.test(pr.code) || /\bcamera\b/.test(modules)
  if (usesVoice || (pr.sequence && Object.keys(pr.inputs ?? {}).length)) sources.push(p.production?.voices)
  if (pr.images) for (const im of Object.values(pr.images)) sources.push(p.assets[im.asset])
  if (usesCamera || (pr.sequence && Object.keys(pr.inputs ?? {}).length))
    sources.push(cameraAt(p, shot), shot?.from, shot?.to, shot?.reverse, shot?.speed, cameraRate(p, shot))
  const normal = sx === 1 && sy === 1 ? undefined : resizer(1 / sx, 1 / sy)
  const art = Object.fromEntries(
    Object.entries(pr.uses ?? {}).map(([name, id]) => [name, assets?.find((a) => a.id === id)]),
  )
  const lookup = new Map(Object.entries(pr.uses ?? {}).map(([k, id]) => [id, k]))
  const cards = Object.fromEntries(
    Object.keys(pr.cards ?? {}).map((name, i) => [
      name,
      actors[i].live?.cards?.map((key) => {
        const alias = lookup.get(key.art) ?? key.art
        if (!Object.hasOwn(art, alias)) art[alias] = assets?.find((a) => a.id === key.art)
        return { ...(normal?.pose(key) ?? key), art: alias, id: key.art }
      }) ?? [],
    ]),
  )
  if (normal) for (const [id, drawing] of Object.entries(art)) if (drawing) art[id] = normal.draft(drawing)
  const fixed = JSON.stringify({
    api: pr.api,
    moduleLines,
    override: pr.override,
    glyphs: pr.glyphs?.outlines,
    imageNames: pr.images && Object.keys(pr.images),
    art,
    cards,
    width: p.width / sx,
    height: p.height / sy,
    fps: p.fps,
    seed: pr.seed ?? layerSeed(l.id),
    sequence: !!pr.sequence,
    score: grid,
  })
  // Only the code and art actually bound into this brush affect its VM.
  if (
    prev &&
    prev.layer === l.id &&
    prev.code === modules &&
    prev.fixed === fixed &&
    same(prev.sources, sources)
  ) {
    prev.revision = revision
    return prev
  }
  prev?.box?.close()
  const isStatic = staticScene(pr.code)
  const entry: Entry = {
    program: pr,
    usesVoice,
    usesCamera,
    shot,
    layer: l.id,
    revision,
    sources,
    fixed,
    code: modules,
    frames: new Map(),
    refs: [],
    texts: new Map(),
    constant: !!pr.static || (!modules && !pr.sequence && !Object.keys(pr.inputs ?? {}).length && isStatic),
    last: -1,
    through: 0,
    evicted: false,
    bytes: 0,
  }
  return entry
}
function matrix(m: unknown): Matrix | undefined {
  if (!Array.isArray(m) || m.length !== 6 || !m.every(Number.isFinite)) throw Error('变换矩阵无效')
  if (m[0] === 1 && !m[1] && !m[2] && m[3] === 1 && !m[4] && !m[5]) return
  return m as Matrix
}
type Cut = { d: string | number; m: Matrix; rule: 'nonzero' | 'evenodd' }
type Out = Omit<Shape, 'd'> & {
  stamp?: number
  d: string | number
  section?: string
  cut?: number
  m: Matrix | 0
}
const allowed = /^[Mm][MmAaCcHhLlQqSsTtVvZz0-9Ee+.,\s-]*$/
// A long animated contour can contain millions of decimal characters.
// Test the same alphabet in a single pass. Non-ASCII input (including
// Unicode whitespace) follows exactly the original grammar.
const allowedByte = Uint8Array.from({ length: 128 }, (_, i) =>
  Number(allowed.test('M' + String.fromCharCode(i))),
)
function validPath(d: string) {
  if (d[0] !== 'M' && d[0] !== 'm') return false
  for (let i = 1; i < d.length; i++) {
    const code = d.charCodeAt(i)
    if (code > 127) return allowed.test(d)
    if (!allowedByte[code]) return false
  }
  return true
}
function path(d: unknown): string {
  if (typeof d !== 'string' || !validPath(d)) throw Error('无效的路径或非数值坐标')
  return d
}
const ink = (v: string) => (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ? v : colorSpec.parse(v))
function opacity(a: number) {
  if (!Number.isFinite(a) || a < 0 || a > 1) throw Error('透明度无效')
  return a
}
// Nonnegative references name persistent SVG paths. Negative ones address
// length-prefixed MLQCZ strokes in this packet only. Decode each exactly
// once, including paths shared by a fill and a stroke.
function strokes(tape: Float64Array) {
  const paths = new Map<number, string>()
  for (let i = 0; i < tape.length; ) {
    const key = -1 - i
    const count = tape[i++]
    if (count === -1) {
      if (i + 11 > tape.length) throw Error('贴图指令不完整')
      i += 11
      continue
    }
    const end = i + count
    if (!Number.isSafeInteger(count) || count <= 0 || end > tape.length) throw Error('画笔线段长度无效')
    let d = ''
    while (i < end) {
      const op = tape[i++]
      if (!Number.isInteger(op) || op < 0 || op > 4) throw Error('画笔线段类型无效')
      d += 'MLQCZ'[op]
      if (op === 4) continue
      d += tape[i++] + ' ' + tape[i++]
      if (op > 1) d += ' ' + tape[i++] + ' ' + tape[i++]
      if (op === 3) d += ' ' + tape[i++] + ' ' + tape[i++]
    }
    if (i !== end) throw Error('画笔线段不完整')
    paths.set(key, path(d))
  }
  return paths
}
function convert(
  { json, tape, bytes, ms, steps, warning }: VectorPacket,
  e: Pick<Entry, 'refs' | 'program'>,
): Recipe {
  const raw = JSON.parse(json) as {
    points: Recipe['points']
    stats: Record<string, unknown>
    shapes: (Out | number)[]
    added: string[]
    extra?: string[]
    reset: boolean
    clipSets: Cut[][]
  }
  if (!Array.isArray(raw.shapes) || raw.shapes.length > 30000) throw Error('画笔输出无效')
  if (raw.reset) e.refs.length = 0
  if (!Array.isArray(raw.added) || e.refs.length + raw.added.length > 4096) throw Error('画笔路径索引无效')
  for (const d of raw.added) e.refs.push(path(d))
  const extra = raw.extra?.map(path)
  const pen = tape && strokes(tape)
  const resolve = (ref: string | number) => {
    if (typeof ref === 'string') return path(ref)
    const d = ref < 0 ? pen?.get(ref) : ref >= 4096 ? extra?.[ref - 4096] : e.refs[ref]
    if (!Number.isSafeInteger(ref) || !d) throw Error('未定义的画笔路径')
    return d
  }
  const points = anchorsSpec.parse(raw.points)
  const scale = e.program.outputScale
  const mOut: Matrix | undefined = scale ? [scale[0], 0, 0, scale[1], 0, 0] : undefined
  if (scale)
    for (const pair of Object.values(points)) {
      pair[0] *= scale[0]
      pair[1] *= scale[1]
    }
  const parts: Record<string, Shape[]> = Object.create(null),
    all: Shape[] = [],
    paths: Shape[] = []
  const clips = raw.clipSets.map((set) => {
    if (set.length > 32) throw Error('嵌套裁切超过 32 层')
    return set.map((c) => {
      const base = matrix(c.m)
      return {
        d: resolve(c.d),
        matrix: mOut ? mul(mOut, base ?? identity) : base,
        rule: c.rule === 'evenodd' ? ('evenodd' as const) : ('nonzero' as const),
      }
    })
  })
  const bank = e.program.images
  const names = bank && Object.keys(bank)
  for (const item of raw.shapes) {
    if (typeof item === 'number' || item.stamp !== undefined) {
      const i = typeof item === 'number' ? item : item.stamp!
      if (
        !names ||
        !bank ||
        !tape ||
        !Number.isSafeInteger(i) ||
        i < 0 ||
        i + 12 > tape.length ||
        tape[i] !== -1
      )
        throw Error('贴图指令无效')
      for (let j = i + 1; j < i + 12; j++) if (!Number.isFinite(tape[j])) throw Error('贴图坐标无效')
      const name = names[tape[i + 1]],
        im = name && bank[name]
      if (!im) throw Error('贴图没有绑定')
      const tile = tape[i + 8] === -1 ? (im.tile ?? 0) : tape[i + 8],
        mode = tape[i + 9]
      if (!Number.isSafeInteger(tile) || tile < 0 || tile >= im.rows * im.cols)
        throw Error('贴图 ' + name + ' 的 tile 超界：' + tile)
      const outer = typeof item === 'number' || !item.m ? undefined : matrix(item.m)
      let m = spriteTransform(tape[i + 2], tape[i + 3], tape[i + 4], tape[i + 5], tape[i + 6])
      const mat = outer && mOut ? mul(mOut, outer) : (outer ?? mOut)
      if (mat) m = mul(mat, m)
      const s: Shape = { d: spriteBox(im), sprite: { name, image: im, tile }, matrix: m }
      const dx = tape[i + 10],
        dy = tape[i + 11]
      if (dx || dy) s.sprite!.motion = mat ? [dx * mat[0] + dy * mat[2], dx * mat[1] + dy * mat[3]] : [dx, dy]
      if (tape[i + 7] !== 1) s.alpha = opacity(tape[i + 7])
      if (mode === 1) s.blend = 'multiply'
      else if (mode === 2) s.blend = 'screen'
      else if (mode === 3) s.blend = 'lighter'
      else if (mode === 4) s.erase = true
      else if (mode !== 0) throw Error('贴图混合模式无效')
      if (typeof item !== 'number') {
        if (item.cut !== undefined) {
          if (!Number.isSafeInteger(item.cut) || !clips[item.cut]) throw Error('未定义的裁切组')
          s.clips = clips[item.cut]
        }
        if (item.section) (parts[String(item.section)] ??= []).push(s)
        else paths.push(s)
      } else paths.push(s)
      all.push(s)
      continue
    }
    const d = resolve(item.d)
    // The VM only emits declarative data. Copy permitted style fields and
    // keep affine transforms for the canvas, without reparsing every curve.
    const s: Shape = { d }
    if (item.fill) s.fill = ink(item.fill)
    if (item.stroke) {
      s.stroke = ink(item.stroke)
      if (!Number.isFinite(item.width) || item.width! <= 0) throw Error('描边宽度无效')
      s.width = item.width
      if (item.miterLimit !== undefined || item.dash || item.strokeGradient || item.dashOffset !== undefined) {
        const ext = shapeSpec.parse({
          d: 'M0 0',
          stroke: s.stroke,
          miterLimit: item.miterLimit,
          dash: item.dash,
          dashOffset: item.dashOffset,
          strokeGradient: item.strokeGradient,
        })
        if (ext.miterLimit !== undefined) s.miterLimit = ext.miterLimit
        if (ext.dash) s.dash = ext.dash
        if (ext.dashOffset !== undefined) s.dashOffset = ext.dashOffset
        if (ext.strokeGradient) s.strokeGradient = ext.strokeGradient
      }
      if (item.cap === 'square' || item.cap === 'butt') s.cap = item.cap
      if (item.join === 'miter' || item.join === 'bevel') s.join = item.join
    }
    if (item.alpha !== undefined && item.alpha !== 1) s.alpha = opacity(item.alpha)
    if (item.fillAlpha !== undefined) s.fillAlpha = opacity(item.fillAlpha)
    if (item.strokeAlpha !== undefined) s.strokeAlpha = opacity(item.strokeAlpha)
    if (item.gradient) s.gradient = shapeSpec.parse({ d: 'M0 0', gradient: item.gradient }).gradient
    if (item.sprite) {
      const { name, tile, motion } = item.sprite
      const image = bank && Object.hasOwn(bank, name) && bank[name]
      if (!image || !Number.isSafeInteger(tile) || tile < 0 || tile >= image.rows * image.cols)
        throw Error('缓存贴图无效：' + name)
      if (motion && (!Array.isArray(motion) || motion.length !== 2 || !motion.every(Number.isFinite)))
        throw Error('贴图位移无效')
      s.sprite = { image, name, tile, motion }
    }
    if (!s.fill && !s.stroke && !s.gradient && !s.sprite) throw Error('图形缺少颜色')
    if (item.rule === 'evenodd') s.rule = 'evenodd'
    if (item.erase) s.erase = true
    if (item.blend !== undefined) {
      if (s.erase || (item.blend !== 'multiply' && item.blend !== 'screen' && item.blend !== 'lighter'))
        throw Error('画笔混合模式无效')
      s.blend = item.blend
    }
    const m = item.m === 0 ? undefined : matrix(item.m)
    if (m) s.matrix = m
    if (item.cut !== undefined) {
      if (!Number.isSafeInteger(item.cut) || !clips[item.cut]) throw Error('未定义的裁切组')
      s.clips = clips[item.cut]
    }
    if (item.clip) s.clip = Array.isArray(item.clip) ? item.clip.map(path) : path(item.clip)
    if (mOut) s.matrix = mul(mOut, s.matrix ?? identity)
    if (item.section) (parts[String(item.section)] ??= []).push(s)
    else paths.push(s)
    all.push(s)
  }
  return {
    points,
    paths,
    parts,
    all,
    stats: raw.stats ?? {},
    metrics: { bytes: bytes ?? json.length + (tape?.byteLength ?? 0), ms: ms ?? 0, steps: steps ?? 0, warning },
  }
}
function input(p: Project, e: Entry, at: number, { anchors = {}, cords, axes }: FrameInput) {
  const params = Object.fromEntries(
    Object.entries(e.program.parameters).map(([k, v]) => [k, value(v.track, at, p)]),
  )
  const scale = e.program.outputScale
  if (scale)
    anchors = Object.fromEntries(
      Object.entries(anchors).map(([name, [x, y]]) => [name, [x / scale[0], y / scale[1]]]),
    )
  if (scale && cords)
    cords = Object.fromEntries(
      Object.entries(cords).map(([k, parts]) => [
        k,
        parts.map((path) => path.map(([x, y]) => [x / scale[0], y / scale[1]])),
      ]),
    )
  if (scale && axes)
    axes = Object.fromEntries(
      Object.entries(axes).map(([id, m]) => [id, mul([1 / scale[0], 0, 0, 1 / scale[1], 0, 0], m)]),
    )
  const mouths = e.usesVoice ? mouthValues(p, at) : undefined
  let camera
  if (e.usesCamera) {
    const shot = e.shot
    const cam = cameraAt(p, shot)
    const t = shot?.camera
      ? ((shot.reverse ? shot.to - 1 - at : at - shot.from) * cameraRate(p, shot)) / p.fps / shot.speed
      : at
    const q = cam?.enabled ? cameraPose(cam, p, t) : { x: p.width / 2, y: p.height / 2, zoom: 100, rotation: 0 }
    camera = { x: q.x / (scale?.[0] ?? 1), y: q.y / (scale?.[1] ?? 1), zoom: q.zoom, rotation: q.rotation }
  }
  return JSON.stringify({ frame: at, params, anchors, cords, axes, mouths, camera, ...clockAt(p, at) })
}
function remember(e: Entry, at: number, key: string, result: Recipe) {
  if (at === e.through) e.through++
  const existing = cached(e, key)
  if (existing) return existing
  // Tracking data and explicit input curves can dwarf the visual paths.
  const auxiliary =
    key.length +
    (Object.keys(result.stats).length ? JSON.stringify(result.stats).length : 0) +
    Object.keys(result.points).length * 96 +
    128
  recordSize.set(result, auxiliary)
  e.bytes += auxiliary
  inputs.set(result, key)
  written.set(result, ++serial)
  for (const s of result.all) {
    const count = e.texts.get(s.d) ?? 0
    e.bytes += 248 + (count ? 0 : s.d.length)
    e.texts.set(s.d, count + 1)
  }
  e.frames.set(key, result)
  touched.set(result, ++access)
  while (e.frames.size > 1 && (e.frames.size > 720 || e.bytes > 96 * 1024 * 1024)) evict(e)
  let used = 0
  for (const item of pool.values()) used += item.bytes
  while (used > 384 * 1024 * 1024) {
    let victim: Entry | undefined,
      oldest = Infinity
    for (const item of pool.values()) {
      if (item === e && item.frames.size === 1) continue
      const first = item.frames.values().next().value
      if (!first) continue
      const age = touched.get(first) ?? 0
      if (age < oldest) {
        victim = item
        oldest = age
      }
    }
    if (!victim) break
    used -= evict(victim)
  }
  return result
}
function evict(e: Entry) {
  const before = e.bytes
  const [first, item] = e.frames.entries().next().value!
  for (const s of item.all) {
    const count = e.texts.get(s.d)!
    e.bytes -= 248 + (count === 1 ? s.d.length : 0)
    if (count === 1) e.texts.delete(s.d)
    else e.texts.set(s.d, count - 1)
  }
  e.bytes -= recordSize.get(item) ?? 0
  e.frames.delete(first)
  e.evicted = true
  frameDrops++
  return before - e.bytes
}
function tick(p: Project, e: Entry, at: number, anchors: FrameInput): Recipe {
  const data = input(p, e, e.program.static ? 0 : at, anchors)
  const key = e.constant ? 'still' : data
  // A fractional seek or an uncached tail still needs every state change,
  // even when earlier integer frames were rendered by a different VM.
  if (!e.program.sequence) {
    const found = cached(e, key)
    if (found) return found
  }
  // Re-open a discarded interpreter without throwing out its vectors.
  const box = (e.box ??= engine!(e.program.code, e.code, e.fixed))
  const started = performance.now()
  observe?.(e.layer)
  const packet = box.packet(data)
  e.cost = performance.now() - started
  const result = convert(packet, e)
  if (e.sampled === undefined || at - e.sampled >= 20 || (packet.bytes ?? 0) > 1024 * 1024) {
    e.heap = box.memory()
    e.sampled = at
    trimBoxes(e)
  }
  e.last = at
  return remember(e, at, key, result)
}
// The vector LRU and the interpreter LRU have separate budgets. A tiny
// layer should never evict a whole scene just because it is layer 19.
let frameDrops = 0,
  boxDrops = 0
export function evictions() {
  return { frames: frameDrops, boxes: boxDrops }
}
function trimBoxes(current: Entry) {
  const boxes = [...pool.values()].filter((e) => e.box)
  let total = boxes.reduce((n, e) => n + (e.heap ?? 0), 0),
    count = boxes.length
  if (count <= 64 && total <= 384 * 1024 * 1024) return
  for (const e of boxes.sort((a, b) => Number(!!a.program.sequence) - Number(!!b.program.sequence))) {
    if (e === current) continue
    total -= e.heap ?? 0
    e.box?.close()
    e.box = undefined
    e.heap = undefined
    e.sampled = undefined
    e.last = -1
    e.refs = []
    boxDrops++
    if (--count <= 64 && total <= 384 * 1024 * 1024) break
  }
}
function acquire(p: Project, l: Layer, program: Program, view?: unknown) {
  const old = pool.get(program)
  pool.delete(program)
  const actors = Object.values(program.cards ?? {}).map((id) => p.layers.find((v) => v.id === id)!)
  const e = compile(p, l, program, actors, old, view)
  pool.set(program, e)
  while (pool.size > 512) {
    const [key, item] = pool.entries().next().value!
    frameDrops += item.frames.size
    releaseProgram(key)
  }
  return e
}
export type SequenceScript = { code: string; modules: string; fixed: string; inputs: (string | null)[] }

// Export runs independent pen programs ahead of the compositor. A feed has
// its own VM dictionary, but enters the ordinary LRU only at consumption.
// It cannot advance a sequence, touch an input graph, or evict a frame that
// the compositor has not used yet.
export function exportFeed(p: Project, l: Layer, frames: number[], onDisk: (t: number) => boolean) {
  const program = l.live?.program
  if (!program?.enabled || program.sequence || program.static || Object.keys(program.inputs ?? {}).length)
    return
  const e = pool.get(program)
  if (!e || e.pending || e.constant || e.layer !== l.id || e.cost === undefined) return
  // A short first exposure can be blank while the rest is dense.
  // In a complex scene retain one lane for those large scripts too.
  const estimated = Math.max(e.cost, program.code.length >= 32768 ? 8 : 0)
  if (estimated < (program.images ? 2 : 5)) return
  // once() may legitimately keep a large user-owned stencil in the
  // original VM. Do not rebuild such mutable state in another interpreter.
  if (/\b(once|globalThis)\b/.test(program.code) || /\b(once|globalThis)\b/.test(e.code)) return
  const seen = new Set<string>()
  const requests: { at: number; data: string; index: number }[] = []
  for (let i = 0; i < frames.length; i++) {
    const at = samplingTime(p, l, frames[i])
    if (onDisk(at) || skipProgram(p, l, at)) continue
    const data = input(p, e, at, {})
    if (e.frames.has(data) || seen.has(data)) continue
    seen.add(data)
    requests.push({ at, data, index: i })
  }
  const cost = estimated * requests.length
  if (requests.length < 4 || cost < (program.images ? 130 : 250)) return
  const valid = () => pool.get(program) === e && !e.pending
  return {
    layer: l.name,
    id: l.id,
    cost,
    valid,
    build(part: number, total: number) {
      const batch = requests.filter((_, i) => i % total === part)
      const dictionary = { program, refs: [] as string[] }
      const script: SequenceScript = {
        code: program.code,
        modules: e.code,
        fixed: e.fixed,
        inputs: batch.map((r) => r.data),
      }
      return {
        script,
        indices: batch.map((r) => r.index),
        commit(i: number, packet: VectorPacket) {
          if (!valid()) return false
          const { at, data } = batch[i]
          const result = convert(packet, dictionary)
          e.cost = packet.ms ?? e.cost
          remember(e, at, data, result)
          return true
        },
      }
    },
  }
}

// A paused preview may already own the only up-to-date sequential VM.
// Let preflight consume its remaining packets, instead of replaying history.
export function pendingProgram(p: Project, t: number) {
  if (!Number.isInteger(t)) return
  for (const layer of p.layers) {
    const pr = layer.live?.program
    if (!pr?.enabled) continue
    const e = pool.get(pr)
    if (e?.pending && t >= e.through) {
      const wait = e.pending(t)
      if (wait) return wait
    }
  }
}

/** One interpreter per continuous sequence. The worker gets no project,
 * images or file handles, just the same immutable inputs as the local VM. */
export function sequenceFeed(p: Project, l: Layer, end: number, first = 0) {
  const program = l.live?.program
  if (!program?.enabled || Object.keys(program.inputs ?? {}).length || program.appearance?.skipOutside) return
  const e = acquire(p, l, program)
  if (e.evicted || end > 720 || end <= 0) return
  const token = e.refs
  const dictionary = { program, refs: [] as string[] }
  const hot = e.through >= end || (e.constant && e.frames.has('still'))
  const inputs = Array.from({ length: hot ? 0 : end }, (_, i) => {
    if (!program.sequence && i < first) return null
    const data = input(p, e, program.static ? 0 : i, {})
    return !program.sequence && e.frames.has(e.constant ? 'still' : data) ? null : data
  })
  let received = 0
  const valid = () => pool.get(program) === e && e.refs === token && !e.evicted
  return {
    layer: l.name,
    cost: Math.max(0.05, e.cost ?? 1),
    script: { code: program.code, modules: e.code, fixed: e.fixed, inputs },
    valid,
    available: () => (hot ? end : program.sequence ? e.through : Math.max(e.through, received)),
    received: () => received,
    connect(request: NonNullable<Entry['pending']>) {
      e.pending = request
      return () => {
        if (e.pending === request) e.pending = undefined
      }
    },
    accept(at: number, packet: VectorPacket | null) {
      if (!valid()) return false
      if (at !== received || at >= inputs.length) throw Error('程序预览帧顺序不符')
      const data = inputs[at]
      if (data === null) {
        if (packet !== null) throw Error('收到重复程序帧')
        if (at >= first && at === e.through) e.through++
      } else {
        if (!packet) throw Error('缺少程序帧')
        const result = convert(packet, dictionary)
        remember(e, at, e.constant ? 'still' : data, result)
      }
      received++
      return valid()
    },
  }
}
// Warm independent sequential brushes incrementally on big seeks. A VM
// awaiting preview-worker packets must keep that worker's dictionary.
export function* seekSequence(p: Project, t: number, view?: unknown) {
  if (t < 2) return
  for (const layer of p.layers) {
    const pr = layer.live?.program
    if (!pr?.enabled || !pr.sequence || Object.keys(pr.inputs ?? {}).length) continue
    const at = samplingTime(p, layer, t)
    const e = acquire(p, layer, pr, view)
    if (e.pending || e.frames.has(input(p, e, at, {}))) continue
    if (at < e.last || !Number.isInteger(e.last)) rewind(e)
    for (let n = e.last + 1; n < at; n++) {
      if (pool.get(pr) !== e || e.last !== n - 1) break
      try {
        tick(p, e, n, {})
      } catch (error) {
        releaseProgram(pr)
        throw Error('程序层「' + layer.name + '」第 ' + n + ' 帧：' + String((error as Error).message ?? error))
      }
      yield { layer: layer.id, frame: n }
    }
  }
}
function rewind(e: Entry) {
  e.box?.close()
  e.box = undefined
  e.refs = []
  e.pending = undefined
  e.sampled = undefined
  e.last = -1
  e.through = 0
}
export function onStage(program: Program, frame: number) {
  return program.appearance?.ranges.some((r) => r.from <= frame && frame < r.to) ?? true
}

// Suppression is an explicit promise that the brush produces no off-stage
// geometry or signals. Known downstream readers override that promise.
export function drivesScene(p: Project, id: string) {
  return (
    p.layers.some(({ live }) => {
      const c = live?.cord
      return (
        live?.part?.owner === id ||
        live?.dock?.source.layer === id ||
        c?.start.layer === id ||
        c?.end?.layer === id ||
        c?.wrap?.layer === id ||
        c?.groundLayer === id ||
        Object.values(live?.program?.inputs ?? {}).some((i) => i.layer === id)
      )
    }) ||
    !!p.production?.flat?.grades.some(
      (g) => (g.rim?.signal || g.rim?.signals?.length) && (!g.layers.length || g.layers.includes(id)),
    )
  )
}
export function skipProgram(p: Project, l: Layer, at: number) {
  const pr = l.live?.program
  return !!(pr?.appearance?.skipOutside && !pr.sequence && !onStage(pr, at) && !drivesScene(p, l.id))
}
export function runProgram(
  p: Project,
  l: Layer,
  t: number,
  program = l.live?.program,
  anchors: FrameInput = {},
  earlier?: (at: number) => FrameInput,
  view?: unknown,
): Recipe {
  if (!program || !engine) throw Error('程序画笔尚未准备好')
  if (skipProgram(p, l, t)) return { paths: [], points: {}, parts: {}, stats: {}, all: [], skipped: true }
  let attempted = t
  try {
    const e = acquire(p, l, program, view)
    if (program.sequence) {
      const key = input(p, e, t, anchors)
      const known = cached(e, key)
      if (known) return known
      if (t < e.last || !Number.isInteger(e.last)) rewind(e)
      for (let i = e.last + 1; i < t; i++) {
        attempted = i
        tick(p, e, i, earlier?.(i) ?? {})
      }
    }
    attempted = t
    return tick(p, e, t, anchors)
  } catch (error) {
    const e = pool.get(program)
    if (e) {
      pool.delete(program)
      e.box?.close()
    }
    const label =
      error instanceof z.ZodError
        ? error.issues[0].message
        : String((error as Error).message ?? error).slice(0, 540)
    const msg = /interrupted|out of memory|stack overflow/i.test(label)
      ? '用尽绘制步数或内存预算，请检查循环和递归。'
      : label
    throw Error('程序层「' + l.name + '」第 ' + attempted + ' 帧：' + msg)
  }
}
