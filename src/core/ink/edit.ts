import { z } from 'zod'
import {
  type Project,
  type Layer,
  shapeSpec,
  uid,
  idSpec,
  moment,
  cueSpec,
  track,
  layer,
  near,
  easing,
  pathData,
} from '../model'
import { layerBy } from '../clips'
import { value } from '../motion'
import { localPaths } from '../morph'
import {
  brushOptions,
  appearanceSpec,
  glyphBank,
  type Program,
  type Drawing,
  type PoseCel,
  type Cord,
  type Live,
  vec,
  tag,
  anchorsSpec,
  cordSpec,
  pulseStyle,
  splitStyle,
  wrapSpec,
  trailSpec,
  issueKind,
  ignoreBounds,
  pieces,
  routeSpec,
  moduleSpec,
} from './schema'
import { flat, stamp, saveKnot, constrain, spanCues, frameNumber } from './score'
import { must, upsert, clipID } from '../production/data'
import { timeline } from '../production/cuts'
import { current, isDraft } from 'immer'
import { paintResults } from './stage'
import { imageInput, bindSprite } from './sprite'
import { retainedPaths } from './program'
import { requireFrame } from '../production/evaluate'
import { setCrop } from './crop'
const snapshot = (p: Project) => (isDraft(p) ? current(p) : p)
function output(p: Project, id: string, t: number) {
  const f = requireFrame(p, t)
  return must(paintResults.get(layerBy(f.p, id)), '图层未启用程序：' + id)
}
export const dest = {
  layer: tag,
  create: tag.optional(),
  index: z.int().nonnegative().optional(),
  below: tag.optional(),
  above: tag.optional(),
}
const contact = z.strictObject({ layer: tag, point: tag })
const timing = { frame: moment, ease: easing.optional() }
const parameter = z.union([
  z.number(),
  z.strictObject({
    name: tag.optional(),
    value: z.number(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().positive().optional(),
  }),
])
export const programCommand = z.strictObject({
  op: z.literal('program'),
  images: z.record(tag, imageInput).nullable().optional(),
  ...brushOptions,
  appearance: appearanceSpec.nullable().optional(),
  glyphs: glyphBank.extend({ outlines: glyphBank.shape.outlines.optional() }).nullable().optional(),
  appendGlyphs: z.boolean().optional(),
  ...dest,
  code: z.string().trim().min(1).max(300000).optional(),
  modules: z.array(idSpec).optional(),
  seed: z.int().nullable().optional(),
  sequence: z.boolean().optional(),
  inputs: z.record(tag, contact).optional(),
  cords: z.record(tag, tag).optional(),
  cards: z.record(tag, tag).optional(),
  params: z.record(idSpec, parameter.nullable()).optional(),
  uses: z.record(tag, tag).optional(),
  enabled: z.boolean().optional(),
  remove: z.boolean().optional(),
})
export const paramCommand = z.strictObject({
  op: z.literal('param'),
  layer: tag,
  param: idSpec,
  ...timing,
  value: z.number().optional(),
  remove: z.boolean().optional(),
})
export const bakeCommand = z.strictObject({
  op: z.literal('bake'),
  layer: tag,
  from: z.int().nonnegative().optional(),
  to: z.int().positive().optional(),
  step: z.int().positive().optional(),
  target: idSpec.optional(),
  name: tag.optional(),
})
export const sketchCommand = z.strictObject({
  op: z.literal('sketch'),
  layer: idSpec,
  art: tag,
  part: tag.optional(),
  name: tag.optional(),
})
export const drawingCommand = z.strictObject({
  op: z.literal('drawing'),
  part: tag.optional(),
  id: idSpec.optional(),
  name: tag.optional(),
  paths: z.array(shapeSpec).optional(),
  parts: pieces.optional(),
  properties: z.string().optional(),
  points: anchorsSpec.optional(),
  source: tag.optional(),
  frame: moment.optional(),
  remove: z.boolean().optional(),
})
export const pointCommand = z.strictObject({
  op: z.literal('anchor'),
  layer: tag.optional(),
  art: tag.optional(),
  name: tag,
  position: vec.optional(),
  remove: z.boolean().optional(),
})
export const moduleCommand = z.strictObject({
  op: z.literal('module'),
  ...moduleSpec.partial().shape,
  id: idSpec,
  remove: z.boolean().optional(),
})
export const partCommand = z.strictObject({
  op: z.literal('part'),
  ...dest,
  owner: tag.optional(),
  name: tag.optional(),
  remove: z.boolean().optional(),
})
const card = {
  ...dest,
  from: moment.optional(),
  clearPosition: z.boolean().optional(),
  dir: z.number().min(-1).max(1).optional(),
  rotation: z.number().optional(),
  flip: z.boolean().optional(),
  size: z.number().positive().optional(),
  still: z.boolean().optional(),
  route: routeSpec.optional(),
  frame: moment,
  art: tag.optional(),
  align: tag.optional(),
  position: vec.optional(),
  remove: z.boolean().optional(),
}
export const swapCommand = z.strictObject({ op: z.literal('swap'), ...card })
export const performCommand = z.strictObject({
  op: z.literal('perform'),
  ...card,
  lift: z.number().nonnegative().optional(),
  force: z.number().min(0).max(6).optional(),
  lead: z.number().nonnegative().optional(),
  settle: z.number().nonnegative().optional(),
})
export const expressionCommand = z.strictObject({
  op: z.literal('face'),
  ...card,
  source: contact.optional(),
  half: tag.optional(),
  duration: z.number().positive().optional(),
  offset: vec.optional(),
  orient: z.boolean().optional(),
  scale: z.boolean().optional(),
})
export const dockCommand = z.strictObject({
  op: z.literal('dock'),
  layer: tag,
  source: contact.nullable(),
  own: tag.optional(),
  offset: vec.optional(),
  orient: z.boolean().optional(),
  scale: z.boolean().optional(),
})
export const cordCommand = z.strictObject({
  ...cordSpec
    .omit({
      start: true,
      end: true,
      pulses: true,
      fromWhen: true,
      toWhen: true,
      break: true,
      wrap: true,
      trail: true,
    })
    .partial().shape,
  groundLayer: tag.nullable().optional(),
  break: z
    .strictObject({ ...splitStyle, frame: moment })
    .nullable()
    .optional(),
  wrap: wrapSpec.extend({ layer: tag }).nullable().optional(),
  trail: trailSpec.nullable().optional(),
  from: moment.optional(),
  to: moment.optional(),
  op: z.literal('cord'),
  ...dest,
  ground: cordSpec.shape.ground.nullable(),
  widths: cordSpec.shape.widths.nullable(),
  pulses: z
    .array(
      z.union([
        z.number().nonnegative(),
        cueSpec.options[0].extend(pulseStyle),
        cueSpec.options[1].extend(pulseStyle),
        cueSpec.options[2].extend(pulseStyle),
        z.strictObject({ frame: moment, ...pulseStyle }),
      ]),
    )
    .optional(),
  start: contact.optional(),
  end: contact.nullable().optional(),
  remove: z.boolean().optional(),
  floor: z.number().nullable().optional(),
})
export const cropCommand = z.strictObject({
  op: z.literal('crop'),
  layer: tag,
  path: pathData.nullable().optional(),
  frame: moment.optional(),
  ease: easing.optional(),
  remove: z.boolean().optional(),
})
export const paintCommands = [
  z.strictObject({
    op: z.literal('checkIgnore'),
    id: idSpec.optional(),
    film: z.boolean().optional(),
    kind: issueKind.optional(),
    region: ignoreBounds.nullable().optional(),
    max: z.number().nonnegative().nullable().optional(),
    from: moment.optional(),
    to: moment.optional(),
    layers: z.array(tag).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    remove: z.boolean().optional(),
  }),
  sketchCommand,
  partCommand,
  moduleCommand,
  programCommand,
  paramCommand,
  bakeCommand,
  drawingCommand,
  pointCommand,
  swapCommand,
  performCommand,
  expressionCommand,
  dockCommand,
  cordCommand,
  cropCommand,
] as const
export type PaintCommand = z.infer<(typeof paintCommands)[number]>
export const paintNames: Record<PaintCommand['op'], string> = {
  checkIgnore: '检查例外',
  sketch: '取出线稿',
  module: '公用代码库',
  part: '画稿分件',
  program: '程序图层',
  param: '程序参数',
  bake: '烘焙程序',
  drawing: '矢量画稿',
  anchor: '命名接点',
  swap: '换画稿',
  perform: '换姿势',
  face: '切换表情',
  dock: '连接部件',
  cord: '连线与飘带',
  crop: '裁切路径',
}
type Destination = z.infer<z.ZodObject<typeof dest>>
export function targetLayer(p: Project, c: Destination) {
  flat(p)
  const { index, below, above } = c
  const count = [index, below, above].filter((v) => v !== undefined).length
  if (count > 1) throw Error('图层位置只选一种：index、below 或 above')
  const neighbor = below ?? above
  const anchor = neighbor && layerBy(p, neighbor)
  let item: Layer
  if (c.create) {
    const id = idSpec.parse(c.layer)
    if (p.layers.some((l) => l.id === id)) throw Error('图层 ID 已存在：' + id)
    item = layer(c.create, p.width, p.height, { id, pivotX: 0, pivotY: 0 })
  } else {
    item = layerBy(p, c.layer)
    if (item.locked) throw Error('请先解锁：' + item.name)
    if (!count) return item
    if (anchor === item) throw Error('不能把图层放到它自己上方或下方')
    p.layers.splice(p.layers.indexOf(item), 1)
  }
  // Resolve relative slots after removing a moved layer, never with a stale index.
  const at = anchor ? p.layers.indexOf(anchor) + (above ? 1 : 0) : (index ?? p.layers.length)
  p.layers.splice(at, 0, item)
  return item
}
export function live(l: Layer): Live {
  return (l.live ??= {})
}
export function requireFree(
  l: Layer,
  type: 'program' | 'cord' | 'text' | 'cards' | 'part' | 'panel' | 'media',
) {
  const used = (['program', 'cord', 'text', 'cards', 'part', 'panel', 'media'] as const).filter(
    (k) => l.live?.[k] && k !== type,
  )
  if (used.length) throw Error('这个图层已有动态内容，请用空层或先移除原来的内容')
}
export function drawing(p: Project, ref: string) {
  const list = p.production?.flat?.drawings ?? []
  return must(list.find((a) => a.id === ref) ?? list.find((a) => a.name === ref), '画稿不存在：' + ref)
}
function editDrawing(p: Project, c: z.infer<typeof drawingCommand>) {
  const list = flat(p).drawings,
    old = list.find((v) => v.id === c.id)
  if (c.remove) {
    if (!old) throw Error('画稿不存在')
    list.splice(list.indexOf(old), 1)
    return old.id
  }
  const id = c.id ?? uid(),
    name = c.name ?? old?.name ?? '画稿 ' + (list.length + 1)
  if (list.some((a) => a.id !== id && (a.name === name || a.name === id || a.id === name)))
    throw Error('画稿重名：' + name)
  let paths = c.paths ?? old?.paths
  if (c.source) {
    const source = layerBy(p, c.source)
    if (c.paths) throw Error('请在原画层和路径中选一个来源')
    const { t } = stamp(p, must(c.frame, '提取画稿请明确指定帧号'))
    if (source.live?.text) {
      const sample = requireFrame(snapshot(p), t)
      paths = localPaths(layerBy(sample.p, source.id), sample.p, sample.t)
    } else
      paths = source.live?.program?.enabled ? output(snapshot(p), source.id, t).all : localPaths(source, p, t)
  }
  if ((paths as import('../model').Shape[] | undefined)?.some((s) => s.sprite))
    throw Error('贴图不能提取为矢量画稿，请保留程序层或导出 PNG')
  let parts = c.parts ?? old?.parts
  if (c.part) {
    if (!c.source && !c.paths) throw Error('请为分件提供原画层或路径')
    parts = { ...parts, [c.part]: paths ?? [] }
    paths = old?.paths ?? []
  }
  if (!paths?.length && !Object.keys(parts ?? {}).length)
    throw Error('请输入矢量路径，或选一个有矢量原画的画格')
  const item: Drawing = {
    id,
    name,
    paths: paths ?? [],
    parts,
    points: c.points ?? old?.points ?? {},
    properties: c.properties ?? old?.properties,
  }
  upsert(list, item)
  return { id, name, paths: item.paths.length, points: item.points, parts: Object.keys(parts ?? {}) }
}
const refPoint = (p: Project, ref: z.infer<typeof contact>) => ({
  layer: layerBy(p, ref.layer).id,
  point: ref.point,
})
function editAnchor(p: Project, c: z.infer<typeof pointCommand>) {
  if (!!c.art === !!c.layer) throw Error('接点应属于一个图层或一张画稿')
  const points = c.art ? drawing(p, c.art).points : (live(targetLayer(p, { layer: c.layer! })).points ??= {})
  if (c.name in Object.prototype) throw Error('请更换接点名')
  if (c.remove) delete points[c.name]
  else points[c.name] = must(c.position, '请指定接点位置')
  return c.name
}
function cardAt(
  p: Project,
  l: Layer,
  c: z.infer<typeof swapCommand> | z.infer<typeof performCommand> | z.infer<typeof expressionCommand>,
) {
  requireFree(l, 'cards')
  const list = (live(l).cards ??= [])
  const at = stamp(p, c.frame)
  const put = (item: PoseCel) => {
    const i = list.findIndex((v) => near(v.t, item.t))
    if (i >= 0) list[i] = item
    else list.push(item)
  }
  const pos = c.from === undefined ? at.t : stamp(p, c.from).t
  const original = list.find((k) => near(k.t, pos))
  if (c.from !== undefined && !original) throw Error('指定的原帧上没有落点')
  if (c.from !== undefined && c.remove) throw Error('移除落点只需要 frame')
  const previousWhen = original?.when
  if (c.from === undefined && original && typeof c.frame === 'number' && previousWhen) at.when = previousWhen
  if (original && c.from !== undefined && !near(pos, at.t)) list.splice(list.indexOf(original), 1)
  const prev = list.findLast((v) => v.t < at.t)
  if (c.remove) {
    const pos = list.findIndex((v) => near(v.t, at.t))
    if (pos < 0) throw Error('此帧没有换画键')
    list.splice(pos, 1)
    if (!list.length) delete live(l).cards
    return
  }
  const a = drawing(p, must(c.art ?? original?.art, '请选择画稿'))
  const align = c.clearPosition && !c.align ? undefined : (c.align ?? original?.align ?? prev?.align)
  if (align && !a.points[align] && !l.live?.points?.[align])
    throw Error('画稿「' + a.name + '」缺少接点：' + align)
  if (c.position && !align) throw Error('指定落点位置时请选一个对齐接点')
  const replaced = list.find((k) => near(k.t, at.t))
  const defaults: Record<string, unknown> = {}
  const next: PoseCel = {
    ...at,
    art: a.id,
    align,
    position: c.clearPosition ? undefined : (c.position ?? original?.position),
    dir: c.dir ?? original?.dir,
    rotation: c.rotation ?? original?.rotation,
    size: c.size ?? original?.size,
    route: c.route ?? original?.route,
    still: c.still ?? original?.still,
    flip: c.flip ?? original?.flip,
  }
  if (c.op === 'perform') {
    next.lead = c.lead ?? original?.lead ?? Math.max(1, Math.round(p.fps * 0.15))
    next.settle = c.settle ?? original?.settle ?? Math.max(1, Math.round(p.fps * 0.19))
    next.force = c.force ?? original?.force ?? 1
    next.lift = c.lift ?? original?.lift ?? 0
    for (const k of ['lead', 'settle', 'force', 'lift'] as const)
      if (c[k] === undefined && original?.[k] === undefined) defaults[k] = next[k]
  }
  if (c.op === 'face') {
    if (c.source)
      live(l).dock = {
        source: refPoint(p, c.source),
        own: align,
        offset: c.offset ?? [0, 0],
        orient: c.orient ?? true,
        scale: c.scale ?? false,
      }
    if (c.half && at.t > 0) {
      const duration = c.duration ?? Math.max(1, Math.round(p.fps / 30))
      const start = Math.max(0, at.t - duration)
      if (prev && prev.t >= start && !prev.transition) throw Error('半闭眼会覆盖上一张表情，请缩短过渡')
      const half = drawing(p, c.half)
      if (align && !half.points[align] && !l.live?.points?.[align]) throw Error('半闭眼画稿缺少接点：' + align)
      put({
        t: start,
        when: at.when ? { ...at.when, offset: (at.when.offset ?? 0) + start - at.t } : undefined,
        art: half.id,
        align,
        transition: true,
      })
    }
  }
  put(next)
  list.sort((a, b) => a.t - b.t)
  return {
    layer: l.id,
    art: a.id,
    frame: at.t,
    defaults,
    movedFrom: c.from !== undefined ? pos : undefined,
    replaced: replaced ? { art: replaced.art, name: drawing(p, replaced.art).name } : undefined,
  }
}
function editProgram(p: Project, l: Layer, c: z.infer<typeof programCommand>) {
  const v = live(l)
  if (c.remove) {
    delete v.program
    return
  }
  requireFree(l, 'program')
  const old = v.program
  const program: Program = {
    api: c.api ?? (old ? old.api : 3),
    static: c.static ?? old?.static,
    appearance: c.appearance === null ? undefined : (c.appearance ?? old?.appearance),
    override: c.override ?? old?.override,
    glyphs: c.glyphs === null ? undefined : c.glyphs ? glyphBank.parse(c.glyphs) : old?.glyphs,
    outputScale: old?.outputScale,
    code: must(c.code ?? old?.code, '请写入 draw 函数'),
    images:
      c.images === null
        ? undefined
        : c.images
          ? Object.fromEntries(
              Object.entries(c.images).map(([name, q]) => [
                name,
                bindSprite(p, q, (ref) => layerBy(p, ref), old?.outputScale),
              ]),
            )
          : old?.images,
    enabled: c.enabled ?? old?.enabled ?? true,
    modules: c.modules ?? old?.modules,
    seed: c.seed === null ? undefined : (c.seed ?? old?.seed),
    sequence: c.sequence ?? old?.sequence,
    cards: c.cards
      ? Object.fromEntries(Object.entries(c.cards).map(([k, id]) => [k, layerBy(p, id).id]))
      : old?.cards,
    inputs: c.inputs
      ? Object.fromEntries(Object.entries(c.inputs).map(([k, r]) => [k, refPoint(p, r)]))
      : old?.inputs,
    parameters: { ...old?.parameters },
    uses: c.uses
      ? Object.fromEntries(Object.entries(c.uses).map(([k, id]) => [k, drawing(p, id).id]))
      : old?.uses,
  }
  if (c.cords) {
    program.inputs = { ...program.inputs }
    for (const [alias, name] of Object.entries(c.cords)) {
      const source = layerBy(p, name)
      if (!source.live?.cord) throw Error('不是连线图层：' + name)
      if (c.inputs?.[alias]) throw Error('输入别名重复：' + alias)
      program.inputs[alias] = { layer: source.id, point: '中点' }
    }
  }
  const removed: string[] = [],
    changed: string[] = []
  for (const [name, item] of Object.entries(c.params ?? {})) {
    if (item === null) {
      if (program.parameters[name]) removed.push(name)
      delete program.parameters[name]
      continue
    }
    const o = typeof item === 'number' ? { value: item } : item
    const before = old?.parameters[name]
    const tr = before?.track
    if (tr?.keys.length && (typeof item === 'number' || tr.base !== o.value || Object.keys(item).length === 1))
      throw Error('参数「' + name + '」已有关键帧，用 param 改；要删除整条轨道请明确传 null')
    const autoMin = o.min === undefined && (!before || !!before.autoMin),
      autoMax = o.max === undefined && (!before || !!before.autoMax)
    const min = autoMin ? Math.min(before?.min ?? 0, -Math.abs(o.value)) : (o.min ?? before!.min)
    const max = autoMax ? Math.max(before?.max ?? 100, o.value, 1) : (o.max ?? before!.max)
    changed.push(name)
    if (min >= max || o.value < min || o.value > max || tr?.keys.some((k) => k.v < min || k.v > max))
      throw Error('参数范围无效：' + name)
    program.parameters[name] = {
      name: o.name ?? before?.name ?? name,
      min,
      max,
      autoMin,
      autoMax,
      step: o.step ?? before?.step ?? 0.1,
      track: tr ? { base: o.value, keys: tr.keys } : track(o.value),
    }
  }
  if (program.static && program.sequence) throw Error('静态层不能同时启用顺序运行')
  if (program.images && program.api !== 3) throw Error('程序贴图需要画笔 api:3')
  if (c.appearance?.ranges.some((r) => r.to > p.frames)) throw Error('出场窗超出动作时长')
  if (program.api !== 3 && (program.override?.length || program.glyphs))
    throw Error('模块替换和程序字库需要显式指定 api:3')
  v.program = program
  const fallbacks = program.glyphs?.outlines
    .filter((g) => g.fallback)
    .map((g) => ({ char: g.char, font: g.fallback }))
  return {
    layer: l.id,
    api: program.api ?? 1,
    params: Object.keys(program.parameters),
    changed,
    removed,
    ...(c.glyphs && {
      glyphs: program.glyphs?.outlines.length,
      fallbacks,
      ...(fallbacks?.length && {
        warning:
          '替代字体：' +
          fallbacks
            .slice(0, 8)
            .map((g) => g.char + ' → ' + g.font)
            .join('，'),
      }),
    }),
  }
}
function parameterKey(p: Project, l: Layer, c: z.infer<typeof paramCommand>) {
  const param = must(l.live?.program?.parameters[c.param], '没有这个参数：' + c.param)
  const at = stamp(p, c.frame),
    tr = param.track
  if (c.remove) tr.keys = tr.keys.filter((k) => !near(at.t, k.t))
  else {
    const v = c.value ?? value(tr, at.t, p)
    constrain(param, v)
    if (!tr.keys.length && at.t > 0) saveKnot(tr, { t: 0 }, tr.base, c.ease ?? 'hold')
    saveKnot(tr, at, v, c.ease ?? 'hold')
  }
  return at.t
}
function bake(p: Project, l: Layer, c: z.infer<typeof bakeCommand>) {
  const prog = must(l.live?.program, '当前图层没有程序')
  const from = c.from ?? 0,
    to = c.to ?? p.frames
  if (to <= from || to > p.frames) throw Error('烘焙区间超出动作')
  if (!prog.enabled) throw Error('请先启用要烘焙的程序')
  const original = snapshot(p)
  const members = p.layers.filter((a) => a.live?.part?.owner === l.id)
  if (members.some((v) => v.locked)) throw Error('分件已锁定；请先解锁')
  const separate = new Set(members.map((a) => a.live!.part!.name))
  const entries = [l, ...members].map((item) => {
    let dest = item
    if (c.target) {
      const id = item === l ? c.target : uid()
      const name = item === l ? (c.name ?? item.name + ' · 烘焙') : item.name + ' · 烘焙'
      if (p.layers.some((a) => a.id === id)) throw Error('图层 ID 已存在：' + id)
      const props = structuredClone({ ...layerBy(original, item.id), id, name })
      if (item === l && props.live?.program) props.live.program.enabled = false
      if (props.live?.part) props.live.part.owner = c.target
      p.layers.splice(p.layers.indexOf(item) + 1, 0, props)
      dest = props
      item.visible = false
    }
    const cells: Layer['cells'] = from > 0 ? [{ t: 0, paths: [] }] : []
    return { item, dest, cells, prev: '' }
  })
  let count = 0
  for (let t = from; t < to; t += c.step ?? 1) {
    const r = output(original, l.id, t)
    if (r.all.some((s) => s.sprite)) throw Error('程序贴图不能烘焙为矢量画格，请保留程序层或输出图集')
    const paths = retainedPaths(r, separate)
    for (const e of entries) {
      const name = e.item.live?.part?.name
      const cel = { paths: name ? (r.parts[name] ?? []) : paths, points: name ? undefined : r.points }
      const data = JSON.stringify(cel)
      if (data !== e.prev) e.cells.push({ t, ...cel })
      e.prev = data
    }
    count++
  }
  for (const { dest, cells } of entries) {
    if (to < p.frames) cells.push({ t: to, paths: [] })
    dest.cells = cells
    dest.morph = 'hold'
  }
  if (!c.target) prog.enabled = false
  return {
    layer: entries[0].dest.id,
    frames: count,
    cells: entries[0].cells.length,
    parts: entries.slice(1).map((e) => ({ id: e.dest.id, cells: e.cells.length })),
  }
}
function editCord(p: Project, l: Layer, c: z.infer<typeof cordCommand>) {
  if (c.remove) {
    delete live(l).cord
    return
  }
  requireFree(l, 'cord')
  const old = l.live?.cord
  const wrap =
    c.wrap === null ? undefined : c.wrap ? { ...c.wrap, layer: layerBy(p, c.wrap.layer).id } : old?.wrap
  const start = c.start
    ? refPoint(p, c.start)
    : must(old?.start ?? (wrap && { layer: wrap.layer, point: wrap.from }), '请选择连线起点')
  const end = c.end === null ? undefined : c.end ? refPoint(p, c.end) : old?.end
  const cord: Cord = {
    solver:
      c.solver ??
      (!old ||
      c.wrap ||
      c.groundLayer ||
      c.break ||
      c.trail ||
      c.preRollMotion ||
      c.groundX !== undefined ||
      c.groundY !== undefined
        ? 2
        : old.solver),
    preRollMotion: c.preRollMotion ?? old?.preRollMotion,
    autoSpeed: c.autoSpeed ?? (c.maxSpeed === undefined ? (old ? old.autoSpeed : true) : false),
    wrap,
    trail: c.trail === null ? undefined : (c.trail ?? old?.trail),
    break:
      c.break === null
        ? undefined
        : c.break
          ? { ...stamp(p, c.break.frame), at: c.break.at, snap: c.break.snap }
          : old?.break,
    groundLayer:
      c.groundLayer === null || c.ground === null
        ? undefined
        : c.groundLayer
          ? layerBy(p, c.groundLayer).id
          : old?.groundLayer,
    groundX: c.groundX ?? old?.groundX,
    groundY: c.groundY ?? old?.groundY,
    tracks: c.tracks ?? old?.tracks,
    ground: c.ground === null ? undefined : (c.ground ?? old?.ground),
    pulses:
      c.pulses?.map((v) => {
        if (typeof v === 'number') return stamp(p, v)
        const { force, hz, ...at } = v
        return { ...stamp(p, 'frame' in at ? at.frame : at), force, hz }
      }) ?? old?.pulses,
    widths: c.widths === null ? undefined : (c.widths ?? old?.widths),
    strands: c.strands ?? old?.strands,
    start,
    end,
    length: c.length ?? old?.length ?? p.height * 0.32,
    sag: c.sag ?? old?.sag ?? 1,
    floor: c.floor === null ? undefined : (c.floor ?? old?.floor),
    wind: c.wind ?? old?.wind ?? 0,
    gravity: c.gravity ?? old?.gravity ?? 900,
    bounce: c.bounce ?? old?.bounce ?? 0.32,
    drag: c.drag ?? old?.drag ?? 0.24,
    stiffness: c.stiffness ?? old?.stiffness ?? 0.12,
    preRoll: c.preRoll ?? old?.preRoll ?? Math.round((c.solver === 1 ? 0.6 : 1.5) * p.fps),
    maxSpeed: c.maxSpeed ?? old?.maxSpeed ?? 1200,
    smooth: c.smooth ?? old?.smooth ?? 0.78,
    segments: c.segments ?? old?.segments ?? 12,
    width: c.width ?? old?.width ?? 5,
    tip: c.tip ?? old?.tip ?? (end ? (c.width ?? 5) : 1),
    color: c.color ?? old?.color ?? p.production?.flat?.colors[0] ?? '#282035',
    edge: c.edge ?? old?.edge,
    outline: c.outline ?? old?.outline ?? 0,
    angle: c.angle ?? old?.angle ?? 90,
    inheritStretch: c.inheritStretch ?? old?.inheritStretch ?? false,
    enabled: c.enabled ?? old?.enabled ?? true,
    ...spanCues(c, old),
    from: c.from === undefined ? (old?.from ?? 0) : stamp(p, c.from).t,
    to: c.to === undefined ? old?.to : stamp(p, c.to, false, true).t,
  }
  if (cord.from >= (cord.to ?? p.frames) || (cord.to ?? 0) > p.frames) throw Error('连线起止帧应在动作内')
  if (cord.preRoll > p.fps * 60) throw Error('预跑时间请控制在一分钟以内')
  live(l).cord = cord
  return l.id
}
export function paintEdit(p: Project, c: PaintCommand) {
  flat(p)
  if (c.op === 'checkIgnore') {
    const rules = (flat(p).ignores ??= [])
    const old = rules.find((r) => r.id === c.id)
    if (c.remove) {
      if (!old) throw Error('没有这条例外')
      rules.splice(rules.indexOf(old), 1)
      return old.id
    }
    const film = c.film ?? old?.clip === '@film'
    const clip = film ? '@film' : clipID(p)
    if (old && old.clip !== clip) throw Error('例外不属于当前检查范围')
    const limit = film ? (timeline(p).at(-1)?.end ?? 0) : p.frames
    if (film && (typeof c.from === 'object' || typeof c.to === 'object'))
      throw Error('整片检查例外请用全片帧号')
    const from = frameNumber(p, c.from ?? old?.from ?? 0),
      to = frameNumber(p, c.to ?? old?.to ?? limit)
    if (from < 0 || from >= to || to > limit) throw Error('例外区间超出检查范围')
    const rule = {
      id: c.id ?? uid(),
      kind: must(c.kind ?? old?.kind, '请指定要记录的检查项目'),
      max: c.max === null ? undefined : (c.max ?? old?.max),
      region: c.region === null ? undefined : (c.region ?? old?.region),
      seen: old?.seen,
      clip,
      from,
      to,
      ...spanCues(c, old),
      layers: c.layers?.map((k) => (film ? idSpec.parse(k) : layerBy(p, k).id)) ?? old?.layers ?? [],
      reason: must(c.reason ?? old?.reason, '请写明例外原因'),
    }
    upsert(rules, rule)
    return rule
  }
  if (c.op === 'module') {
    const list = (flat(p).modules ??= [])
    const prev = list.find((v) => v.id === c.id)
    if (c.remove) {
      if (!prev) throw Error('找不到代码模块')
      list.splice(list.indexOf(prev), 1)
      return
    }
    upsert(list, {
      id: c.id,
      name: c.name ?? prev?.name ?? c.id,
      code: must(c.code ?? prev?.code, '需要模块代码'),
    })
    return c.id
  }
  if (c.op === 'drawing') return editDrawing(p, c)
  if (c.op === 'sketch') {
    const a = drawing(p, c.art)
    const source = c.part ? must(a.parts?.[c.part], '没有选中的分件') : a.paths
    const l = targetLayer(p, { layer: c.layer, create: c.name ?? a.name + ' · ' + (c.part ?? '线稿') })
    l.cells[0].paths = source.map((s) => ({ ...s }))
    live(l).points = { ...a.points }
    return l.id
  }
  if (c.op === 'anchor') return editAnchor(p, c)
  const l = targetLayer(p, 'remove' in c && c.remove ? { layer: c.layer } : c)
  switch (c.op) {
    case 'part': {
      if (c.remove) {
        delete live(l).part
        return
      }
      requireFree(l, 'part')
      live(l).part = { owner: layerBy(p, must(c.owner, '请选择主图层')).id, name: must(c.name, '请选择分件') }
      return l.id
    }
    case 'program':
      return editProgram(p, l, c)
    case 'param':
      return parameterKey(p, l, c)
    case 'bake':
      return bake(p, l, c)
    case 'perform':
    case 'swap':
    case 'face':
      return cardAt(p, l, c)
    case 'cord':
      return editCord(p, l, c)
    case 'crop': {
      const a = live(l)
      if (!c.remove && c.path === undefined) throw Error('请填写裁切路径，或用 null 取消裁切')
      if (c.frame !== undefined)
        a.clipKeys = setCrop(a.clipKeys, stamp(p, c.frame), c.path ?? null, c.ease, c.remove)
      else {
        a.clip = c.remove ? undefined : (c.path ?? undefined)
        delete a.clipKeys
      }
      return l.id
    }
    case 'dock':
      live(l).dock = c.source
        ? {
            source: refPoint(p, c.source),
            own: c.own,
            offset: c.offset ?? [0, 0],
            orient: c.orient ?? false,
            scale: c.scale ?? false,
          }
        : undefined
      return l.id
  }
}
