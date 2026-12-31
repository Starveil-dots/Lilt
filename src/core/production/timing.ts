import { z } from 'zod'
import {
  type Project,
  type Cue,
  type Layer,
  type Track,
  type Cel,
  allTracks,
  near,
  at,
  activeCell,
  EPS,
} from '../model'
import { value } from '../motion'
import { layerBy } from '../clips'
import { retimeNote } from '../note-time'
import { localPaths } from '../morph'
import { clipID, book } from './data'
import { cameraTracks, rigTracks } from './relations'
import { rigOf } from './rig'
import { retimeStrip } from './strip-time'
import { shiftVoices } from './live-time'
import { splitAt, cropTrack } from './curves'

export const timingCommand = z.strictObject({
  op: z.literal('timing'),
  mode: z.enum(['hold', 'insert', 'cut', 'scale', 'move', 'copy', 'reverse', 'expose']),
  from: at,
  to: at.optional(),
  length: z.int().positive().optional(),
  dest: at.optional(),
  layers: z.array(z.string()).optional(),
  step: z.int().min(1).max(12).optional(),
  overwrite: z.boolean().optional(),
  lockMusic: z.boolean().optional(),
  withCamera: z.boolean().optional(),
})
export type TimingCommand = z.infer<typeof timingCommand>
type Item = { t: number; when?: Cue }
// Sliding a beat-bound key edits its local offset. Subsequent score changes
// still move it by the same amount as its syllable or beat.
function relocated<T extends Item>(src: T, t: number): T {
  return {
    ...src,
    t,
    ...(src.when ? { when: { ...src.when, offset: (src.when.offset ?? 0) + t - src.t } } : {}),
  }
}
function put<T extends Item>(out: T[], item: T, replace: boolean) {
  const i = out.findIndex((o) => near(o.t, item.t))
  if (i >= 0 && !replace) throw Error('目标第 ' + item.t + ' 帧已有内容，换一个起点或勾选覆盖目标')
  if (i >= 0) out[i] = item
  else out.push(item)
}
export function samplingTime(p: Project, l: Layer, t: number) {
  const e = p.production?.exposures.findLast(
    (a) => a.clip === clipID(p) && t >= a.from && t < a.to && a.layers.includes(l.id),
  )
  return e ? e.from + Math.floor((t - e.from) / e.step) * e.step : t
}
export function editTiming(p: Project, c: TimingCommand) {
  const { from, mode } = c,
    end = c.to ?? p.frames
  const oldFrames = p.frames,
    clip = clipID(p)
  const layers = c.layers?.length ? [...new Set(c.layers.map((ref) => layerBy(p, ref)))] : p.layers
  const all = layers.length === p.layers.length,
    chosen = new Set(layers.map((l) => l.id))
  if (layers.some((l) => l.locked)) throw Error('选区含锁定层：' + layers.find((l) => l.locked)!.name)
  if (from >= oldFrames || end > oldFrames || end <= from) throw Error('时间范围应在当前动作内，结尾不含该帧')
  if (mode === 'expose') {
    const step = c.step ?? 2
    const b = book(p)
    // The most recent setting wins only inside the selected interval.
    b.exposures = b.exposures.filter(
      (e) => e.clip !== clip || e.from < from || e.to > end || !e.layers.every((id) => chosen.has(id)),
    )
    if (
      step !== 1 ||
      b.exposures.some(
        (e) => e.clip === clip && e.from < end && e.to > from && e.layers.some((id) => chosen.has(id)),
      )
    )
      b.exposures.push({ clip, layers: [...chosen], from, to: end, step })
    return { layers: chosen.size, step }
  }
  const adding = mode === 'hold' || mode === 'insert'
  const offsetting = mode === 'copy' || mode === 'move'
  const len = c.length ?? 1,
    duration = end - from
  const delta = adding ? len : mode === 'scale' ? len - duration : mode === 'cut' ? -duration : 0
  if ((adding || delta !== 0) && !Number.isInteger(delta)) throw Error('调整后总帧数必须是整数')
  if (mode === 'reverse' && end - from < 1) throw Error('时间镜像至少要选中一帧')
  if (offsetting && c.dest === undefined) throw Error('请填写目标起帧')
  const to = c.dest ?? from
  const newLength = offsetting
    ? Math.max(oldFrames, Math.ceil(to + duration))
    : all
      ? oldFrames + delta
      : oldFrames + Math.max(0, delta)
  if (newLength < 1) throw Error('至少要保留一帧')
  const selected = (t: number) => t >= from - EPS && t < end - EPS
  const shift = (t: number) => {
    if (adding) return t + ((mode === 'hold' ? t > from + EPS : t >= from - EPS) ? len : 0)
    if (mode === 'cut') return t < from ? t : t < end ? from : t - duration
    if (mode === 'scale') return t <= from ? t : t >= end ? t + delta : from + ((t - from) * len) / duration
    if (!selected(t)) return t
    if (mode === 'reverse') return Math.max(from, from + end - 1 - t)
    return t + to - from
  }
  let moved = 0
  const recheckAppearance: string[] = []
  const boundTime = (
    a: { from: number; to?: number; fromWhen?: Cue; toWhen?: Cue },
    from: number,
    to?: number,
  ) => {
    if (a.fromWhen) a.fromWhen = relocated({ t: a.from, when: a.fromWhen }, from).when
    if (a.toWhen && a.to !== undefined && to !== undefined)
      a.toWhen = relocated({ t: a.to, when: a.toWhen }, to).when
    a.from = from
    a.to = to
  }
  function adjust<T extends Item>(items: T[], original?: Set<number>): T[] {
    const next: T[] = [],
      added: T[] = []
    for (const x of items) {
      if (mode === 'cut' && selected(x.t)) {
        if (!original || original.has(x.t)) moved++
        continue
      }
      if (mode === 'copy' || mode === 'move') {
        if (!selected(x.t) || mode === 'copy') next.push(x)
        if (!selected(x.t)) continue
        const y = relocated(x, shift(x.t))
        added.push(y)
        moved++
      } else {
        const t = shift(x.t)
        if (!near(t, x.t) && (!original || original.has(x.t))) moved++
        next.push(t === x.t ? x : relocated(x, t))
      }
    }
    for (const v of added) put(next, v, !!c.overwrite)
    return next.sort((a, b) => a.t - b.t)
  }
  // Reversing hold cels reflects exposure intervals, not just their start
  // keys. A cel held for five frames still lasts five frames after reversal.
  function reverseHolds<T extends Item>(items: T[]) {
    const out = items.filter((v) => !selected(v.t))
    const index = items.findLastIndex((v) => v.t <= end - 1 + EPS)
    put(out, relocated(items[Math.max(0, index)], from), true)
    for (let i = index; i > 0 && items[i].t > from + EPS; i--) {
      const t = from + end - items[i].t
      if (t < end - EPS) put(out, relocated(items[i - 1], t), true)
    }
    if (end < oldFrames && !out.some((v) => near(v.t, end)))
      put(out, relocated(items.findLast((v) => v.t <= end + EPS) ?? items[0], end), true)
    moved += items.filter((v) => selected(v.t)).length
    return out.sort((a, b) => a.t - b.t)
  }
  const adjustTrack = (tr: Track, clock: Pick<Project, 'frames' | 'loop'> = p) => {
    if (!tr.keys.length) return
    if (mode === 'reverse') {
      if (tr.keys.every((k) => k.ease === 'hold')) {
        tr.keys = reverseHolds(tr.keys)
        return
      }
      moved += tr.keys.filter((k) => selected(k.t)).length
      const points = cropTrack(tr, from, end, 1, true, clock).keys
      if (from >= 1) splitAt(tr, from - 1, clock)
      if (end < oldFrames) splitAt(tr, end, clock)
      const out = tr.keys.filter((k) => !selected(k.t))
      const prev = out.findLast((k) => k.t < from)
      if (prev) prev.ease = 'hold'
      for (const k of points) put(out, { ...k, t: k.t + from }, true)
      tr.keys = out.sort((a, b) => a.t - b.t)
      return
    }
    const point = mode === 'hold' ? from : Math.max(0, from - 1)
    const dynamic = tr.keys.length > 1 && tr.keys.some((k) => k.ease !== 'hold')
    const prior = dynamic ? new Set(tr.keys.map((k) => k.t)) : undefined
    if (dynamic) {
      if (adding) splitAt(tr, point, clock)
      if (mode === 'scale' || mode === 'cut') {
        splitAt(tr, mode === 'cut' ? point : from, clock)
        if (end < oldFrames) splitAt(tr, end, clock)
        else if (clock.loop && tr.keys.at(-1)!.t < oldFrames) splitAt(tr, 0, clock)
      }
    }
    const before = tr.keys
    const after = mode === 'cut' ? value(tr, end, clock) : undefined
    const pause = adding && dynamic ? before.find((k) => near(k.t, point)) : undefined
    const list = adjust(before, prior)
    if (pause) {
      put(list, { t: point, v: pause.v, ease: 'hold' }, true)
      if (!list.some((k) => near(k.t, point + len))) put(list, relocated(pause, point + len), false)
    }
    if (after !== undefined && from < newLength && !list.some((k) => near(k.t, from)))
      put(list, { t: from, v: after, ease: before.findLast((k) => k.t <= end)?.ease ?? 'hold' }, false)
    if (!list.length) tr.base = after ?? value(tr, 0, clock)
    tr.keys = list.sort((a, b) => a.t - b.t)
  }
  for (const l of layers) {
    const cells = l.cells
    const boundary = (t: number, at: number): Cel => ({
      ...relocated(activeCell(l, t), at),
      paths: localPaths(l, p, t).map((s) => ({ ...s })),
    })
    let group: Cel[]
    if (mode !== 'reverse') group = adjust(cells)
    else if (!l.morph || l.morph === 'hold' || l.image) group = reverseHolds(cells)
    else {
      moved += cells.filter((c) => selected(c.t)).length
      group = cells.filter((c) => !selected(c.t))
      for (const c of cells) if (c.t > from && c.t < end - 1) put(group, { ...c, t: shift(c.t) }, true)
      put(group, boundary(end - 1, from), true)
      put(group, boundary(from, end - 1), true)
      if (from >= 1) put(group, boundary(from - 1, from - 1), true)
      if (end < oldFrames) put(group, boundary(end, end), true)
    }
    if (mode === 'cut' && from < newLength && !group.some((v) => near(v.t, from)))
      put(group, boundary(end, from), false)
    if (adding && l.morph && l.morph !== 'hold' && cells.length > 1) {
      const t = mode === 'hold' ? from : Math.max(from - 1, 0)
      if (!group.some((v) => near(v.t, t))) put(group, boundary(t, t), false)
      if (!group.some((v) => near(v.t, t + len))) put(group, boundary(t, t + len), false)
    }
    if (!group.some((v) => near(v.t, 0))) group.push({ ...cells[0], t: 0, when: undefined })
    l.cells = group.sort((a, b) => a.t - b.t)
    allTracks(l).forEach((tr) => adjustTrack(tr))
    const live = l.live
    if (live?.program?.appearance?.skipOutside) {
      live.program.appearance.skipOutside = false
      recheckAppearance.push(l.id)
    }
    const panel = live?.panel
    if (live?.media) {
      const v = live.media
      if (v.timeKeys?.length)
        v.timeKeys = adjust(v.timeKeys.map((k) => ({ t: k.frame, v: k }))).map((a) => ({ ...a.v, frame: a.t }))
      if (delta) {
        if (
          mode === 'cut' &&
          v.start >= from &&
          v.start < end &&
          !v.timeKeys?.length &&
          v.freeze === undefined
        ) {
          const offset = v.offset + ((end - v.start) * v.speed * v.source.fps) / p.fps
          if (offset >= v.source.frames && !v.holdLast) l.visible = false
          v.offset = Math.min(v.source.frames - 1, offset)
        }
        v.start = shift(v.start)
        if (v.to !== undefined) v.to = shift(v.to)
        if (v.to !== undefined && v.start >= v.to) {
          l.visible = false
          v.start = 0
          delete v.to
        }
      }
    }
    if (panel?.clock === 'action') {
      const keys = <T extends { frame: number }>(rows: T[]) =>
        adjust(rows.map((k) => ({ t: k.frame, key: k }))).map((v) => ({ ...v.key, frame: v.t }))
      panel.timeKeys = keys(panel.timeKeys)
      panel.camera = keys(panel.camera)
      if (panel.quad) {
        panel.quad = keys(panel.quad)
        if (!panel.quad.length) delete panel.quad
      }
      if (panel.paper) {
        panel.paper.keys = keys(panel.paper.keys)
        if (!panel.paper.keys.length) delete panel.paper
      }
      if (delta) {
        if (panel.from) panel.from = shift(panel.from)
        if (panel.to !== undefined) panel.to = shift(panel.to)
        if (panel.from >= (panel.to ?? newLength)) {
          l.visible = false
          panel.from = 0
          delete panel.to
        }
      }
    }
    if (live?.clipKeys) live.clipKeys = adjust(live.clipKeys)
    if (live?.cards?.length) {
      const source = live.cards
      const list = mode === 'reverse' ? reverseHolds(source) : adjust(source)
      if (mode === 'cut' && !list.some((k) => near(k.t, from)) && from < newLength) {
        const held = source.findLast((k) => k.t <= end)
        if (held && held.t >= from) put(list, { ...held, t: from, when: undefined, lead: 0, settle: 0 }, true)
      }
      live.cards = list.sort((a, b) => a.t - b.t)
    }
    if (live?.cord) {
      const wire = live.cord
      if (wire.pulses) wire.pulses = adjust(wire.pulses)
      if (wire.break && mode !== 'copy') {
        if (mode === 'cut' && selected(wire.break.t)) delete wire.break
        else wire.break = relocated(wire.break, shift(wire.break.t))
      }
      if (delta) {
        boundTime(wire, wire.from ? shift(wire.from) : 0, wire.to ? shift(wire.to) : undefined)
        if (wire.from >= (wire.to ?? newLength)) {
          wire.enabled = false
          wire.from = 0
          wire.to = undefined
          delete wire.fromWhen
          delete wire.toWhen
          delete wire.break
        }
      }
    }
    if (live?.text && mode !== 'copy') {
      const text = live.text
      text.onsets = text.onsets.map((k) => {
        const t = shift(k.t)
        if (t === k.t) return k
        moved++
        return relocated(k, t)
      })
      if (delta && text.end) {
        const t = shift(text.end)
        if (t <= 0) {
          text.end = undefined
          l.visible = false
        } else text.end = t
      }
    }
  }
  const b = p.production
  if (all && b?.flat)
    for (const g of b.flat.grades) if (g.clip === clip && g.clipKeys && !g.shot) g.clipKeys = adjust(g.clipKeys)
  if (all)
    for (const e of b?.effects ?? [])
      if (e.clip === clip) {
        if (e.radius) adjustTrack(e.radius)
        for (const tr of Object.values(e.parameters ?? {})) adjustTrack(tr)
      }
  if (all && b?.cameras[clip] && c.withCamera !== false)
    cameraTracks(b.cameras[clip]).forEach((tr) => adjustTrack(tr, { frames: p.frames, loop: false }))
  const rig = rigOf(p)
  if (all && rig) {
    rigTracks(rig).forEach((tr) => adjustTrack(tr))
    if (delta)
      for (const bone of rig.bones)
        if (bone.follow) {
          const f = bone.follow
          if (f.from) f.from = shift(f.from)
          f.to = shift(f.to)
          if (f.to <= f.from) delete bone.follow
        }
  }
  if (mode !== 'copy')
    for (const n of p.notes ?? [])
      if (n.clip === clip && (all || chosen.has(n.layer)))
        retimeNote(
          n,
          newLength,
          shift,
          mode === 'reverse' || mode === 'move' ? [from - 1, from, end - 1, end] : [],
        )
  if (all && mode !== 'copy' && c.lockMusic === false) {
    if (b?.flat)
      for (const track of b.flat.subtitles)
        if (track.clip === clip) {
          track.items = track.items.flatMap((item) => {
            const start = shift(item.from * p.fps),
              end = shift(item.to * p.fps)
            return start === end
              ? []
              : [{ ...item, from: Math.min(start, end) / p.fps, to: Math.max(start, end) / p.fps }]
          })
        }
    shiftVoices(p, clip, shift)
    for (const sound of b?.audio ?? [])
      if (sound.clip === clip) {
        sound.start = shift(sound.start)
        if (sound.gainKeys?.length) {
          const tr = { base: sound.gain, keys: sound.gainKeys }
          adjustTrack(tr, { frames: p.frames, loop: false })
          sound.gain = tr.base
          sound.gainKeys = tr.keys
        }
      }
    p.markers = (p.markers ?? []).filter((m) => !(mode === 'cut' && selected(m.time)))
    for (const m of p.markers) m.time = shift(m.time)
    p.markers.sort((a, b) => a.time - b.time)
  }
  if (all && delta !== 0) {
    const bounds = (a: number, b: number): [number, number] => [a === 0 ? 0 : shift(a), shift(b)]
    if (p.range) {
      const r = bounds(...p.range)
      p.range = r[1] > r[0] ? r : undefined
    }
    if (b) {
      if (b.strips)
        b.strips = b.strips.filter((strip) => {
          if (strip.clip === clip) {
            if (strip.source === clip) strip.at = shift(strip.at)
            else return retimeStrip(p, strip, mode, from, end, len, shift)
          }
          if (strip.source === clip) [strip.from, strip.to] = bounds(strip.from, strip.to)
          return true
        })
      if (b.flat) {
        if (b.flat.ignores)
          b.flat.ignores = b.flat.ignores.filter((r) => {
            if (r.clip === clip) boundTime(r, ...bounds(r.from, r.to))
            return r.from < r.to
          })
        for (const g of b.flat.grades)
          if (g.clip === clip && !b.shots.find((s) => s.id === g.shot)?.external)
            boundTime(g, ...bounds(g.from, g.to))
        b.flat.grades = b.flat.grades.filter((g) => g.from < g.to)
      }
      for (const e of b.effects ?? []) if (e.clip === clip) boundTime(e, ...bounds(e.from, e.to))
      if (b.effects) b.effects = b.effects.filter((e) => e.to > e.from)
      for (const key of b.turns ?? []) if (key.clip === clip) key.at = shift(key.at)
      for (const e of b.exposures) if (e.clip === clip) [e.from, e.to] = bounds(e.from, e.to)
      b.exposures = b.exposures.filter((e) => e.to > e.from)
      for (const shot of b.shots)
        if (!shot.external && shot.clip === clip) {
          ;[shot.from, shot.to] = bounds(shot.from, shot.to)
          if (shot.to <= shot.from) throw Error('这次删除会清空镜头「' + shot.name + '」，请先调整镜头')
        }
    }
  }
  p.frames = newLength
  if (!moved && !adding && mode !== 'scale' && mode !== 'cut') throw Error('选区里没有可调整的画格或关键帧')
  return {
    moved,
    layers: layers.length,
    frames: newLength,
    ...(recheckAppearance.length
      ? { recheckAppearance, warning: '已暂停窗外跳算，请核对调时后的出场窗：' + recheckAppearance.join('、') }
      : {}),
  }
}
