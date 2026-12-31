import { z } from 'zod'
import { Immer } from 'immer'
import type { Shot } from '../production/data'
import {
  type Project,
  type Track,
  type Cue,
  type Moment,
  type Key,
  allTracks,
  poseChannels,
  idSpec,
  near,
  easing,
  moment,
  clamp,
  colorSpec,
} from '../model'
import { book, clipID, must } from '../production/data'
import { type Flat, type BeatMap, type Program, beatSpec, lineSpec, tag } from './schema'
import { rigTracks } from '../production/relations'
import { clipProject, layerBy } from '../clips'
import { putKey, value } from '../motion'
import { byBone, rigOf } from '../production/rig'

export function importScore(text: string) {
  const source = text
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^(?:window\.)?TIMING\s*=\s*/, '')
    .replace(/;\s*$/, '')
  // A timing.js file is read strictly as JSON data. It is never executed.
  const input =
    source.startsWith('[') || source.startsWith('{') ? JSON.parse(source) : source.split(/[;,\s]+/).map(Number)
  return beatSpec.parse({
    base: input.base,
    beats: Array.isArray(input) ? input : input.beats,
    s0: input.s0 ?? 0,
    division: input.division ?? 4,
    offset: input.offset ?? 0,
    lines: input.lines ?? [],
  })
}
export function flat(p: Project): Flat {
  p.version = 4
  return (book(p).flat ??= {
    drawings: [],
    beats: {},
    style: '',
    colors: [],
    grades: [],
    subtitles: [],
    language: 'none',
  })
}
export const beatCommand = z.strictObject({
  op: z.literal('beats'),
  base: beatSpec.shape.base,
  film: z.boolean().optional(),
  inherit: z.boolean().optional(),
  start: z.number().optional(),
  beats: z.array(z.number()).min(2).optional(),
  s0: z.number().optional(),
  line: z.union([z.number(), z.string()]).optional(),
  char: z.int().positive().optional(),
  slot: z.number().optional(),
  division: z.number().positive().optional(),
  lines: z.array(lineSpec).optional(),
  offset: z.number().optional(),
  index: z.int().nonnegative().optional(),
  seconds: z.number().optional(),
  extend: z.boolean().optional(),
  detach: z.boolean().optional(),
})
export const cueCommand = z.strictObject({
  op: z.literal('key'),
  frame: moment,
  channel: tag,
  layer: tag.optional(),
  param: idSpec.optional(),
  bone: tag.optional(),
  camera: z.boolean().optional(),
  pin: tag.optional(),
  value: z.number().optional(),
  ease: easing.optional(),
  remove: z.boolean().optional(),
})
export const styleCommand = z.strictObject({
  op: z.literal('style'),
  description: z.string().max(10000).optional(),
  colors: z.array(colorSpec).optional(),
})
export type CueEdit = z.infer<typeof cueCommand>
type Stamp = { t: number; when?: Cue }
const inherited = new WeakMap<BeatMap, Map<number, BeatMap>>()
export function score(p: Project) {
  const b = p.production?.flat,
    id = clipID(p)
  if (b?.beats[id]) return b.beats[id]
  if (!b?.film) return
  const begin = b.songStarts?.[id] ?? 0
  const offset = (b.film.offset / (p.production?.filmFps ?? p.fps) - begin) * p.fps
  if (offset === b.film.offset) return b.film
  let map = inherited.get(b.film)
  if (!map) {
    map = new Map()
    inherited.set(b.film, map)
  }
  if (!map.has(offset)) map.set(offset, { ...b.film, offset })
  return map.get(offset)!
}
// Shot-local retiming is a view, not an edit. The game player owns a
// mutable copy of its overrides; never freeze it through a shared draft.
const clockView = new Immer({ autoFreeze: false })
const derived = new WeakMap<Project, WeakMap<Shot, { source: Project; view: Project; start: number }>>()
export function filmClock(root: Project, fps: number, shot: Shot, start: number) {
  const master = root.production!.flat!.film!
  const direction = shot.reverse ? -1 : 1
  const offset = shot.songStart ?? start
  const origin = shot.reverse ? shot.to - 1 : shot.from
  return {
    ...master,
    beats: master.beats.map((n) => n * shot.speed * direction),
    offset:
      origin + fps * shot.speed * direction * (master.offset / (root.production!.filmFps ?? root.fps) - offset),
  }
}
export function filmScored(root: Project, source: Project, shot: Shot, start: number) {
  const master = root.production?.flat?.film
  if (
    !master ||
    shot.inheritBeat === false ||
    !source.production?.flat ||
    source.production.flat.beats[clipID(source)]?.base === 'local'
  )
    return source
  let table = derived.get(root)
  if (!table) {
    table = new WeakMap()
    derived.set(root, table)
  }
  const cached = table.get(shot)
  if (cached && cached.source.layers === source.layers && cached.start === start) return cached.view
  const local = filmClock(root, source.fps, shot, start)
  // A reversed shot has a descending *transient* clock. The published
  // beat, slot and line indices never change or require a second copy.
  const view = clockView.produce(source, (d) => {
    d.production!.flat!.beats[clipID(d)] = local
    relink(d, false, true)
  })
  table.set(shot, { source, view, start })
  return view
}
export function clockAt(p: Project, t: number) {
  const b = score(p)
  if (!b) return { beat: null, slot: null }
  const times = b.beats,
    s = (t - b.offset) / p.fps
  const forward = times.at(-1)! > times[0]
  const i = clamp(
    times.findLastIndex((x) => (forward ? x <= s : x >= s)),
    0,
    times.length - 2,
  )
  const slot = b.s0 + (i + (s - times[i]) / (times[i + 1] - times[i])) * b.division
  const snap = (n: number) => (Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : n)
  return { slot: snap(slot), beat: snap(slot / b.division) }
}
export function timeOf(m: BeatMap, v: Cue, fps: number) {
  let slot: number
  if ('beat' in v) slot = v.beat * m.division
  else if ('slot' in v) slot = v.slot
  else {
    const line =
      m.lines.find((l) => String(l.id) === String(v.line)) ??
      m.lines.find((l) => Number(l.id) === Number(v.line))
    slot = must(line?.s[v.char - 1], '逐拍表找不到第 ' + v.line + ' 句第 ' + v.char + ' 个字')
  }
  const n = (slot - m.s0) / m.division,
    i = clamp(Math.floor(n), 0, m.beats.length - 2)
  return (m.beats[i] + (n - i) * (m.beats[i + 1] - m.beats[i])) * fps + m.offset + (v.offset ?? 0)
}
export function frameNumber(p: Project, when: Moment) {
  const t = typeof when === 'number' ? when : timeOf(must(score(p), '请先导入当前动作的逐拍表'), when, p.fps)
  return near(t, Math.round(t)) ? Math.round(t) : t
}
export function stamp(p: Project, when: Moment, extend = false, boundary = false): Stamp {
  const t = frameNumber(p, when)
  if (!Number.isFinite(t) || t < 0) throw Error('落点在动作之前，请调整逐拍表偏移')
  if (boundary && t === p.frames) return { t, when: typeof when === 'number' ? undefined : when }
  if (t >= p.frames && extend) p.frames = Math.floor(t) + 1
  if (t >= p.frames) throw Error('落点 ' + t.toFixed(3) + ' 超出动作，请先延长时长')
  return { t, when: typeof when === 'number' ? undefined : when }
}
export type TimedSpan = { from: number; to?: number; fromWhen?: Cue; toWhen?: Cue }
export function spanCues(input: { from?: Moment; to?: Moment }, old?: TimedSpan) {
  const cue = (v: Moment | undefined, before?: Cue) =>
    v === undefined ? before : typeof v === 'number' ? undefined : v
  return { fromWhen: cue(input.from, old?.fromWhen), toWhen: cue(input.to, old?.toWhen) }
}
function spans(p: Project, visit: (item: TimedSpan, layer: string, channel: string) => void) {
  const id = clipID(p)
  for (const l of p.layers) if (l.live?.cord) visit(l.live.cord, l.id, 'cord')
  for (const e of p.production?.effects ?? []) if (e.clip === id) visit(e, e.layers[0] ?? e.id, 'effect')
  for (const g of p.production?.flat?.grades ?? [])
    if (!g.shot && g.clip === id) visit(g, g.layers[0] ?? g.id, 'grade')
  for (const e of p.production?.flat?.ignores ?? [])
    if (e.clip === id) visit(e, e.layers[0] ?? e.id, 'checkIgnore')
}
export function lists(
  p: Project,
  visit: (items: Stamp[], label: string, ordered?: boolean, layer?: string, channel?: string) => void,
) {
  for (const l of p.layers) {
    for (const tr of allTracks(l)) {
      const ch =
        poseChannels.find((k) => l[k] === tr) ??
        Object.keys(l.live?.program?.parameters ?? {}).find((k) => l.live!.program!.parameters[k].track === tr)
      visit(tr.keys, l.name, false, l.id, ch ?? 'key')
    }
    visit(l.cells, l.name + ' 画格', false, l.id, 'cel')
    if (l.live?.clipKeys) visit(l.live.clipKeys, l.name + ' 裁切', false, l.id, 'crop')
    if (l.live?.cards) visit(l.live.cards, l.name + ' 画稿', false, l.id, 'swap')
    if (l.live?.cord?.pulses) visit(l.live.cord.pulses, l.name + ' 绷紧', false, l.id, 'pulses')
    if (l.live?.cord?.break) visit([l.live.cord.break], l.name + ' 断弦', false, l.id, 'break')
    if (l.live?.text) visit(l.live.text.onsets, l.name + ' 大字', true, l.id, 'text')
  }
  const rig = rigOf(p)
  for (const sound of p.production?.audio ?? [])
    if (sound.clip === clipID(p) && sound.gainKeys) visit(sound.gainKeys, '音量', false, sound.id, 'gain')
  if (rig) for (const tr of rigTracks(rig)) visit(tr.keys, '骨骼与网格')
  for (const e of p.production?.effects ?? [])
    if (e.clip === clipID(p)) {
      if (e.radius) visit(e.radius.keys, '模糊半径', false, e.id, 'radius')
      for (const [key, tr] of Object.entries(e.parameters ?? {}))
        visit(tr.keys, '效果 ' + key, false, e.id, key)
    }
  for (const g of p.production?.flat?.grades ?? [])
    if (g.clip === clipID(p) && !g.shot && g.clipKeys) visit(g.clipKeys, '组裁切', false, g.id, 'crop')
  const camera = p.production?.cameras[clipID(p)]
  if (camera)
    for (const ch of ['x', 'y', 'zoom', 'rotation'] as const)
      visit(camera[ch].keys, '机位', false, 'camera', ch)
}
export function bindings(p: Project) {
  const refs: { layer: string; channel: string; when: Cue; end?: boolean }[] = []
  lists(p, (items, label, _, layer = label, channel = 'key') => {
    for (const k of items) if (k.when) refs.push({ layer, channel, when: k.when })
  })
  spans(p, (s, layer, channel) => {
    if (s.fromWhen) refs.push({ layer, channel: channel + '.from', when: s.fromWhen })
    if (s.toWhen) refs.push({ layer, channel: channel + '.to', when: s.toWhen, end: true })
  })
  return refs
}
export function clockFacts(p: Project) {
  // A brush can inspect arbitrary parts of c.score, even outside the shot.
  // Keep the full map for those readers and for computed/reflected access.
  const since = new Set<number>()
  const full = (s: string) => {
    // A literal c.since(72) also depends on beat 72 when it precedes
    // the cut. Dynamic lookups must invalidate conservatively.
    const rest = s.replace(/\.\s*since\s*\(\s*(-?\d+(?:\.\d+)?)\s*\)/g, (_, n) => {
      since.add(Number(n))
      return ''
    })
    return /\b(?:score|since|eval|Function|Reflect|globalThis)\b|\\u|\b(?:c|ctx|brush)\s*\[/.test(rest)
  }
  const modules = new Set<string>()
  const broad =
    p.layers.some((l) => {
      const pr = l.live?.program
      if (!pr?.enabled) return false
      for (const id of pr.modules ?? []) modules.add(id)
      return full(pr.code)
    }) || p.production?.flat?.modules?.some((m) => modules.has(m.id) && full(m.code))
  return { grid: score(p), refs: bindings(p), broad: !!broad, since: [...since] }
}
export function relink(p: Project, extend = false, projected = false) {
  let count = 0
  lists(p, (items, label, ordered) => {
    let changed = false
    for (const item of items) {
      if (!item.when) continue
      const at = projected
        ? frameNumber(p, item.when)
        : stamp(p, item.when, extend, label === '机位' || label === '音量').t
      if (!near(at, item.t)) {
        item.t = at
        changed = true
        count++
      }
    }
    if (!changed || ordered) return
    items.sort((a, b) => a.t - b.t)
    if (items.some((v, i) => i && near(v.t, items[i - 1].t)))
      throw Error(label + ' 有两个键移到同一帧；请调整偏移或先解绑。')
  })
  spans(p, (s, layer, channel) => {
    if (!s.fromWhen && !s.toWhen) return
    for (const key of ['from', 'to'] as const) {
      const cue = key === 'from' ? s.fromWhen : s.toWhen
      if (!cue) continue
      const at = projected ? frameNumber(p, cue) : stamp(p, cue, extend, key === 'to').t
      if (!near(at, s[key]!)) {
        s[key] = at
        count++
      }
    }
    if (projected && s.fromWhen && s.toWhen && s.to! < s.from) [s.from, s.to] = [s.to!, s.from]
    if (!projected && s.from >= (s.to ?? p.frames))
      throw Error(layer + ' · ' + channel + ' 调拍后区间为空，请调整拍点或偏移')
  })
  return count
}
export function setBeats(p: Project, cmd: z.infer<typeof beatCommand>) {
  const b = flat(p),
    id = clipID(p),
    old = cmd.film ? b.film : b.beats[id]
  if (cmd.film && cmd.base === 'local') throw Error('本地拍号请在镜头的源动作中设置，不能用于全片拍表')
  if (cmd.inherit) {
    delete b.beats[id]
    ;(b.songStarts ??= {})[id] = cmd.start ?? 0
    return { moved: b.film ? relink(p, cmd.extend) : 0, start: cmd.start ?? 0, inherit: true }
  }
  if (cmd.detach) {
    if (cmd.film) {
      delete b.film
      for (const sound of p.production?.audio ?? [])
        if (sound.clip === '@film') for (const k of sound.gainKeys ?? []) delete k.when
      return { detached: true }
    }
    let count = 0
    lists(p, (items) =>
      items.forEach((k) => {
        if (k.when) {
          delete k.when
          count++
        }
      }),
    )
    spans(p, (s) => {
      if (s.fromWhen) {
        delete s.fromWhen
        count++
      }
      if (s.toWhen) {
        delete s.toWhen
        count++
      }
    })
    delete b.beats[id]
    return { detached: count }
  }
  const beats = (cmd.beats ?? old?.beats ?? []).slice()
  if (cmd.index !== undefined) {
    if (cmd.index >= beats.length || cmd.seconds === undefined) throw Error('拍点编号无效或缺少秒数')
    beats[cmd.index] = cmd.seconds
  }
  if (beats.length < 2) throw Error('至少需要两个拍点（秒）')
  const map = beatSpec.parse({
    base: cmd.base ?? old?.base,
    beats,
    lines: cmd.lines ?? old?.lines ?? [],
    s0: cmd.s0 ?? old?.s0 ?? 0,
    division: cmd.division ?? old?.division ?? 4,
    offset: cmd.offset ?? old?.offset ?? 0,
  })
  if (cmd.line !== undefined) {
    const row = must(
      map.lines.find((l) => String(l.id) === String(cmd.line)),
      '不存在歌词句：' + cmd.line,
    )
    const i = must(cmd.char, '请选择第几个字') - 1
    if (i >= row.s.length) throw Error('字编号超出这一句的范围')
    row.s[i] = must(cmd.slot, '缺少字的拍格')
  }
  if (new Set(map.lines.map((v) => String(v.id))).size !== map.lines.length)
    throw Error('逐拍表中有重复的句子编号')
  if (cmd.film) {
    b.film = map
    let moved = b.beats[id] ? 0 : relink(p, cmd.extend)
    for (const sound of p.production?.audio ?? []) {
      if (sound.clip !== '@film' || !sound.gainKeys) continue
      for (const k of sound.gainKeys)
        if (k.when) {
          const t = timeOf(map, k.when, p.production?.filmFps ?? p.fps)
          if (t < 0 || !Number.isFinite(t)) throw Error('全片音量键被移到画面之前')
          if (!near(k.t, t)) {
            k.t = t
            moved++
          }
        }
      sound.gainKeys.sort((a, b) => a.t - b.t)
      if (sound.gainKeys.some((k, i, list) => i && near(k.t, list[i - 1].t)))
        throw Error('全片音量键调拍后重叠')
    }
    for (const c of p.clips ?? []) {
      if (b.beats[c.action.id]) continue
      const source = clipProject(p, c.action.id)
      moved += relink(source, cmd.extend)
      if (source.frames !== c.frames) c.frames = source.frames
    }
    return {
      beats: beats.length,
      lines: map.lines.length,
      film: true,
      shots: p.production!.shots.length,
      moved,
    }
  }
  b.beats[id] = map
  return { beats: beats.length, lines: map.lines.length, moved: relink(p, cmd.extend) }
}
export function setStyle(p: Project, cmd: z.infer<typeof styleCommand>) {
  const b = flat(p)
  if (cmd.colors) b.colors = [...new Set(cmd.colors.map((c) => c.toLowerCase()))]
  if (cmd.description !== undefined) b.style = cmd.description.trim()
}
export function constrain(param: Program['parameters'][string], v: number) {
  if (param.autoMin) param.min = Math.min(param.min, v)
  if (param.autoMax) param.max = Math.max(param.max, v)
  if (v < param.min || v > param.max) throw Error('参数超出范围：' + param.min + '–' + param.max)
}
function which(p: Project, c: CueEdit) {
  if (Number(!!c.camera) + Number(!!c.bone) + Number(!!c.layer) !== 1)
    throw Error('每条关键帧请指定一个目标：图层、骨骼或摄影机')
  const k = c.channel
  if (c.camera) {
    const cam = must(p.production?.cameras[clipID(p)], '请先建立动作摄影机')
    if (k === 'x' || k === 'y' || k === 'rotation' || k === 'zoom') return cam[k]
  } else if (c.bone) {
    const bone = byBone(must(rigOf(p), '没有骨架'), c.bone)
    if (k === 'x' || k === 'y' || k === 'rotation' || k === 'length') return bone[k]
    if ((k === 'ikX' || k === 'ikY') && bone.ik) return bone.ik[k === 'ikX' ? 'x' : 'y']
  } else {
    const l = layerBy(p, c.layer!)
    if (l.locked) throw Error('目标层已锁定：' + l.name)
    if (l.live?.cord && k === 'ground')
      throw Error('折线地面平移请用 groundX、groundY 通道；随图层旋转请设置 groundLayer')
    if (
      l.live?.cord &&
      (k === 'length' || k === 'floor' || k === 'wind' || k === 'sag' || k === 'groundX' || k === 'groundY')
    ) {
      const cord = l.live.cord
      const tracks = (cord.tracks ??= {})
      if (k === 'groundX' || k === 'groundY') cord.solver = 2
      return (tracks[k] ??= { base: cord[k] ?? (k === 'floor' ? p.height : 0), keys: [] })
    }
    if (c.param || k === 'param') {
      const spec = must(l.live?.program?.parameters[c.param ?? ''], '找不到程序参数')
      if (!c.remove && c.value !== undefined) constrain(spec, c.value)
      return spec.track
    }
    if (c.pin) {
      const pin = must(
        l.pins.find((v) => v.id === c.pin || v.name === c.pin),
        '找不到控制点',
      )
      if (k === 'dx' || k === 'dy' || k === 'close') return pin[k]
    } else for (const n of poseChannels) if (n === k) return l[n]
  }
  throw Error('此目标没有通道：' + c.channel)
}
export function saveKnot(tr: Track, at: Stamp, n: number, ease: Key['ease'] = 'hold') {
  putKey(tr, at.t, n, ease)
  const key = tr.keys.find((k) => near(k.t, at.t))!
  key.when = at.when
}
export function editCue(p: Project, c: CueEdit) {
  flat(p)
  const at = stamp(p, c.frame),
    tr = which(p, c)
  if (c.remove) {
    tr.keys = tr.keys.filter((k) => !near(k.t, at.t))
  } else {
    const n = c.value ?? value(tr, at.t, p)
    if ((c.channel === 'length' || c.channel === 'zoom') && n <= 0) throw Error('缩放比例应为正数')
    if (!tr.keys.length && at.t > 0) putKey(tr, 0, tr.base, 'hold')
    saveKnot(tr, at, n, c.ease)
  }
  return { frame: at.t, when: at.when }
}
