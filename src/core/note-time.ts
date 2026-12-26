import type { Note } from './base'
import { EPS, fmt, near } from './primitives'

type Timing = Pick<Note, 'time' | 'from' | 'to'>

export function noteTiming(time: number, frames: number, from = time, to = time): Timing {
  if (
    ![time, from, to].every(Number.isFinite) ||
    Math.min(time, from, to) < 0 ||
    Math.max(time, from, to) >= frames
  )
    throw Error('批注帧号须在 0 到 ' + (frames - 1) + ' 之间')
  if (to < from) throw Error('结束帧不能早于起始帧')
  if (time < from || time > to) throw Error('截图帧必须在批注的起止帧之间')
  return from === to ? { time } : { time, from, to }
}
export function noteLabel(n: Timing) {
  return n.from === undefined ? fmt(n.time) : fmt(n.from) + '–' + fmt(n.to!)
}
export function covers(n: Timing, t: number) {
  return n.from === undefined ? near(n.time, t) : t >= n.from - EPS && t <= n.to! + EPS
}

// Timing edits can reverse the two endpoints, or move just part of a
// note. Keep one inclusive span covering the affected frames and keep
// the original capture attached to its own frame.
export function retimeNote(n: Timing, frames: number, shift: (t: number) => number, breaks: number[] = []) {
  const move = (t: number) => {
    const x = shift(t)
    return x >= frames ? frames - 1 : Math.max(0, x)
  }
  const { from, to } = n
  n.time = move(n.time)
  if (from === undefined || to === undefined) return
  const points = [n.time, move(from), move(to), ...breaks.filter((t) => t > from && t < to).map(move)]
  n.from = Math.min(...points)
  n.to = Math.max(...points)
  if (n.from === n.to) {
    delete n.from
    delete n.to
  }
}
export function trimNoteTimes(p: { action?: { id: string }; notes?: Note[] }, frames: number) {
  for (const n of p.notes ?? []) if (n.clip === (p.action?.id ?? 'main')) retimeNote(n, frames, (t) => t)
}
