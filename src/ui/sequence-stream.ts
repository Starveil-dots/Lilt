import type { Project } from '../core/model'
import { needsLookahead, sequenceFeed } from '../core/ink/program'
import { shotFrame, viewOf } from '../core/production/cuts'
import { clipID } from '../core/production/data'
import type { Program } from '../core/ink/schema'
import type { VectorPacket } from '../core/ink/machine'
import type { Matrix } from '../core/motion'
import { openingCanvas } from '../core/ink/live-art'
import { render } from '../core/render'

type Feed = NonNullable<ReturnType<typeof sequenceFeed>>
type Step = { feeds: Feed[]; first: number; end: number; offset: number }

// The VM may be prefetched independently only if its inputs are completely
// determined by the immutable project snapshot, not a live anchor graph.
function plan(scene: Project) {
  const [from, to] = scene.range ?? [0, scene.frames]
  if (!Number.isInteger(from) || !Number.isInteger(to)) return
  const spans = viewOf(scene)?.segments ?? [{ start: 0, end: scene.frames, shot: undefined }]
  const steps: Step[] = []
  const used = new Set<Program>()
  for (const { start, end, shot } of spans) {
    if (start >= to || end <= from) continue
    if (shot?.external || shot?.reverse || (shot && shot.speed !== 1)) return
    const first = Math.max(start, Math.floor(from))
    const { p, t } = shotFrame(scene, first)
    if (p.layers.some((l) => l.live?.media)) return
    if (!needsLookahead(p)) continue
    const layers = p.layers.filter((l) => {
      const pr = l.live?.program
      return pr?.enabled && !pr.static && (pr.sequence || !Object.keys(pr.inputs ?? {}).length)
    })
    if (!layers.length) continue
    // Interpreters are released at the end of each worker step. Counting
    // layers across unrelated clips would disable the whole preview.
    if (p.fps !== scene.fps || !Number.isInteger(t)) return
    const offset = first - t
    const last = Math.ceil(Math.min(end, to))
    const feeds: Feed[] = []
    for (const l of layers) {
      const program = l.live!.program!
      if (p.production?.exposures.some((a) => a.clip === clipID(p) && a.layers.includes(l.id))) return
      if (used.has(program)) return
      used.add(program)
      const feed = sequenceFeed(p, l, last - offset, t)
      if (!feed) return
      if (feed.available() + offset < last) feeds.push(feed)
    }
    if (feeds.length) steps.push({ feeds, first, end: last, offset })
  }
  return used.size ? steps : undefined
}

type Packet =
  | { job: number; at: number; packets: (VectorPacket | null)[]; cost: number }
  | { job: number; at: number; slot: number; error: string }
  | { done: true }
  | { unavailable: string }
