import { unpackScan, type Block } from '../core/ink/scan'
// Keep a short runway of presentable frames away from the React thread.
let surface: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D, image: ImageData
self.onmessage = ({ data }: { data: { index: number; block: Block; w: number; h: number } }) => {
  const { index, block, w, h } = data
  surface ??= new OffscreenCanvas(w, h)
  ctx ??= surface.getContext('2d', { willReadFrequently: false })!
  image ??= ctx.createImageData(w, h)
  unpackScan(block, new Uint32Array(image.data.buffer))
  ctx.putImageData(image, 0, 0)
  const bitmap = surface.transferToImageBitmap()
  self.postMessage({ index, bitmap }, { transfer: [bitmap] })
}
