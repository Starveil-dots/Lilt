import type { Layer, Project } from '../model'
import { samplingTime } from './timing'
import { readyFrame, shotFrame } from './cuts'
import { waitFrame } from '../png'
import { paintResults } from '../ink/stage'
import { type Recipe, drivesScene, runProgram, recipeOutput } from '../ink/program'

// These brushes can be replayed in isolation. A stateful brush, a driver
// used for history, a retargeted layer or an external asset must never be
// assumed equivalent from the visible shapes alone.
export function replayable(p: Project): string[] {
  if (p.production?.strips?.length || p.production?.angles?.length) return []
  return p.layers
    .filter((l) => {
      const pr = l.live?.program
      return pr?.enabled && !pr.sequence && !Object.keys(pr.inputs ?? {}).length && !drivesScene(p, l.id)
    })
    .map((l) => l.id)
}

type Proof = Record<string, string>
const utf8 = new TextEncoder()
async function fingerprint(input: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-384', utf8.encode(input)))
  return btoa(String.fromCharCode(...bytes))
}

// Fold the canonical brush packets in frame order, independent of the
// encoder thread, VM path dictionary and timings. Oversized packets opt
// out of this optimization, never out of painting or validation.
class Band {
  private block = ''
  private prior = ''
  private count = 0
  private disabled = false
  push(r?: Recipe) {
    if (this.disabled) return
    if (!r || (r.metrics?.bytes ?? 0) > 512 * 1024) {
      this.disabled = true
      this.block = ''
      return
    }
    const text = recipeOutput(r)
    this.block += text.length + ':' + text
    this.count++
    if (this.block.length >= 128 * 1024) return this.fold()
  }
  private async fold() {
    this.prior = await fingerprint(this.prior + '|' + this.block)
    this.block = ''
  }
  async finish(count: number) {
    if (this.disabled || this.count !== count) return
    if (this.block) await this.fold()
    return this.prior
  }
}

export class Evidence {
  private rows = new Map<string, Band>()
  constructor(ids: string[]) {
    for (const id of ids) this.rows.set(id, new Band())
  }
  collect(layers: Layer[]) {
    if (!this.rows.size) return
    const tasks: Promise<void>[] = []
    for (const l of layers) {
      const writing = this.rows.get(l.id)?.push(paintResults.get(l))
      if (writing) tasks.push(writing)
    }
    if (tasks.length) return Promise.all(tasks)
  }
  async check(view: Project, frames: number, time: (i: number) => number, progress: (i: number) => void) {
    let tick = performance.now()
    for (let i = 0; i < frames; i++) {
      const at = time(i)
      await readyFrame(view, at)
      const { p, t, shot } = shotFrame(view, at)
      for (const [id, band] of this.rows) {
        const l = p.layers.find((a) => a.id === id)
        if (!l?.live?.program) return {}
        await band.push(runProgram(p, l, samplingTime(p, l, t), l.live.program, {}, undefined, shot))
      }
      if (performance.now() - tick >= 45) {
        progress(i)
        await waitFrame()
        tick = performance.now()
      }
    }
    return this.finish(frames)
  }
  async finish(count: number) {
    const out: Proof = Object.create(null)
    await Promise.all(
      [...this.rows].map(async ([id, band]) => {
        const value = await band.finish(count)
        if (value) out[id] = value
      }),
    )
    return Object.keys(out).length ? out : undefined
  }
}
