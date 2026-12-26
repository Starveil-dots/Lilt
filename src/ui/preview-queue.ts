import type { Preview } from '../core/ink/preview'
import type { Matrix } from '../core/motion'
import type { Project } from '../core/model'
export function runway(cache: Preview, loop: boolean) {
  const { from, w, h, cells } = cache
  const n = cells.length
  const capacity = Math.min(12, n)
  const worker = new Worker(new URL('./preview-worker.ts', import.meta.url), { type: 'module' })
  const ready = new Map<number, ImageBitmap>(),
    waiting = new Set<number>()
  let failed = false,
    resolve: (() => void) | undefined
  let index = 0
  const close = () => {
    failed = true
    worker.terminate()
    for (const bitmap of ready.values()) bitmap.close()
    ready.clear()
    waiting.clear()
    resolve?.()
    resolve = undefined
  }
  const distance = (key: number) => (loop && key < index ? n - index + key : key - index)
  const fill = () => {
    if (failed) return
    for (const [k, b] of ready) {
      const d = distance(k)
      if (d < 0 || d >= capacity) {
        b.close()
        ready.delete(k)
      }
    }
    for (let i = 0; i < capacity && waiting.size + ready.size < capacity; i++) {
      if (!loop && index + i >= n) break
      const j = (index + i) % n
      if (ready.has(j) || waiting.has(j)) continue
      waiting.add(j)
      worker.postMessage({ index: j, w, h, block: cells[j] })
    }
    if (resolve && (ready.size >= Math.min(8, loop ? capacity : n - index) || waiting.size === 0)) {
      resolve()
      resolve = undefined
    }
  }
  worker.onmessage = ({ data }: { data: { index: number; bitmap: ImageBitmap } }) => {
    if (failed) {
      data.bitmap.close()
      return
    }
    waiting.delete(data.index)
    ready.set(data.index, data.bitmap)
    fill()
  }
  worker.onerror = (e) => {
    e.preventDefault()
    close()
  }
  const prime = (t: number) =>
    new Promise<void>((ok) => {
      if (failed) {
        ok()
        return
      }
      resolve?.()
      resolve = ok
      index = t >= from && t < cache.to - 1 ? Math.floor(t) - from : 0
      fill()
    })
  const draw = (c: CanvasRenderingContext2D, p: Project, t: number, m: Matrix) => {
    if (failed || t < from || t >= cache.to) return false
    index = Math.floor(t) - from
    const bitmap = ready.get(index)
    if (bitmap) {
      c.save()
      c.setTransform(...m)
      c.imageSmoothingEnabled = !p.pixel
      c.globalCompositeOperation = 'copy'
      c.drawImage(bitmap, 0, 0, p.width, p.height)
      c.restore()
    }
    index = loop ? (index + 1) % n : Math.min(n - 1, index + 1)
    fill()
    return !!bitmap
  }
  return { prime, draw, close }
}
