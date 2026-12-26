import type { Project } from '../core/model'
import { waitFrame } from '../core/png'
import { needsLookahead, sequenceCursor } from '../core/ink/program'
import { shotFrame, viewOf } from '../core/production/cuts'
import { requireFrame } from '../core/production/evaluate'
import { get, update } from '../studio'
import { startBuffer, startStream } from './sequence-stream'

function canPrepare(scene: Project) {
  if (!scene.production) return false
  const [from, to] = scene.range ?? [0, scene.frames]
  if (to - from > 720) return false
  const view = viewOf(scene)
  const actions = view ? [view.root, ...(view.root.clips ?? [])] : [scene]
  return actions.some(needsLookahead)
}

// Use the existing vector cache, not a movie or a second copy of an
// animation. Restrict lookahead to short, forward, local sequences.
function* prepare(scene: Project) {
  const [from, to] = scene.range ?? [0, scene.frames]
  const view = viewOf(scene)
  const spans = view?.segments ?? [{ start: 0, end: scene.frames, shot: undefined }]
  for (const { start, end, shot } of spans) {
    if (end <= from || start >= to || shot?.external || shot?.reverse || (shot && shot.speed !== 1)) continue
    const at = Math.max(Math.floor(from), start)
    const { p, t } = shotFrame(scene, at)
    if (p.fps !== scene.fps || !Number.isInteger(t) || t + Math.min(end, to) - at > 720) continue
    const cursor = sequenceCursor(p)
    if (cursor === undefined) continue
    let spent = 0,
      samples = 0
    for (let i = at + Math.max(0, cursor - t); i < Math.min(end, to); i++) {
      const before = performance.now()
      requireFrame(scene, i)
      spent += performance.now() - before
      // Cheap programs can keep up without delaying playback.
      if (++samples === 3 && spent < 1000 / scene.fps) break
      if (sequenceCursor(p) === undefined) break
      yield (i + 1 - from) / (to - from)
    }
  }
}

export function idleSequence(scene: Project) {
  if (!canPrepare(scene) || !window.requestIdleCallback) return
  if ((viewOf(scene)?.root ?? scene) !== get().p) return
  const steps = prepare(scene)
  let job = 0,
    busyFrames = 0
  const idle = (deadline: IdleDeadline) => {
    const s = get()
    if (s.background || s.busy || s.watching || s.modal || document.hidden) return
    try {
      if (deadline.timeRemaining() > 6) {
        busyFrames = 0
        if (steps.next().done) return
      } else if (++busyFrames > 8) return
    } catch {
      // Playback reports the exact brush and frame; don't disrupt an edit.
      return
    }
    job = window.requestIdleCallback(idle)
  }
  const timer = window.setTimeout(() => {
    const s = get()
    if (s.background || s.busy || s.watching || s.modal || document.hidden) return
    try {
      if (startStream(scene)) return
    } catch {
      // Leave diagnostics to the foreground request, which knows the frame.
      return
    }
    job = window.requestIdleCallback(idle)
  }, 750)
  return () => {
    clearTimeout(timer)
    window.cancelIdleCallback(job)
  }
}

export async function primeSequence(scene: Project, from: number, stopped: () => boolean) {
  if (!canPrepare(scene)) return false
  let shown = performance.now()
  try {
    const live = await startBuffer(scene, from, stopped, (part) => {
      if (performance.now() - shown < 80) return
      update({ warming: { scene, percent: Math.floor(100 * part) } })
      shown = performance.now()
    })
    if (live || stopped()) return live
  } finally {
    if (get().warming?.scene === scene) update({ warming: undefined })
  }
  // yield() inherits the task priority. At the default boosted priority a
  // long brush could starve normal UI messages (including the stop click).
  if (globalThis.scheduler?.postTask)
    return globalThis.scheduler.postTask(() => consume(scene, stopped), { priority: 'background' })
  return consume(scene, stopped)
}
async function consume(scene: Project, stopped: () => boolean) {
  if (stopped()) return false
  const begin = performance.now()
  let yielded = begin,
    shown = begin,
    warmed = false
  try {
    for (const part of prepare(scene)) {
      const now = performance.now()
      if (now - shown >= 80) {
        update({ warming: { scene, percent: Math.floor(100 * part) } })
        shown = now
      }
      if (now - yielded >= 14) {
        await waitFrame()
        if (stopped()) return false
        warmed = true
        yielded = performance.now()
      }
    }
  } finally {
    if (get().warming?.scene === scene) update({ warming: undefined })
  }
  return warmed
}
