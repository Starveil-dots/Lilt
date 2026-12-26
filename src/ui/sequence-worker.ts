import { startMachine, type VectorPacket } from '../core/ink/machine'
import type { SequenceScript } from '../core/ink/program'

// A sequential brush is stateful. Execute it in ascending order in the
// same bounded QuickJS environment as export, never in the worker's JS realm.
function* draw(create: Awaited<ReturnType<typeof startMachine>>, scripts: SequenceScript[][]) {
  let job = 0,
    at = 0,
    slot = 0
  try {
    for (const group of scripts) {
      at = 0
      const boxes: ReturnType<typeof create>[] = []
      // Up to four independent workers. Base the live budget on VM memory,
      // never on the number of brushes in this or a previous shot.
      const maxHeap = 96 * 1024 * 1024
      let used = 0
      try {
        for (slot = 0; slot < group.length; slot++) {
          const { code, modules, fixed } = group[slot]
          const box = create(code, modules, fixed)
          boxes.push(box)
          used += box.memory()
          if (used > maxHeap) {
            yield { unavailable: '预览工作线程达到 96 MiB 沙箱预算' }
            return
          }
        }
        for (; at < group[0].inputs.length; at++) {
          const start = performance.now()
          const packets: (VectorPacket | null)[] = []
          for (slot = 0; slot < group.length; slot++) {
            const input = group[slot].inputs[at]
            packets.push(input === null ? null : boxes[slot].packet(input))
          }
          if (at % 20 === 0 && boxes.reduce((bytes, b) => bytes + b.memory(), 0) > maxHeap) {
            yield { unavailable: '预览工作线程达到 96 MiB 沙箱预算' }
            return
          }
          yield { job, at, packets, cost: performance.now() - start }
        }
      } finally {
        for (const box of boxes) box.close()
      }
      job++
    }
  } catch (e) {
    yield { job, at, slot, error: String((e as Error).message ?? e).slice(0, 280) }
  }
}
let frames: ReturnType<typeof draw>
self.onmessage = async ({ data }: MessageEvent<{ scripts?: SequenceScript[][]; count: number }>) => {
  if (data.scripts) {
    try {
      frames = draw(await startMachine(), data.scripts)
    } catch (e) {
      self.postMessage({ unavailable: (e as Error).message || '无法启动后台画笔' })
      return
    }
  }
  for (let i = 0; i < data.count; i++) {
    const next = frames.next()
    if (next.done) {
      self.postMessage({ done: true })
      break
    }
    if ('unavailable' in next.value) {
      self.postMessage(next.value)
      frames.return(undefined)
      return
    }
    const transfer = next.value.packets?.flatMap((p) => (p?.tape ? [p.tape.buffer] : [])) ?? []
    self.postMessage(next.value, { transfer })
  }
}
