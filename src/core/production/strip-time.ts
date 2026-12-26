import { type Key, type Track, type Project, clamp, near, track } from '../model'
import { clipProject } from '../clips'
import { value } from '../motion'
import { type Strip } from './data'

// A clip can straddle an inserted hold or a partial retime. Normalize both
// axes by its unwarped duration, so changing its speed later still works.
const stationary = { frames: 1, loop: false }
const rate = (p: Project, s: Strip) => p.fps / clipProject(p, s.source).fps / s.speed
export const nominal = (p: Project, s: Strip) => (s.to - s.from) * s.repeat * rate(p, s)
export const stripLength = (p: Project, s: Strip) => nominal(p, s) * (s.clock?.keys.at(-1)?.t ?? 1)
const clockOf = (s: Strip) =>
  s.clock ??
  track(0, [
    [0, 0, 'linear'],
    [1, 1, 'linear'],
  ])
export function phase(s: Strip, elapsed: number, duration: number) {
  return s.clock ? value(s.clock, elapsed / duration, stationary) * duration : elapsed
}
const key = (t: number, v: number): Key => ({ t: Math.max(0, t), v: clamp(v, 0, 1), ease: 'linear' })
function make(keys: Key[]): Track | undefined {
  const a: Key[] = []
  for (const k of keys.slice().sort((a, b) => a.t - b.t)) {
    if (a.length && near(a.at(-1)!.t, k.t)) a.pop()
    a.push(k)
  }
  if (a.length < 2 || a.at(-1)!.t <= 1e-8) throw Error('重排后片段时长过短，请调整播放速度')
  if (a.every((k) => near(k.t, k.v)) && near(a.at(-1)!.t, 1)) return
  return { base: 0, keys: a }
}
export function retimeStrip(
  p: Project,
  s: Strip,
  mode: string,
  first: number,
  last: number,
  len: number,
  shift: (t: number) => number,
) {
  const start = s.at,
    span = nominal(p, s),
    end = start + stripLength(p, s)
  const old = clockOf(s)
  const at = (t: number) => value(old, (t - start) / span, stationary)
  const points = old.keys.map((k) => ({ t: k.t * span + start, v: k.v }))
  if (mode === 'hold' || mode === 'insert') {
    const pivot = mode === 'hold' ? first : Math.max(0, first - 1)
    if (start > pivot || (mode === 'insert' && start >= first)) {
      s.at = shift(start)
      return true
    }
    if (end <= pivot) return true
    const keys = points.map((k) => key((k.t - start + (k.t > pivot ? len : 0)) / span, k.v))
    const here = at(pivot)
    s.clock = make([...keys, key((pivot - start) / span, here), key((pivot + len - start) / span, here)])
    return true
  }
  if (first >= end) return true
  s.at = shift(start)
  if (last <= start) return true
  if (mode === 'scale') {
    for (const t of [first, last]) if (t > start && t < end) points.push({ t, v: at(t) })
    s.clock = make(points.map((k) => key((shift(k.t) - s.at) / span, k.v)))
  } else if (mode === 'cut') {
    if (start >= first && end <= last) return false
    const keys = points
      .filter((k) => k.t < first || k.t >= last)
      .map((k) => key((shift(k.t) - s.at) / span, k.v))
    const t = (first - s.at) / span
    if (start < first) keys.push(key(end > last ? t - 4e-8 : t, at(first)))
    if (end > last) keys.push(key(t, at(last)))
    s.clock = make(keys)
  }
  return true
}
export function loopSection(p: Project, s: Strip, i: number) {
  const raw = nominal(p, s),
    a = i / s.repeat,
    b = Math.min(1, (i + 1) / s.repeat)
  if (!s.clock) return { at: s.at + a * raw, clock: undefined }
  const keys = s.clock.keys
  const when = (v: number) => {
    if (v <= keys[0].v) return 0
    const j = keys.findIndex((k) => k.v >= v)
    if (j < 0) return keys.at(-1)!.t
    const l = keys[j - 1],
      r = keys[j]
    return l.t + ((v - l.v) / (r.v - l.v)) * (r.t - l.t)
  }
  const start = when(a),
    finish = when(b)
  if (finish - start <= 1e-8) return
  const local = (k: Key) => key((k.t - start) / (b - a), (k.v - a) / (b - a))
  const clock = make([
    local(key(start, value(s.clock, start, stationary))),
    ...keys.filter((k) => k.t > start && k.t < finish).map(local),
    local(key(finish, value(s.clock, finish, stationary))),
  ])
  return { at: s.at + start * raw, clock }
}
