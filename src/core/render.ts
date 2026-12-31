import { activeCell, clamp, type Project, type Layer, type Pin, type Shape } from './model'
import { type Matrix, mul, value, fields, transform } from './motion'
import { composite, cpuRaster, sizeCanvas } from './deform'
import { faint, floatAvailable, floatContext, isFloat, needsFloat, translucent } from './precision'
import { getImage, imageCrop, canvas, withPanelImages } from './images'
import { panelFrames, panelScene, includedLayer, type PanelFrame } from './production/panel-state'
import { drawPaper } from './ink/paper'
import { drawQuad, releaseQuad } from './ink/quad'
import { paint, canvasPath, curve, deviceBox, placeShape } from './art'
import { blinkColors, gradeImage, finishes, gradedBackground, type RimGroup } from './ink/grade'
import { renderRim } from './ink/rim'
import { outline } from './ink/outline'
import { liveArt, liveBackdrop } from './ink/live-art'
import { localWashes, paintWash, type Washes } from './ink/wash'
import { localPaths } from './morph'
import { snapPixels, type PixelOptions, paletteBackground } from './pixel'
import { evaluate } from './production/evaluate'
import { looks, blurBleed } from './production/look'
import { grids, drawSkin } from './production/rigmesh'
import { point } from './motion'
import { selectInk, type InkFilter } from './ink/trace'
import {
  frameFilters,
  layerFilters,
  shutterSamples,
  supportsScreenEffects,
  fullPlane,
  verifyPlane,
  extent,
} from './production/frame-fx'
import { processFilters, releaseGPU } from './production/post'
import { materialImage, pendingMaterial } from './production/media-state'