const streams = new WeakMap<Project, Stream[]>()
class Stream {
  worker?: Worker
  fault?: Error
  cost = 0
  count = 0
  private recent = 0
  stopped = false
  private paused = false
  private pending = 0
  private readonly disconnect: (() => void)[] = []
  private readonly waiting = new Set<() => void>()
  readonly steps: Step[]
  constructor(steps: Step[]) {
    this.steps = steps
    const worker = (this.worker = new Worker(new URL('./sequence-worker.ts', import.meta.url), {
      type: 'module',
    }))
    for (const feed of this.steps.flatMap((s) => s.feeds)) {
      this.disconnect.push(
        feed.connect((at) => {
          if (!this.worker || !feed.valid() || at < feed.available() || at >= feed.script.inputs.length) return
          this.resume()
          return new Promise<void>((resolve) => this.waiting.add(resolve))
        }),
      )
    }
    worker.onmessage = ({ data }: MessageEvent<Packet>) => {
      if (this.stopped) return
      if ('unavailable' in data) {
        console.warn('绘动：后台预计算不可用，改用本地画笔。', data.unavailable)
        this.close()
        return
      }
      if ('done' in data) {
        this.finish()
        return
      }
      const { feeds } = this.steps[data.job]
      let slot = 'slot' in data ? data.slot : 0
      try {
        if ('error' in data) throw Error(data.error)
        for (slot = 0; slot < feeds.length; slot++)
          if (!feeds[slot].accept(data.at, data.packets[slot])) return this.close()
        this.pending--
        if (data.at > 0 && data.packets.some(Boolean)) {
          this.count++
          this.cost += data.cost
          this.recent += (data.cost - this.recent) / Math.min(32, this.count)
        }
        this.wake()
        this.pull()
      } catch (e) {
        this.fault = new Error(
          '程序层「' + feeds[slot].layer + '」第 ' + data.at + ' 帧：' + (e as Error).message,
          {
            cause: e,
          },
        )
        this.finish()
      }
    }
    worker.onerror = (e) => {
      e.preventDefault()
      console.warn('绘动：后台预计算中断，改用本地画笔。', e.message)
      this.close()
    }
    this.pull(true)
  }
  private wake() {
    for (const resolve of this.waiting) resolve()
    this.waiting.clear()
  }
  // Backpressure bounds in-flight packets, and stops the interpreter on
  // pause without losing its state. Resume never has to replay frame zero.
  private pull(start = false) {
    if (!this.worker || this.paused || this.pending > 2) return
    const count = 5 - this.pending
    this.pending += count
    this.worker.postMessage({
      count,
      scripts: start ? this.steps.map((s) => s.feeds.map((f) => f.script)) : undefined,
    })
  }
  pause() {
    this.paused = true
  }
  resume() {
    this.paused = false
    this.pull()
  }
  valid() {
    return !this.stopped && this.steps.every(({ feeds }) => feeds.every((f) => f.valid()))
  }
  finish() {
    this.worker?.terminate()
    this.worker = undefined
    this.disconnect.forEach((fn) => fn())
    this.disconnect.length = 0
    this.wake()
  }
  close() {
    this.stopped = true
    this.finish()
  }
  through() {
    if (this.fault) throw this.fault
    for (const { feeds, offset, first, end } of this.steps) {
      if (!feeds.every((f) => f.valid())) {
        this.close()
        break
      }
      const next = Math.min(...feeds.map((f) => f.available())) + offset
      if (next < end) return Math.max(first, next)
    }
    return Infinity
  }
  buffer(from: number, fps: number) {
    if (this.through() === Infinity) return 1
    if (this.count < 6) return 0
    // Compare predicted time remaining in this worker to each cut's
    // playback deadline. An expensive later shot can already run while an
    // earlier one is on screen. Include history a restarted VM must replay.
    // A sequence can grow more expensive as characters and effects enter.
    // When the producer is already near one frame interval, don't assume
    // it can sustain the rate of an empty set while the GPU is also busy.
    const average = this.cost / this.count
    const interval = 1000 / fps
    const pressure = Math.max(0, Math.min(interval / 3, average - (2 * interval) / 3))
    // Don't apply that growth twice if the recent samples already include it.
    const cost = Math.max(average * 1.38 + pressure, this.recent * 1.15)
    const rate = cost ? Math.min(1, interval / cost) : 1
    let fraction = 1,
      backlog = 0
    for (const { feeds, first, end, offset } of this.steps) {
      const available = Math.min(...feeds.map((f) => f.available()))
      if (available + offset >= end) continue
      const received = feeds[0].received()
      const start = Math.max(first, from)
      const remaining = end - start
      const lead = Math.ceil(remaining - Math.max(0, remaining - fps * 0.25) * rate)
      const prepared = Math.min(received, available) + offset - start
      const before = Math.max(0, start - from) * rate
      if (remaining > 0) fraction = Math.min(fraction, (prepared + before - backlog) / lead)
      backlog += end - offset - received
    }
    return Math.max(0, fraction)
  }
}

