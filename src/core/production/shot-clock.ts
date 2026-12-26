import { type Project, type Cue, near } from '../model'
import { filmClock, timeOf } from '../ink/score'
import { sourceClock, prepareEditing } from './external'
import type { Segment } from './cuts'
import { cameraTracks } from './relations'
import { must } from './data'

export async function prepareClocks(p: Project) {
  for (const s of p.production?.shots ?? []) if (s.external) await prepareEditing(s.external, p)
}

export function usesFilmClock(p: Project, row: Segment) {
  return (
    !!p.production?.flat?.film &&
    row.shot.inheritBeat !== false &&
    sourceClock(p, row.shot)?.grid?.base !== 'local'
  )
}

/** A shot camera runs in output frames. A grade applied to its source runs in source frames. */
export function shotMoment(p: Project, row: Segment, when: Cue, output: boolean) {
  const { shot, sourceFps, fps, start } = row
  const map = usesFilmClock(p, row)
    ? filmClock(p, sourceFps, shot, start / fps)
    : must(sourceClock(p, shot)?.grid, '请先设置镜头逐拍表：' + shot.name)
  const raw = timeOf(map, output ? { ...when, offset: 0 } : when, sourceFps)
  const t = output
    ? ((shot.reverse ? shot.to - 1 - raw : raw - shot.from) * fps) / sourceFps / shot.speed + (when.offset ?? 0)
    : raw
  return near(t, Math.round(t)) ? Math.round(t) : t
}
export function retimeShotCues(p: Project, rows: Segment[]) {
  for (const row of rows) {
    const s = row.shot
    if (s.camera)
      for (const tr of cameraTracks(s.camera)) {
        if (!tr.keys.some((k) => k.when)) continue
        for (const k of tr.keys)
          if (k.when) {
            k.t = shotMoment(p, row, k.when, true)
            if (k.t < 0 || k.t > row.frames) throw Error(s.name + ' 的摄影机落点移出了镜头，请调整拍号或偏移')
          }
        tr.keys.sort((a, b) => a.t - b.t)
        if (tr.keys.some((k, i) => i && near(k.t, tr.keys[i - 1].t)))
          throw Error(s.name + ' 机位键重叠，请调整偏移')
      }
    for (const g of p.production?.flat?.grades ?? [])
      if (g.shot === s.id && (g.fromWhen || g.toWhen || g.clipKeys?.length)) {
        if (g.clipKeys) {
          for (const k of g.clipKeys)
            if (k.when) {
              k.t = shotMoment(p, row, k.when, false)
              if (k.t < 0 || k.t >= s.to) throw Error(s.name + ' 裁切移出了镜头')
            }
          g.clipKeys.sort((a, b) => a.t - b.t)
          if (g.clipKeys.some((k, i) => i && near(k.t, g.clipKeys![i - 1].t)))
            throw Error(s.name + ' 裁切键重叠')
        }
        if (g.fromWhen) g.from = shotMoment(p, row, g.fromWhen, false)
        if (g.toWhen) g.to = shotMoment(p, row, g.toWhen, false)
        if (g.from < 0 || g.to > s.to || g.from >= g.to) throw Error(s.name + ' 外观区间已超出镜头')
      }
  }
}

export function beatWarnings(p: Project, rows: Segment[]) {
  if (!p.production?.flat?.film) return []
  return rows.flatMap((row, index) => {
    const { shot } = row
    if (!usesFilmClock(p, row)) return []
    const clock = sourceClock(p, shot)
    if (!clock) return []
    const grid = filmClock(p, row.sourceFps, shot, row.start / row.fps)
    const bad = clock.refs.filter((k) => {
      const n = timeOf(grid, k.when, row.sourceFps)
      return n < shot.from - 1e-7 || (k.end ? n > shot.to + 1e-7 : n >= shot.to - 1e-7)
    })
    return bad.length
      ? [{ shot: shot.id, name: shot.name, index: index + 1, outside: bad.length, example: bad[0] }]
      : []
  })
}
export type BeatWarning = ReturnType<typeof beatWarnings>[number]
export function warningText(w: BeatWarning) {
  return (
    '第 ' +
    w.index +
    ' 镜「' +
    w.name +
    '」有 ' +
    w.outside +
    ' 个绑拍落点在镜头外，例：' +
    w.example.layer +
    ' · ' +
    w.example.channel +
    '。从零计拍请在源动作选本地拍号。'
  )
}

/** Include interpolation neighbours, pre-roll/sequence history and every
 * bound cue (including a key outside the cut that controls interpolation). */
export function filmCacheKey(p: Project, row: Segment, start: number) {
  const sheet = p.production?.flat?.film
  if (!sheet || !usesFilmClock(p, row)) return
  const sheetUse = sourceClock(p, row.shot)
  const origin = row.shot.songStart ?? start
  if (!sheetUse || sheetUse.broad) return { origin, sheet }
  const { beats, s0, division, offset } = sheet
  const lo = origin - offset / row.fps - (row.shot.reverse ? 0 : row.shot.from / row.sourceFps / row.shot.speed)
  const hi =
    origin -
    offset / row.fps +
    row.frames / row.fps +
    (row.shot.reverse ? row.shot.from / row.sourceFps / row.shot.speed : 0)
  const before = (at: number) =>
    Math.max(
      0,
      Math.min(
        beats.length - 2,
        beats.findLastIndex((b) => b <= at),
      ),
    )
  const first = before(lo)
  const last = before(hi - 1e-9) + 1
  const refs = sheetUse.refs.map((k) => timeOf(sheet, k.when, row.fps))
  for (const beat of sheetUse.since) refs.push(timeOf(sheet, { beat }, row.fps))
  return { origin, offset, s0, division, first, beats: beats.slice(first, last + 1), refs }
}
