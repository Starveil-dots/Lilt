import { type Project } from '../model'
import { samplingTime } from '../production/timing'
import { shotFrame } from '../production/cuts'
import { paintResults, partFrames } from './stage'
import { paintAhead } from './paint-ahead'
import { waitFrame } from '../png'
import {
  availableAt,
  programEpoch,
  countDraws,
  vectorSlot,
  standalone,
  evictions,
  seekSequence,
  skipProgram,
  onStage,
} from './program'

const capacity = 8 * 1024 * 1024
export type LayerReuse = {
  layer: string
  reused: number
  calculated: number
  calls: number
  declared: boolean
  skipped: number
  expected: number
  missing: number
  firstMissing?: number
  disk: number
  samples: number
  avgMs: number
  maxMs: number
  maxBytes: number
  heaviest: number
  slowest: number
  headroom: number
  maxSteps: number
  warning?: string
}
export type Workload = {
  workers?: number
  rows: LayerReuse[]
  dropped: { frames: number; boxes: number }
  cacheError?: string
  compute: number
}
type Directory = { key: string; names: Set<string>; writable?: boolean }
type Seen = { data: Promise<Directory | null>; heavy?: boolean }
const frames = new DataView(new ArrayBuffer(8))
function locator(frame: number) {
  frames.setFloat64(0, frame)
  return frames.getBigUint64(0).toString(16).padStart(16, '0') + '.vec'
}
export function combineRow(a: LayerReuse, b: LayerReuse) {
  a.avgMs = (a.avgMs * a.samples + b.avgMs * b.samples) / (a.samples + b.samples || 1)
  a.samples += b.samples
  a.calls += b.calls
  a.declared ||= b.declared
  a.skipped += b.skipped
  a.expected += b.expected
  a.missing += b.missing
  if (b.firstMissing !== undefined) a.firstMissing = Math.min(a.firstMissing ?? Infinity, b.firstMissing)
  a.calculated += b.calculated
  a.reused += b.reused
  a.disk += b.disk
  if (b.maxMs > a.maxMs) {
    a.maxMs = b.maxMs
    a.slowest = b.slowest
  }
  if (b.maxBytes > a.maxBytes) {
    a.maxBytes = b.maxBytes
    a.heaviest = b.heaviest
    a.headroom = b.headroom
  }
  a.maxSteps = Math.max(a.maxSteps, b.maxSteps)
  a.warning ??= b.warning
}
// One accounting window per segment or audit. Only deterministic in-project
// data reaches the cache. Do not wait for a second evaluation to paint it.
type Queue = { frames: number; at: (i: number) => number; jobs: number }
export function workload(usage?: 'transient', queue?: Queue) {
  let lanes: ReturnType<typeof paintAhead>
  let pending: Promise<unknown> | undefined
  async function drain() {
    if (!pending) return
    const t = performance.now()
    await pending
    pending = undefined
    compute += (performance.now() - t) / 1000
  }
  let sampleIndex = 0,
    first = 0
  const cache = typeof window === 'undefined' ? undefined : (window.lilt?.movie ?? window.renderHelper?.cache)
  const directories = new WeakMap<object, Seen>()
  const rows = new Map<string, LayerReuse>()
  const drops = evictions()
  const epoch = programEpoch()
  let cacheError: string | undefined,
    stored = false,
    compute = 0
  const fail = (e: unknown) => {
    cacheError = '矢量缓存不可用：' + String((e as Error).message ?? e).slice(0, 220)
  }
  async function sample<T extends { p: Project }>(
    root: Project,
    frame: number,
    read: () => T,
    displayFrame = frame,
    onWarm?: (n: number) => void,
  ) {
    if (pending) await drain()
    const start = performance.now()
    const { p, t, shot } = shotFrame(root, frame)
    const slots = new Map<
      string,
      { at: number; seen: Seen; name?: string; directory?: Directory; disk?: boolean }
    >()
    if (cache && !cacheError) {
      const reads: Promise<void>[] = []
      for (const l of p.layers) {
        if (l.live?.program?.appearance && skipProgram(p, l, samplingTime(p, l, t))) continue
        const slot = vectorSlot(p, l, shot)
        if (!slot) continue
        let found = directories.get(slot.token)
        if (!found) {
          const data = cache('vector-key', usage, slot.identity())
            .then((value) => {
              const d = value as { key: string; names: string[]; writable?: boolean } | null
              return d ? { key: d.key, names: new Set(d.names), writable: d.writable } : null
            })
            .catch((e) => {
              fail(e)
              return null
            })
          found = { data }
          directories.set(slot.token, found)
        }
        const at = slot.fixed ? 0 : samplingTime(p, l, t)
        const mark = { at, seen: found } as NonNullable<ReturnType<typeof slots.get>>
        slots.set(l.id, mark)
        reads.push(
          found.data
            .then(async (d) => {
              if (!d) return
              mark.directory = d
              mark.name = d.key + locator(at)
              if (!d.names.has(mark.name) || slot.hot(at)) return
              const raw = await cache('vector-read', mark.name)
              if (typeof raw === 'string') {
                slot.read(at, raw)
                mark.disk = true
              } else d.names.delete(mark.name)
            })
            .catch(fail),
        )
      }
      if (reads.length) await Promise.all(reads)
    }
    const calls = new Map<string, number>()
    const index = sampleIndex++
    if (lanes) await lanes.accept(index - first, calls)
    let last = performance.now()
    if (p.layers.some((l) => l.live?.program?.sequence)) {
      for (const step of seekSequence(p, t, shot)) {
        calls.set(step.layer, 1 + (calls.get(step.layer) ?? 0))
        if (performance.now() - last >= 45) {
          await waitFrame()
          onWarm?.(step.frame)
          last = performance.now()
        }
      }
    }
    const out = countDraws((id) => calls.set(id, 1 + (calls.get(id) ?? 0)), read)
    const cost = out.p.layers.reduce((n, l) => n + (paintResults.get(l)?.metrics?.ms ?? 0), 0)
    // A real sample tells us which brushes are costly. Pass only the
    // remaining source-clock inputs to independent workers, never an
    // export surface, a project, source pixels or a host file handle.
    if (
      queue &&
      !lanes &&
      index < 8 &&
      queue.frames <= 720 &&
      queue.frames - index > 5 &&
      cost >= 2 &&
      calls.size
    ) {
      first = index + 1
      const when = Array.from(
        { length: queue.frames - first },
        (_, j) => shotFrame(root, queue.at(j + first)).t,
      )
      lanes = paintAhead(p, when, queue.jobs, (id, t) => {
        const d = slots.get(id)?.directory
        return !!d?.names.has(d.key + locator(t))
      })
    }
    const saves: Promise<unknown>[] = []
    for (const l of out.p.layers) {
      const r = paintResults.get(l)
      if (!r || partFrames.get(l)?.error) continue
      const mark = slots.get(l.id)
      const m = r.metrics
      const bytes = m?.bytes ?? 0,
        ms = m?.ms ?? 0
      const reused = !r.skipped && availableAt(r, epoch)
      const pr = l.live?.program
      const expected = !!pr?.appearance && onStage(pr, samplingTime(p, l, t))
      const declared = !!(r.all.length || Object.keys(r.points).length || Object.keys(r.stats).length)
      const row: LayerReuse = {
        layer: l.id,
        reused: reused ? 1 : 0,
        calculated: reused || r.skipped ? 0 : 1,
        calls: calls.get(l.id) ?? 0,
        disk: mark?.disk && reused ? 1 : 0,
        declared,
        skipped: r.skipped ? 1 : 0,
        expected: expected ? 1 : 0,
        missing: expected && !declared ? 1 : 0,
        ...(expected && !declared && { firstMissing: displayFrame }),
        samples: 1,
        avgMs: ms,
        maxMs: ms,
        maxBytes: bytes,
        heaviest: displayFrame,
        slowest: displayFrame,
        headroom: capacity - bytes,
        maxSteps: m?.steps ?? 0,
        warning: m?.warning,
      }
      const old = rows.get(l.id)
      if (old) combineRow(old, row)
      else rows.set(l.id, row)
      if (
        !cache ||
        r.skipped ||
        cacheError ||
        !mark?.directory ||
        mark.directory.writable === false ||
        !mark.name ||
        mark.directory.names.has(mark.name)
      )
        continue
      // Persist costly computations, including small companion layers on
      // expensive frames so that a 4K pass can skip the entire VM workload.
      if (ms >= 6 || cost >= 28) mark.seen.heavy = true
      if (!mark.seen.heavy) continue
      mark.directory.names.add(mark.name)
      saves.push(cache('vector-store', mark.name, standalone(r)).catch(fail))
    }
    if (saves.length) {
      stored = true
      // Compression can overlap compositing, but the next sample, seal
      // and cancellation must all drain these bounded writes first.
      if (queue) pending = Promise.all(saves)
      else await Promise.all(saves)
    }
    compute += (performance.now() - start) / 1000
    return out
  }
  function result(): Workload {
    const now = evictions()
    return {
      workers: lanes?.count,
      rows: [...rows.values()],
      compute,
      cacheError,
      dropped: { frames: now.frames - drops.frames, boxes: now.boxes - drops.boxes },
    }
  }
  async function settle() {
    if (cache && stored) await cache('vector-settle').catch(fail)
  }
  return {
    sample,
    result,
    settle,
    drain,
    close: async () => {
      lanes?.close()
      if (pending) await drain()
    },
  }
}
