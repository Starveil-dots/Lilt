import type { Project } from '../model'
import type { VectorPacket } from './machine'
import { exportFeed } from './program'

// Registered by the desktop entry point. The standalone player does not
// bundle or load an export worker.
let factory: (() => Worker) | undefined
export function installBrushWorkers(create: () => Worker) {
  factory = create
}
type Feed = NonNullable<ReturnType<typeof exportFeed>>
type Input = ReturnType<Feed['build']>
type Packet =
  | { at: number; packets: [VectorPacket] }
  | { unavailable: string }
  | { at: number; error: string }
  | { done: true }

// At most two pending packets per lane. The second absorbs short bursts
// of work while the compositor consumes the previous result.
class Lane {
  private worker?: Worker
  private results: Promise<Packet>[] = []
  private waiting: ((data: Packet) => void)[] = []
  private failed = false
  private cursor = 0
  constructor(
    private feed: Feed,
    private input: Input,
  ) {
    const w = (this.worker = factory!())
    const receive = (data: Packet) => {
      if ('packets' in data) this.waiting.shift()?.(data)
      else {
        this.failed = true
        for (const resolve of this.waiting.splice(0)) resolve(data)
      }
    }
    w.onmessage = ({ data }: MessageEvent<Packet>) => receive(data)
    w.onerror = (e) => {
      e.preventDefault()
      receive({ unavailable: e.message || '后台画笔启动失败' })
    }
    try {
      this.pull(true)
    } catch (e) {
      this.close()
      throw e
    }
  }
  private pull(start = false) {
    if (!this.worker || this.failed) return
    const count = Math.min(2, this.input.indices.length - this.cursor) - this.results.length
    if (count <= 0) return
    for (let i = 0; i < count; i++) this.results.push(new Promise((resolve) => this.waiting.push(resolve)))
    this.worker.postMessage({ scripts: start ? [[this.input.script]] : undefined, count })
  }
  close() {
    this.worker?.terminate()
    this.worker = undefined
    this.results.length = 0
    this.waiting.length = 0
  }
  async accept(index: number, calls: Map<string, number>) {
    if (!this.worker || index !== this.input.indices[this.cursor]) return
    const reply = await this.results.shift()
    if (!reply) return this.close()
    const i = this.cursor++
    if ('unavailable' in reply) {
      console.warn('绘动：改用本地画笔。', reply.unavailable)
      return this.close()
    }
    if ('done' in reply || reply.at !== i) throw Error('出片的程序帧顺序不符')
    if (!this.feed.valid()) return this.close()
    if ('error' in reply) throw Error('程序层「' + this.feed.layer + '」：' + reply.error)
    this.pull()
    if (!this.input.commit(i, reply.packets[0])) return this.close()
    calls.set(this.feed.id, 1 + (calls.get(this.feed.id) ?? 0))
    if (this.cursor === this.input.indices.length) this.close()
  }
}
export function paintAhead(
  scene: Project,
  times: number[],
  jobs: number,
  hasFile: (id: string, t: number) => boolean,
) {
  if (!factory || !times.length) return
  const cores = navigator.hardwareConcurrency
  const max = Math.min(10, Math.floor((cores - 2) / Math.max(2, jobs * 2)))
  if (max < 1) return
  const feeds = scene.layers
    .flatMap((l) => {
      const row = exportFeed(scene, l, times, (t) => hasFile(l.id, t))
      return row ? [row] : []
    })
    .sort((a, b) => b.cost - a.cost)
  if (!feeds.length) return
  const lanes: Lane[] = []
  try {
    // Prefer a distinct worker per independent layer. Split expensive,
    // completely stateless programs only when spare CPU is available.
    const plan = feeds.slice(0, max).map((feed) => ({ feed, n: 1 }))
    for (let left = max - plan.length; left > 0; left--) {
      plan.sort((a, b) => b.feed.cost / b.n - a.feed.cost / a.n)
      if (plan[0].feed.cost / plan[0].n < 1200 || plan[0].n >= 4) break
      plan[0].n++
    }
    for (const { feed, n } of plan)
      for (let i = 0; i < n; i++) {
        const input = feed.build(i, n)
        if (input.indices.length) lanes.push(new Lane(feed, input))
      }
  } catch (e) {
    for (const lane of lanes) lane.close()
    console.warn('绘动：导出预计算未启用。', (e as Error).message)
    return
  }
  return {
    count: lanes.length,
    accept: (index: number, calls: Map<string, number>) =>
      Promise.all(lanes.map((l) => l.accept(index, calls))),
    close: () => {
      for (const lane of lanes) lane.close()
    },
  }
}
