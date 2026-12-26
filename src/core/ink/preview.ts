import type { Project } from '../model'
import type { Matrix } from '../motion'
import { canvas } from '../images'
import { render } from '../render'
import { readyFrame } from '../production/cuts'
import { requireFrame } from '../production/evaluate'

import { waitFrame } from '../png'
import { workload } from './workload'
import { packScan, unpackScan, type Block } from './scan'
export type Preview = Awaited<ReturnType<typeof makePreview>>
export async function makePreview(
  scene: Project,
  progress: (n: number) => void,
  aborted: () => boolean,
  range = scene.range,
) {
  const [first, stop] = range ?? [0, scene.frames]
  const from = Math.max(0, Math.floor(first)),
    to = Math.min(scene.frames, Math.ceil(stop))
  if (from >= to) throw Error('预览范围为空')
  const ratio = Math.min(
    1,
    Math.sqrt((1920 * 1080) / (scene.width * scene.height)),
    4096 / Math.max(scene.width, scene.height),
  )
  const w = Math.max(1, Math.round(scene.width * ratio)),
    h = Math.max(1, Math.round(scene.height * ratio))
  const paper = canvas(w, h)
  const ink = paper.getContext('2d', { willReadFrequently: false })!
  const out = canvas(w, h)
  const raster = out.getContext('2d', { willReadFrequently: true })!
  const temp = new Uint32Array(w * h)
  const cells: Block[] = []
  const meter = typeof window !== 'undefined' && window.lilt ? workload() : undefined
  let bytes = 0,
    tick = performance.now()
  try {
    for (let i = from; i < to; i++) {
      if (aborted()) throw Error('已取消缓存')
      await readyFrame(scene, i)
      const frame = meter
        ? await meter.sample(
            scene,
            i,
            () => requireFrame(scene, i),
            i,
            () => {
              if (aborted()) throw Error('已取消缓存')
            },
          )
        : requireFrame(scene, i)
      render(ink, frame.p, frame.t)
      const rgba = ink.getImageData(0, 0, w, h)
      const item = packScan(new Uint32Array(rgba.data.buffer), temp)
      bytes += item.data.byteLength
      if (bytes > 768 * 1024 * 1024) throw Error('预览已超过 768 MB。请缩短预览区间或改选单个镜头。')
      cells.push(item)
      if (performance.now() - tick > 40) {
        progress((i + 1 - from) / (to - from))
        await waitFrame()
        tick = performance.now()
      }
    }
  } finally {
    paper.width = paper.height = 1
    await meter?.settle()
  }
  const data = raster.createImageData(w, h),
    words = new Uint32Array(data.data.buffer)
  let last = -1
  const draw = (c: CanvasRenderingContext2D, t: number, m: Matrix) => {
    const i = Math.floor(t) - from
    if (!cells[i]) return false
    if (last !== i) {
      unpackScan(cells[i], words)
      last = i
    }
    if (
      c.canvas.width === w &&
      c.canvas.height === h &&
      !m[1] &&
      !m[2] &&
      !m[4] &&
      !m[5] &&
      m[0] * scene.width === w &&
      m[3] * scene.height === h
    ) {
      c.putImageData(data, 0, 0)
      return true
    }
    raster.putImageData(data, 0, 0)
    c.save()
    c.resetTransform()
    c.clearRect(0, 0, c.canvas.width, c.canvas.height)
    c.setTransform(...m)
    c.imageSmoothingEnabled = !scene.pixel
    c.drawImage(out, 0, 0, scene.width, scene.height)
    c.restore()
    return true
  }
  return { from, to, w, h, bytes, draw, cells }
}