const defaultMask = 'M -1.11 -.45 Q -.76 -1.18 .18 -1 Q 1.16 -.9 1.05 .19 Q .98 1.13 .05 1 Q -1 .99 -1.11 -.45Z'
export function eyelid(pin: Pin, amount: number) {
  const d = clamp(amount / 100, 0, 1)
  const outer = -0.18 + 0.4 * d,
    inner = -0.04 + 0.26 * d,
    mid = -1.09 + 1.77 * d
  const top = `M-1.06 ${outer} C-.48 ${mid} .43 ${mid} .96 ${inner}`
  const thick = 0.43 - 0.18 * d
  const lash = `${top} C.47 ${mid + thick * 0.81} -.34 ${mid + thick} -.88 ${outer + 0.24} L-1.04 ${outer + 0.27} L-.93 ${outer + 0.18} Q-1.11 ${outer + 0.08} -1.14 ${outer - 0.12} Q-1.02 ${outer + 0.01} -.88 ${outer + 0.02} L-.94 ${outer - 0.12} Q-.88 ${outer - 0.05} -.76 ${outer} Z`
  const cover = `${top} L1.6 ${inner + 0.04} V-2 H-2 V${outer + 0.6} L-1.06 ${outer + 0.1} Z`
  const under = 1.2 - 0.68 * d
  const lower = `M-1.5 ${under - 0.25} Q0 ${under + 0.36} 1.5 ${under - 0.25} V2 H-1.5Z`
  const fold = `M-.67 ${mid * 0.32 - 0.36} Q-.03 ${mid * 0.83 - 0.42} .64 ${mid * 0.32 - 0.37} Q-.06 ${mid * 0.83 - 0.32} -.67 ${mid * 0.32 - 0.36}Z`
  return { lash, fold, cover, lower, mask: pin.mask ?? defaultMask, mix: Math.min(1, d * 4.8) }
}
function blink(c: CanvasRenderingContext2D, pin: Pin, amount: number, p: Project, l: Layer) {
  if (amount <= 0.001) return
  const { cover, lower, mask, lash, fold, mix } = eyelid(pin, amount)
  const ink = blinkColors(p, l, pin)
  const artID = amount >= 82 ? pin.closed : amount > 12 ? pin.half : undefined
  const art = artID && p.production?.flat?.drawings.find((a) => a.id === artID)
  c.save()
  c.translate(pin.x, pin.y)
  c.rotate((pin.angle * Math.PI) / 180)
  c.scale(pin.rx * (pin.flip ? -1 : 1), pin.ry)
  c.globalAlpha *= ink.locked || art ? 1 : mix
  c.save()
  c.clip(new Path2D(mask))
  c.fillStyle = ink.skin
  if (art || amount >= 88) c.fillRect(-2, -2, 4, 4)
  else {
    c.fill(new Path2D(cover))
    c.fill(new Path2D(lower))
  }
  if (!art && !ink.locked) {
    c.fillStyle = '#de8789'
    c.globalAlpha *= (0.32 * amount) / 100
    c.fill(new Path2D(fold))
  }
  c.restore()
  if (art) {
    c.scale(1 / pin.rx, 1 / pin.ry)
    const [x, y] = art.points['眼'] ?? art.points.eye ?? [0, 0]
    c.translate(-x, -y)
    for (const s of [...art.paths, ...Object.values(art.parts ?? {}).flat()]) paint(c, ink.path(s))
  } else {
    c.fillStyle = ink.lash
    c.fill(new Path2D(lash))
    if (pin.retouch) for (const s of pin.retouch) paint(c, ink.path(s))
  }
  c.restore()
}
// Consecutive stamps share a surface and texture lookup. Do not sort by
// texture: overlapping, translucent artwork has a strict painter's order.
function drawStamps(
  c: CanvasRenderingContext2D,
  paths: Shape[],
  start: number,
  l: Layer,
  m: Matrix,
  pixel: boolean,
  override?: PixelOptions['bitmap'],
  sample = 0,
) {
  c.save()
  const alpha = c.globalAlpha
  let last: NonNullable<Shape['sprite']>['image'] | undefined,
    im: ReturnType<typeof getImage> | undefined,
    tile = -1
  let crop: ReturnType<typeof imageCrop> | undefined
  let i = start
  for (; i < paths.length; i++) {
    const shape = paths[i],
      stamp = shape.sprite
    if (!stamp) break
    const { image: r } = stamp
    if (r !== last) {
      last = r
      im = gradeImage(
        l,
        override?.asset === r.asset ? override.bitmap : getImage(r.asset),
        override?.asset !== r.asset,
      )
      c.imageSmoothingEnabled = !pixel && !r.pixel
      tile = -1
    }
    if (tile !== stamp.tile) crop = imageCrop(im!, r, (tile = stamp.tile))
    let matrix = shape.matrix
    if (sample && stamp.motion) {
      const a = matrix ?? [1, 0, 0, 1, 0, 0]
      matrix = [a[0], a[1], a[2], a[3], a[4] + sample * stamp.motion[0], a[5] + sample * stamp.motion[1]]
    }
    const world = matrix ? mul(m, matrix) : m
    const rx = (Math.abs(world[0]) * r.w + Math.abs(world[2]) * r.h) * 0.5
    const ry = (Math.abs(world[1]) * r.w + Math.abs(world[3]) * r.h) * 0.5
    if (
      world[4] + rx < -2 ||
      world[5] + ry < -2 ||
      world[4] - rx > c.canvas.width + 2 ||
      world[5] - ry > c.canvas.height + 2
    )
      continue
    const cut = !!(shape.clips?.length || shape.clip)
    if (cut) {
      c.save()
      c.setTransform(...m)
      placeShape(c, matrix === shape.matrix ? shape : { ...shape, matrix })
    } else c.setTransform(...world)
    c.globalAlpha = alpha * (shape.alpha ?? 1)
    c.globalCompositeOperation = shape.erase ? 'destination-out' : (shape.blend ?? 'source-over')
    c.drawImage(im!, ...crop!, -r.w * 0.5, -r.h * 0.5, r.w, r.h)
    if (cut) c.restore()
  }
  c.restore()
  return i
}
export function drawContent(
  c: CanvasRenderingContext2D,
  l: Layer,
  p: Project,
  t: number,
  m: Matrix,
  draft?: Shape,
  override?: PixelOptions['bitmap'],
  scale = 1,
  pass: 'normal' | 'contour' | 'joint' = 'normal',
  playback = false,
  backdrop?: string,
  washes?: Washes,
  beforeCrop = false,
  filter?: InkFilter,
  stampSample = 0,
) {
  c.save()
  c.setTransform(...m)
  const crop = looks.get(l)?.crop
  if (crop && !(beforeCrop && l.live?.clipKeys?.length)) c.clip(curve(crop))
  c.imageSmoothingEnabled = !p.pixel && !l.pixel
  c.imageSmoothingQuality = 'high'
  const cel = activeCell(l, t)
  const fx = looks.get(l)
  const vectorSelection =
    filter?.mode === 'only' &&
    (filter.stroke !== undefined || !!filter.part || filter.glyph !== undefined || filter.after !== undefined)
  if (l.image && pass !== 'contour' && !vectorSelection) {
    const r = l.image,
      im = gradeImage(
        l,
        override?.asset === r.asset ? override.bitmap : getImage(r.asset),
        override?.asset !== r.asset,
      )
    const mesh = grids.get(l)
    if (mesh) drawSkin(c, mesh, m, im, imageCrop(im, r, cel.tile ?? 0), r, l.pixel || !!p.pixel)
    else c.drawImage(im, ...imageCrop(im, r, cel.tile ?? 0), r.x, r.y, r.w, r.h)
  }
  if (l.live?.media && pass !== 'contour' && !vectorSelection) {
    const frame = materialImage(l)
    if (frame) {
      const { x, y, w, h } = frame.rect
      c.drawImage(gradeImage(l, frame.image, true), x, y, w, h)
    }
  }
  const width = fx?.lineScale === undefined ? undefined : scale * fx.lineScale
  const high = isFloat(c)
  const areas = washes?.get(l)
  const useTiles =
    !high && !areas && playback && !l.pixel && !p.pixel && width === undefined && pass === 'normal'
  const paths = selectInk(l, localPaths(l, p, t, cel), filter)
  const start =
    useTiles && backdrop !== undefined && !paths.some((s) => s.sprite) ? liveBackdrop(c, paths, m, backdrop) : 0
  for (let i = start; i < paths.length; i++) {
    const shape = paths[i]
    if (shape.sprite) {
      if (pass !== 'contour') i = drawStamps(c, paths, i, l, m, !!p.pixel || l.pixel, override, stampSample) - 1
      continue
    }
    const area = areas?.get(i)
    if (area || (high && pass === 'normal' && i + 8 <= paths.length && faint(shape))) {
      const end = paintWash(c, paths, i, m, width, area)
      if (end !== i) {
        i = end - 1
        continue
      }
    }
    if (useTiles && liveArt(c, shape, m)) continue
    const border = fx?.joint && (shape.fill || shape.gradient) && !shape.erase
    if (pass === 'contour') {
      if (border && fx?.joint)
        paint(
          c,
          { d: shape.d, stroke: fx.joint.stroke, width: fx.joint.width * 2 },
          m,
          width ?? scale * fx.joint.zoom,
        )
    } else paint(c, pass === 'joint' && border ? { ...shape, stroke: undefined } : shape, m, width)
  }
  if (draft) paint(c, draft, m)
  if (pass !== 'contour' && !vectorSelection)
    for (const pin of l.pins)
      if (pin.kind === 'blink' && pin.enabled) blink(c, pin, value(pin.close, t, p), p, l)
  c.restore()
}