type Opening = {
  target: HTMLCanvasElement
  view: Matrix
  at: number
  next?: HTMLCanvasElement
  bitmap?: ImageBitmap
}
const openings = new WeakMap<Project, Opening>()
function discardOpening(scene: Project) {
  openings.get(scene)?.bitmap?.close()
  openings.delete(scene)
}
// The first moving frame may upload dozens of large paths at once.
// Prepare that actual frame during buffering, not on the display clock.
function primeOpening(scene: Project, from: number) {
  const first = openings.get(scene)
  if (
    !first ||
    first.at !== from ||
    first.next ||
    first.bitmap ||
    from + 1 >= (scene.range?.[1] ?? scene.frames)
  )
    return
  const board = openingCanvas(first.target)
  if (!board) return
  render(board.getContext('2d')!, scene, from + 1, { playback: true, view: first.view })
  first.next = board
  if (typeof createImageBitmap === 'function') {
    void createImageBitmap(board).then(
      (bitmap) => {
        if (openings.get(scene) !== first) return bitmap.close()
        first.bitmap = bitmap
        first.next = undefined
      },
      () => {
        /* The original canvas remains usable. */
      },
    )
  }
}
export function presentOpening(c: CanvasRenderingContext2D, scene: Project, at: number, view: Matrix) {
  const first = openings.get(scene)
  if (!first) {
    openings.set(scene, { target: c.canvas, view, at })
    return false
  }
  if (!first.next && !first.bitmap) return false
  const image = (first.bitmap ?? first.next)!
  const match =
    first.target === c.canvas &&
    at === first.at + 1 &&
    image.width === c.canvas.width &&
    image.height === c.canvas.height &&
    first.view.every((x, i) => x === view[i])
  if (match) {
    c.save()
    c.resetTransform()
    c.globalCompositeOperation = 'copy'
    c.drawImage(image, 0, 0)
    c.restore()
  }
  discardOpening(scene)
  return match
}

export function pauseStream(scene: Project) {
  discardOpening(scene)
  streams.get(scene)?.forEach((w) => w.pause())
}
export function stopStream(scene: Project) {
  discardOpening(scene)
  streams.get(scene)?.forEach((w) => w.close())
  streams.delete(scene)
}
export function startStream(scene: Project) {
  if (typeof Worker === 'undefined') return
  const prev = streams.get(scene)
  if (prev && prev.every((w) => w.valid())) return prev
  if (prev) stopStream(scene)
  const steps = plan(scene)
  if (!steps) return
  if (!steps.length) return []
  // Parallelize independent CPU scripts only, never the frames of one
  // stateful brush or the GPU output pipeline.
  const lanes: Stream[] = []
  const size = Math.min(
    steps.reduce((n, s) => n + s.feeds.length, 0),
    4,
  )
  const slots = Array.from({ length: size }, () => ({ steps: [] as Step[], load: 0 }))
  for (const step of steps) {
    // Greedy by observed first-frame cost. Interleave simultaneous
    // brushes by frame, not by shot, so every lane can present early.
    const buckets = slots.map(() => [] as Feed[])
    for (const feed of step.feeds.slice().sort((a, b) => b.cost - a.cost)) {
      const at = slots.reduce((j, s, i) => (s.load < slots[j].load ? i : j), 0)
      slots[at].load += feed.cost * (step.end - step.first)
      buckets[at].push(feed)
    }
    buckets.forEach((feeds, i) => {
      if (feeds.length) slots[i].steps.push({ ...step, feeds })
    })
  }
  try {
    for (const slot of slots) lanes.push(new Stream(slot.steps))
  } catch (e) {
    for (const w of lanes) w.close()
    console.warn('绘动：无法创建后台画笔，改用本地画笔。', e)
    return
  }
  streams.set(scene, lanes)
  return lanes
}

export function canPresent(scene: Project, t: number) {
  return streams.get(scene)?.every((s) => s.stopped || t < s.through()) ?? true
}

export async function startBuffer(
  scene: Project,
  from: number,
  stopped: () => boolean,
  report: (part: number) => void,
) {
  const lanes = startStream(scene)
  if (!lanes) return false
  let shown = 0,
    primed = false
  for (const w of lanes) w.resume()
  while (!stopped() && !lanes.some((w) => w.stopped)) {
    const part = Math.min(1, ...lanes.map((w) => w.buffer(Math.floor(from), scene.fps)))
    if (part >= 1) return true
    if (!primed && Number.isInteger(from) && canPresent(scene, from + 1)) {
      primed = true
      primeOpening(scene, from)
    }
    shown = Math.max(shown, part)
    report(shown)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  if (!stopped()) stopStream(scene)
  return false
}