export type RasterPath = 'cpu' | 'gpu' | 'hybrid' | 'gpuFloat'
export type RenderOptions = PixelOptions & {
  ink?: InkFilter
  shown?: Set<string>
  video?: { fast?: boolean; route: (path: RasterPath, layers: string[]) => void }
  playback?: boolean
  view?: Matrix
  selected?: string
  draft?: Shape
  onion?: boolean
  layerOnly?: string
  clear?: boolean
  background?: string | null
}
const pads: HTMLCanvasElement[] = [],
  cpuPads: HTMLCanvasElement[] = [],
  floatPads: HTMLCanvasElement[] = []
function pad(index: number, w: number, h: number, high: boolean) {
  const board = ((high ? floatPads : cpuRaster() ? cpuPads : pads)[index] ??= canvas(w, h))
  sizeCanvas(board, w, h)
  const ctx = high ? floatContext(board) : board.getContext('2d', { willReadFrequently: cpuRaster() })!
  ctx.resetTransform()
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)
  return ctx
}
function paintPanel(ctx: CanvasRenderingContext2D, pane: PanelFrame, m: Matrix, base: number, crop?: string) {
  withPanelImages(pane.bitmaps, () => {
    const { p, t, shown } = panelScene(pane)
    const { rect: r, clip, background } = pane.definition
    const frame = (dest: CanvasRenderingContext2D, plane: Matrix) => {
      dest.save()
      dest.setTransform(...plane)
      dest.beginPath()
      dest.rect(r.x, r.y, r.w, r.h)
      dest.clip()
      if (clip) dest.clip(curve(clip))
      const view = mul(plane, pane.matrix)
      if (p.pixel) {
        const pixels = pad(base, p.width, p.height, false)
        drawLayers(pixels, p, t, { background: null, shown }, undefined, base + 1)
        const data = pixels.getImageData(0, 0, p.width, p.height)
        snapPixels(p, t, {}, new Uint32Array(data.data.buffer), true)
        pixels.putImageData(data, 0, 0)
        dest.setTransform(...view)
        dest.imageSmoothingEnabled = false
        const bg = background && gradedBackground(p, undefined)
        if (bg) {
          dest.fillStyle = paletteBackground(p.pixel, bg)
          dest.fillRect(0, 0, p.width, p.height)
        }
        dest.drawImage(pixels.canvas, 0, 0)
      } else
        drawLayers(
          dest,
          p,
          t,
          { background: background ? undefined : null, view, clear: false, shown },
          undefined,
          base + 1,
        )
      dest.restore()
    }
    ctx.save()
    if (crop) {
      ctx.setTransform(...m)
      ctx.clip(curve(crop))
    }
    if (pane.quad) drawQuad(ctx, pane.quad, r, m, frame)
    else if (pane.definition.paper) drawPaper(ctx, pane, m, frame)
    else frame(ctx, m)
    ctx.restore()
  })
}
function drawLayers(
  c: CanvasRenderingContext2D,
  p: Project,
  t: number,
  o: RenderOptions = {},
  washes?: Washes,
  padBase = 0,
) {
  const passes = o.layerOnly ? undefined : frameFilters.get(p)
  if (!passes?.length) return paintLayers(c, p, t, o, washes, padBase)
  const { width, height } = c.canvas
  const scene = pad(padBase, width, height, isFloat(c))
  const view: Matrix = o.view ?? [width / p.width, 0, 0, height / p.height, 0, 0]
  const caption = p.layers.at(-1)
  const exclude = caption?.id === '__lilt_captions' && caption.visible
  paintLayers(scene, p, t, { ...o, clear: true }, washes, padBase + 1, exclude)
  processFilters(scene, passes, view)
  c.save()
  c.resetTransform()
  if (o.clear !== false) c.clearRect(0, 0, width, height)
  c.setTransform(...view)
  c.beginPath()
  c.rect(0, 0, p.width, p.height)
  c.clip()
  const bg = gradedBackground(p, o.background)
  if (bg && (bg.length === 7 || bg.length === 4)) {
    c.fillStyle = bg
    c.fillRect(0, 0, p.width, p.height)
  }
  c.resetTransform()
  c.drawImage(scene.canvas, 0, 0)
  c.restore()
  if (exclude && includedLayer(caption, o.shown)) {
    paintLayers(
      c,
      p,
      t,
      { ...o, clear: false, background: null, layerOnly: caption.id },
      undefined,
      padBase + 1,
    )
  }
}
function paintLayers(
  c: CanvasRenderingContext2D,
  p: Project,
  t: number,
  o: RenderOptions = {},
  washes?: Washes,
  padBase = 0,
  excludeCaption = false,
) {
  const { canvas } = c
  const high = isFloat(c)
  const surface = (i: number, w: number, h: number) => pad(padBase + i, w, h, high)
  const view: Matrix = o.view ?? [canvas.width / p.width, 0, 0, canvas.height / p.height, 0, 0]
  c.save()
  c.resetTransform()
  if (o.clear !== false) c.clearRect(0, 0, canvas.width, canvas.height)
  c.setTransform(...view)
  c.beginPath()
  c.rect(0, 0, p.width, p.height)
  c.clip()
  const bg = gradedBackground(p, o.background)
  if (bg) {
    c.fillStyle = bg
    c.fillRect(0, 0, p.width, p.height)
  }
  c.resetTransform()
  const ratio = Math.sqrt(Math.abs(view[0] * view[3] - view[1] * view[2]))
  // Replacing the backdrop is safe only on a cleared, full-frame view.
  // Masks, isolated surfaces, layer previews and zoom never take this path.
  const first =
    o.playback &&
    o.clear !== false &&
    !o.layerOnly &&
    !o.shown &&
    !o.draft &&
    !o.onion &&
    !o.bitmap &&
    view[1] === 0 &&
    view[2] === 0 &&
    view[4] === 0 &&
    view[5] === 0 &&
    view[0] * p.width === canvas.width &&
    view[3] * p.height === canvas.height
      ? p.layers.find(
          (l) =>
            l.visible &&
            (l.image ||
              l.live?.panel ||
              l.live?.media ||
              l.pins.length ||
              activeCell(l, t).paths.length ||
              looks.has(l) ||
              finishes.has(l)),
        )
      : undefined
  const drawLayer = (
    l: Layer,
    dest: CanvasRenderingContext2D,
    level: number,
    pass: 'normal' | 'contour' | 'joint' = 'normal',
    asMask = false,
    plane: Matrix = view,
    beforeCrop = false,
    part?: string,
  ) => {
    const filter: InkFilter | undefined = part
      ? { mode: 'only', layer: l.id, part }
      : !asMask && o.ink?.layer === l.id
        ? o.ink
        : undefined
    const entire =
      filter &&
      !filter.part &&
      filter.stroke === undefined &&
      filter.glyph === undefined &&
      filter.after === undefined
    if (entire && filter.mode === 'hide') return
    const selected = l.id === o.selected
    const draft = selected ? o.draft : undefined
    const target = dest.canvas
    const density = plane === view ? ratio : Math.sqrt(Math.abs(plane[0] * plane[3] - plane[1] * plane[2]))
    const draw = (time: number, opacity: number, ghost = false) => {
      const m = mul(plane, transform(l, p, time))
      if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-17) return
      const alpha =
        clamp(value(l.opacity, time, p) / 100, 0, 1) * opacity * (entire && filter.mode === 'fade' ? 0.32 : 1)
      if (alpha === 0) return
      const style = looks.get(l)
      const filters = asMask ? undefined : layerFilters.get(l)
      const taps = ghost || asMask || pass === 'contour' ? undefined : shutterSamples.get(l)
      dest.save()
      const cuts = beforeCrop ? finishes.get(l)?.staticCuts : finishes.get(l)?.cuts
      if (cuts?.length) {
        dest.setTransform(...plane)
        for (const d of cuts) dest.clip(curve(d))
        dest.resetTransform()
      }
      const mattes = style?.masks?.filter((mask) => {
        if (mask.inverted || style?.blur || mask.part || filters || taps) return true
        const source = p.layers.find((a) => a.id === mask.id)!
        const cel = activeCell(source, time),
          s = cel.paths[0]
        if (
          source.image ||
          source.pins.length ||
          value(source.opacity, time, p) !== 100 ||
          grids.has(source) ||
          looks.get(source)?.masks?.length ||
          looks.get(source)?.crop ||
          finishes.get(source)?.cuts.length ||
          cel.paths.length !== 1 ||
          !s?.fill ||
          s.stroke ||
          s.gradient ||
          s.erase ||
          (s.alpha ?? 1) !== 1 ||
          (s.fillAlpha ?? 1) !== 1 ||
          s.clip ||
          s.clips?.length ||
          (s.fill.length !== 4 && s.fill.length !== 7)
        )
          return true
        // An opaque, single filled vector is a clip. Keep alpha mattes,
        // inversions, nested, transformed meshes and composites on the old path.
        const matrix = mul(plane, transform(source, p, time))
        dest.setTransform(...(s.matrix ? mul(matrix, s.matrix) : matrix))
        dest.clip(canvasPath(s), s.rule ?? 'nonzero')
        dest.resetTransform()
        return false
      })
      const blur = asMask ? 0 : (style?.blur ?? 0) * density
      const pane = panelFrames.get(l)
      const isolate = !!(pane || style?.inks?.length || mattes?.length || blur || filters || taps)
      dest.globalAlpha = alpha
      dest.globalCompositeOperation = asMask ? 'source-over' : l.blend
      const moves = fields(l, p, time)
      // Evaluate flat panes in their own device rectangle. Apart from saving
      // a full-frame temporary, this keeps raster coverage independent of
      // left/right placement at large device coordinates.
      if (
        pane &&
        !pane.quad &&
        !filters &&
        !taps &&
        !pane.turn &&
        !pane.curl &&
        !m[1] &&
        !m[2] &&
        !moves.length &&
        !mattes?.length &&
        !style?.inks?.length &&
        !blur
      ) {
        const r = pane.definition.rect
        const ax = r.x * m[0] + m[4],
          ay = r.y * m[3] + m[5],
          bx = ax + r.w * m[0],
          by = ay + r.h * m[3]
        const x = Math.max(0, Math.floor(Math.min(ax, bx))),
          y = Math.max(0, Math.floor(Math.min(ay, by)))
        const w = Math.min(target.width, Math.ceil(Math.max(ax, bx))) - x,
          h = Math.min(target.height, Math.ceil(Math.max(ay, by))) - y
        if (w > 0 && h > 0) {
          const tile = surface(level, w, h)
          paintPanel(tile, pane, [m[0], 0, 0, m[3], m[4] - x, m[5] - y], padBase + level + 2, style?.crop)
          dest.drawImage(tile.canvas, x, y)
        }
        dest.restore()
        return
      }
      const ctx = isolate ? surface(level, target.width, target.height) : dest
      const stroke = ghost ? undefined : draft
      const content = (ctx: CanvasRenderingContext2D, mat: Matrix, dt = 0) =>
        pane
          ? paintPanel(ctx, pane, mat, padBase + level + 2, style?.crop)
          : drawContent(
              ctx,
              l,
              p,
              time,
              mat,
              stroke,
              o.bitmap,
              density,
              pass,
              o.playback && !asMask,
              first === l &&
                ctx === c &&
                !l.image &&
                !l.pins.length &&
                !style &&
                !finishes.has(l) &&
                !grids.has(l)
                ? (bg ?? '')
                : undefined,
              ctx === c && pass === 'normal' && !asMask ? washes : undefined,
              beforeCrop,
              entire ? undefined : filter,
              dt,
            )
      if (taps) {
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = 1 / taps.length
        for (const tap of taps) {
          const sub = surface(level + 1, target.width, target.height)
          const pose = mul(plane, tap.matrix)
          if (moves.length) composite(sub, pose, moves, l.pixel, (temp, m) => content(temp, m, tap.dt))
          else content(sub, pose, tap.dt)
          ctx.drawImage(sub.canvas, 0, 0)
        }
        ctx.restore()
      } else if (pane && !moves.length) content(ctx, m)
      else if (
        moves.length ||
        alpha < 1 ||
        l.blend !== 'source-over' ||
        stroke?.erase ||
        activeCell(l, time).paths.some((s) => s.erase)
      ) {
        composite(ctx, m, moves, l.pixel, content)
      } else content(ctx, m)
      if (isolate) {
        ctx.save()
        ctx.resetTransform()
        for (const ink of style?.inks ?? []) {
          ctx.globalAlpha = ink.amount
          ctx.globalCompositeOperation = 'source-atop'
          ctx.fillStyle = ink.color
          ctx.fillRect(0, 0, target.width, target.height)
        }
        ctx.globalAlpha = 1
        for (const mask of mattes ?? []) {
          const matte = surface(level + 1, target.width, target.height)
          const source = p.layers.find((a) => a.id === mask.id)!
          drawLayer(source, matte, level + 2, 'normal', true, plane, false, mask.part)
          ctx.globalCompositeOperation = mask.inverted ? 'destination-out' : 'destination-in'
          ctx.drawImage(matte.canvas, 0, 0)
        }
        ctx.restore()
        if (filters) processFilters(ctx, filters, plane)
        if (blur) dest.filter = 'blur(' + blur + 'px)'
        dest.drawImage(ctx.canvas, 0, 0)
      }
      dest.restore()
    }
    if (l.image) draw(t, 1)
    if (o.onion && selected && !asMask) {
      const i = l.cells.indexOf(activeCell(l, t))
      const a = l.cells[i - 1]?.t ?? t - 1,
        b = l.cells[i + 1]?.t ?? t + 1
      if (a >= 0) draw(a, 0.25, true)
      if (b < p.frames) draw(b, 0.14, true)
    }
    if (!l.image) draw(t, 1)
  }
  let light: RimGroup[] | undefined
  const finish = () => {
    if (light)
      for (const group of light)
        renderRim(
          c,
          p,
          t,
          group,
          view,
          surface,
          (l, dest, plane, casting) => {
            if (included(l)) drawLayer(l, dest, 3, 'normal', true, plane, casting)
          },
          !!(o.draft || o.bitmap),
        )
  }
  const included = (l: Layer) => includedLayer(l, o.shown)
  for (const l of p.layers) {
    if (!included(l) || (excludeCaption && l.id === '__lilt_captions')) continue
    if (o.layerOnly ? o.layerOnly !== l.id && '@wrap:' + o.layerOnly !== l.id : !l.visible) continue
    if (!o.layerOnly) {
      finish()
      light = finishes.get(l)?.rims
    }
    if (!o.layerOnly)
      for (const group of finishes.get(l)?.groups ?? []) {
        // Colour the alpha union once. Expand it on the device surface and
        // subtract the original; touching parts can never acquire an inner edge.
        const border = outline(
          p,
          t,
          group,
          view,
          canvas.width,
          canvas.height,
          group.width * ratio,
          !!(o.draft || o.onion || o.bitmap),
          surface,
          (union) => {
            for (const member of group.layers) if (included(member)) drawLayer(member, union, 3, 'normal', true)
          },
          high,
        )
        if (!border) continue
        c.save()
        if (group.cut) {
          c.setTransform(...view)
          c.clip(curve(group.cut))
          c.resetTransform()
        }
        c.drawImage(border.board, border.x, border.y)
        c.restore()
      }
    const joint = looks.get(l)?.joint
    if (!joint || o.layerOnly) {
      drawLayer(l, c, 0)
      continue
    }
    const limbs = p.layers.filter(
      (v) => included(v) && v.visible && joint.layers.includes(v.id) && value(v.opacity, t, p) > 0,
    )
    if (!limbs.includes(l)) continue
    if (limbs.length < 2) {
      drawLayer(l, c, 0)
      continue
    }
    const cap = (ctx: CanvasRenderingContext2D) => {
      const q = point(view, joint.center.x, joint.center.y)
      const color = looks.get(l)?.inks?.at(-1)?.color
      ctx.save()
      ctx.globalAlpha = clamp(Math.min(...limbs.map((v) => value(v.opacity, t, p) / 100)), 0, 1)
      ctx.beginPath()
      ctx.arc(q.x, q.y, joint.radius * joint.zoom * ratio, 0, Math.PI * 2)
      ctx.strokeStyle = color ?? joint.stroke
      ctx.lineWidth = 2 * joint.width * ratio * (looks.get(l)?.lineScale ?? joint.zoom)
      ctx.stroke()
      ctx.fillStyle = color ?? joint.fill
      ctx.fill()
      ctx.restore()
    }
    const separate = p.layers.indexOf(limbs.at(-1)!) - p.layers.indexOf(limbs[0]) + 1 > limbs.length
    if (separate) {
      // The forearm can cross in front of a torso without also lifting the
      // upper arm. Remove only the internal outline over visible earlier
      // parts, preserving every intervening layer's depth.
      const border = surface(0, canvas.width, canvas.height)
      drawLayer(l, border, 3, 'contour')
      if (l === limbs.at(-1)) cap(border)
      if (l !== limbs[0]) {
        const under = surface(1, canvas.width, canvas.height)
        for (const part of p.layers.slice(p.layers.indexOf(limbs[0]), p.layers.indexOf(l))) {
          if (!part.visible || !included(part)) continue
          if (limbs.includes(part)) drawLayer(part, under, 3, 'joint', true)
          else {
            const cover = surface(2, canvas.width, canvas.height)
            drawLayer(part, cover, 3, 'normal', true)
            under.globalCompositeOperation = 'destination-out'
            under.drawImage(cover.canvas, 0, 0)
            under.globalCompositeOperation = 'source-over'
          }
        }
        border.globalCompositeOperation = 'destination-out'
        border.drawImage(under.canvas, 0, 0)
      }
      c.drawImage(border.canvas, 0, 0)
      drawLayer(l, c, 0, 'joint')
      continue
    }
    if (limbs.at(-1) !== l) continue
    // Contours before fills eliminate the internal line between neighbours.
    for (const v of limbs) drawLayer(v, c, 0, 'contour')
    cap(c)
    for (const v of limbs) drawLayer(v, c, 0, 'joint')
  }
  finish()
  c.restore()
}

let scratch: HTMLCanvasElement | undefined, work: HTMLCanvasElement | undefined
let fastBoard: HTMLCanvasElement | undefined
// One blend per covered pixel needs only one final rounding. Keep the
// precise route for overlapping glazes, gradients and uncertain bounds.
function compositePlan(p: Project, t: number) {
  const layers: string[] = []
  const boxes: NonNullable<ReturnType<typeof deviceBox>>[] = []
  let single = true,
    groups = 0
  for (const l of p.layers) {
    if (!l.visible) continue
    const opacity = value(l.opacity, t, p)
    if (opacity <= 0) continue
    if (l.live?.panel) {
      layers.push(l.id)
      single = false
      continue
    }
    const group = l.blend !== 'source-over' || opacity < 100
    const paths = activeCell(l, t).paths
    if (!group && !paths.some(translucent) && (!l.morph || l.morph === 'hold')) continue
    layers.push(l.id)
    if (!single) continue
    if ((l.morph && l.morph !== 'hold') || grids.has(l) || l.pins.length) {
      single = false
      continue
    }
    if (group) groups++
    for (const shape of paths) {
      if (!translucent(shape)) continue
      if (
        group ||
        boxes.length >= 32 ||
        shape.gradient ||
        shape.strokeGradient ||
        (shape.fill && shape.stroke)
      ) {
        single = false
        break
      }
      const b = deviceBox(shape, transform(l, p, t))
      if (
        !b ||
        boxes.some((q) => q.right + 2 > b.x && b.right + 2 > q.x && q.bottom + 2 > b.y && b.bottom + 2 > q.y)
      ) {
        single = false
        break
      }
      boxes.push(b)
    }
  }
  return { layers, single: single && groups <= 1 && (!groups || !boxes.length) }
}
// Display surfaces and WebCodecs still receive an ordinary frame. Round
// once on transfer, not once per draw call. Offline players on older
// browsers retain their existing Canvas2D preview.
function drawFrame(c: CanvasRenderingContext2D, p: Project, t: number, o: RenderOptions) {
  const video = o.video
  const cpu = cpuRaster() || !!p.pixel || isFloat(c)
  const { width, height } = c.canvas
  const need = needsFloat(p, t, o.layerOnly, o.draft)
  const plan = video && need ? compositePlan(p, t) : undefined
  if (isFloat(c) || !need || (!window.lilt && !floatAvailable()) || (!cpu && plan?.single)) {
    video?.route(cpu ? 'cpu' : 'gpu', plan?.layers ?? [])
    drawLayers(c, p, t, o)
    return
  }
  if (video?.fast && !cpu) {
    const buf = (fastBoard ??= canvas(width, height))
    sizeCanvas(buf, width, height)
    const float = buf.getContext('2d', {
      willReadFrequently: false,
      colorType: 'float16',
    } as CanvasRenderingContext2DSettings)
    if (float && (float.getContextAttributes() as { colorType?: string }).colorType === 'float16') {
      drawLayers(float, p, t, o)
      c.save()
      c.resetTransform()
      c.globalCompositeOperation = 'copy'
      c.drawImage(buf, 0, 0)
      c.restore()
      video.route('gpuFloat', plan?.layers ?? [])
      return
    }
  }
  if (
    !p.pixel &&
    !o.layerOnly &&
    !o.ink &&
    !o.onion &&
    !o.draft &&
    !o.bitmap &&
    o.clear !== false &&
    !p.layers.some((l) => l.live?.panel)
  ) {
    const view: Matrix = o.view ?? [width / p.width, 0, 0, height / p.height, 0, 0]
    const washes = localWashes(p, t, view, width, height)
    if (washes) {
      video?.route(cpu ? 'cpu' : 'hybrid', plan?.layers ?? [])
      drawLayers(c, p, t, o, washes)
      return
    }
  }
  video?.route('cpu', plan?.layers ?? [])
  const board = (work ??= canvas(width, height))
  sizeCanvas(board, width, height)
  const g = floatContext(board)
  if (o.clear === false) {
    g.clearRect(0, 0, width, height)
    g.drawImage(c.canvas, 0, 0)
  }
  drawLayers(g, p, t, o)
  c.save()
  c.resetTransform()
  c.globalCompositeOperation = 'copy'
  c.drawImage(board, 0, 0)
  c.restore()
}
/** Pixel scenes compose at the project resolution, never at the display or export scale. */
export function nativePixels(p: Project, t: number, o: RenderOptions = {}, target?: HTMLCanvasElement) {
  ;({ p, t } = evaluate(p, t))
  const board = target ?? (scratch ??= canvas(1, 1))
  if (board.width !== p.width) board.width = p.width
  if (board.height !== p.height) board.height = p.height
  const ctx = board.getContext('2d', { willReadFrequently: true })!
  const plain =
    !!o.shown ||
    supportsScreenEffects(p) ||
    !!o.ink ||
    !!o.draft ||
    p.layers.some(
      (l) =>
        (o.layerOnly ? o.layerOnly === l.id : l.visible) &&
        (l.live?.panel ||
          l.live?.media ||
          finishes.has(l) ||
          looks.has(l) ||
          grids.has(l) ||
          l.blend !== 'source-over' ||
          activeCell(l, t).paths.length > 0 ||
          l.pins.some((q) => q.kind === 'blink' && q.enabled)),
    )
  if (plain)
    drawFrame(ctx, p, t, {
      video: o.video,
      selected: o.selected,
      shown: o.shown,
      bitmap: o.bitmap,
      layerOnly: o.layerOnly,
      ink: o.ink,
      draft: o.draft,
      background: null,
    })
  const data = plain ? ctx.getImageData(0, 0, p.width, p.height) : ctx.createImageData(p.width, p.height)
  snapPixels(p, t, o, new Uint32Array(data.data.buffer), plain)
  ctx.putImageData(data, 0, 0)
  return board
}
type PendingView = { playing?: boolean; next?: () => void }
const pendingViews = new WeakMap<HTMLCanvasElement, PendingView>()
// Interactive views may wait for a decoder. Exports never take this path:
// every sink must await its precise frame or report a missing source.
export function displayFrame(
  c: CanvasRenderingContext2D,
  p: Project,
  t: number,
  o: RenderOptions = {},
  after?: () => void,
) {
  const current = pendingViews.get(c.canvas)
  if (current && current.playing === !!o.playback) {
    // Decode at most one sample per view. With slow video the display
    // still advances, while a rapid scrub keeps only the last request.
    current.next = () => displayFrame(c, p, t, o, after)
    return
  }
  const f = evaluate(p, t)
  const pending = pendingMaterial(f.p)
  if (!pending) {
    pendingViews.delete(c.canvas)
    renderView(c, f.p, f.t, o)
    after?.()
    return
  }
  const token: PendingView = { playing: !!o.playback }
  pendingViews.set(c.canvas, token)
  void pending
    .then(() => {
      if (pendingViews.get(c.canvas) === token && (!token.next || token.playing)) {
        renderView(c, f.p, f.t, o)
        after?.()
      }
    })
    .catch((e) => {
      if (pendingViews.get(c.canvas) !== token) return
      c.save()
      c.resetTransform()
      c.fillStyle = '#221e28'
      c.fillRect(0, 0, c.canvas.width, c.canvas.height)
      c.fillStyle = '#ffb599'
      c.font = '18px "Microsoft YaHei UI"'
      c.fillText('素材读取失败：' + e.message, 12, 34, Math.max(1, c.canvas.width - 24))
      c.restore()
    })
    .finally(() => {
      if (pendingViews.get(c.canvas) !== token) return
      pendingViews.delete(c.canvas)
      token.next?.()
    })
}
// A viewport is a crop of the finished frame, not a new edge for the
// filters. Keep the original pixel grid, including a fractional pan.
// Tiled encoders provide their own guards and call render() directly.
export function renderView(c: CanvasRenderingContext2D, p: Project, t: number, o: RenderOptions = {}) {
  ;({ p, t } = evaluate(p, t))
  const m = o.view
  if (p.pixel || !m || m[1] || m[2] || m[0] <= 0 || m[3] <= 0 || !supportsScreenEffects(p))
    return render(c, p, t, o)
  const { width, height } = c.canvas
  const cw = m[0] * p.width,
    ch = m[3] * p.height
  const single = o.layerOnly ? p.layers.find((l) => l.id === o.layerOnly) : undefined
  const radial = single ? layerFilters.get(single)?.some((f) => f.type === 'zoom') : fullPlane(p)
  const guard = radial
    ? Infinity
    : single
      ? extent(layerFilters.get(single), m[0], m[3]) +
        Math.ceil(4 * (looks.get(single)?.blur ?? 0) * Math.sqrt(m[0] * m[3]))
      : blurBleed(p, cw, ch)
  if (!guard) return render(c, p, t, o)
  const x0 = Math.max(Math.floor(m[4]), -guard),
    y0 = Math.max(Math.floor(m[5]), -guard)
  const x1 = Math.min(Math.ceil(m[4] + cw), width + guard),
    y1 = Math.min(Math.ceil(m[5] + ch), height + guard)
  const w = x1 - x0,
    h = y1 - y0
  if (x0 === 0 && y0 === 0 && w === width && h === height) return render(c, p, t, o)
  if (w > 0 && h > 0) verifyPlane(w, h, 1)
  const tile = w > 0 && h > 0 ? canvas(w, h) : undefined
  try {
    if (tile)
      render(tile.getContext('2d')!, p, t, {
        ...o,
        clear: true,
        view: [m[0], 0, 0, m[3], m[4] - x0, m[5] - y0],
      })
    c.save()
    c.resetTransform()
    if (o.clear !== false) c.clearRect(0, 0, width, height)
    if (tile) c.drawImage(tile, x0, y0)
    c.restore()
  } finally {
    if (tile) tile.width = tile.height = 1
  }
}
export function render(c: CanvasRenderingContext2D, p: Project, t: number, o: RenderOptions = {}) {
  ;({ p, t } = evaluate(p, t))
  if (!p.pixel) {
    drawFrame(c, p, t, o)
    return
  }
  const w = c.canvas.width,
    h = c.canvas.height
  c.save()
  c.resetTransform()
  if (o.clear !== false) c.clearRect(0, 0, w, h)
  const m: Matrix = o.view ?? [w / p.width, 0, 0, h / p.height, 0, 0]
  c.setTransform(...m)
  c.imageSmoothingEnabled = false
  const bg = gradedBackground(p, o.background)
  if (bg) {
    c.fillStyle = paletteBackground(p.pixel, bg)
    c.fillRect(0, 0, p.width, p.height)
  }
  c.drawImage(nativePixels(p, t, o), 0, 0)
  // Onion skins are a viewport guide only. Never blend them into a cel or export.
  if (o.onion && o.selected) {
    const l = p.layers.find((l) => l.id === o.selected)
    if (l) {
      const i = l.cells.indexOf(activeCell(l, t))
      for (const dir of [-1, 1]) {
        const other =
          l.cells[i + dir] ??
          (p.loop && l.cells.length > 1 ? (dir < 0 ? l.cells.at(-1) : l.cells[0]) : undefined)
        const at = other?.t ?? t + dir
        if (at < 0 || at >= p.frames) continue
        const ghost = nativePixels(p, at, { layerOnly: l.id })
        const g = ghost.getContext('2d')!
        g.save()
        g.globalCompositeOperation = 'source-in'
        g.fillStyle = dir < 0 ? '#ff8680' : '#6ee6ff'
        g.fillRect(0, 0, p.width, p.height)
        g.restore()
        c.globalAlpha = 0.32
        c.drawImage(ghost, 0, 0)
      }
    }
  }
  c.restore()
}
// Release large temporary surfaces when the user finishes a master render.
export function releaseRenderSurfaces() {
  for (const buf of [...pads, ...floatPads, ...cpuPads, work, fastBoard, scratch]) {
    if (buf && buf.width * buf.height > 4096 * 2160) buf.width = buf.height = 1
  }
  releaseGPU()
  releaseQuad()
}
export function snapshot(
  p: Project,
  t: number,
  max: number,
  layerOnly?: string,
  region?: number[],
  ink?: InkFilter,
) {
  if (region && (region.length !== 4 || !region.every(Number.isFinite) || region[2] <= 0 || region[3] <= 0))
    throw Error('区域需为 x,y,宽,高')
  const [x, y, w, h] = region ?? [0, 0, p.width, p.height]
  const k = region ? max / Math.max(w, h) : Math.min(1, max / Math.max(w, h))
  const out = canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)))
  const sx = out.width / w,
    sy = out.height / h
  renderView(out.getContext('2d')!, p, t, {
    view: [sx, 0, 0, sy, -x * sx, -y * sy],
    layerOnly,
    ink,
    background: layerOnly ? null : undefined,
  })
  return out
}
