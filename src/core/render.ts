import { activeCell, clamp, type Project, type Layer, type Pin, type Shape } from './model'
import { type Matrix, mul, value, fields, transform } from './motion'
import { composite, cpuRaster, sizeCanvas } from './deform'
import { faint, floatAvailable, floatContext, isFloat, needsFloat, translucent } from './precision'
import { getImage, imageCrop, canvas } from './images'
import { paint, canvasPath, curve, deviceBox } from './art'
import { blinkColors, gradeImage, finishes, gradedBackground, type RimGroup } from './ink/grade'
import { renderRim } from './ink/rim'
import { outline } from './ink/outline'
import { liveArt, liveBackdrop } from './ink/live-art'
import { localWashes, paintWash, type Washes } from './ink/wash'
import { localPaths } from './morph'
import { snapPixels, type PixelOptions, paletteBackground } from './pixel'
import { evaluate } from './production/evaluate'
import { looks } from './production/look'
import { grids, drawSkin } from './production/rigmesh'
import { point } from './motion'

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
) {
  c.save()
  c.setTransform(...m)
  const crop = looks.get(l)?.crop
  if (crop && !(beforeCrop && l.live?.clipKeys?.length)) c.clip(curve(crop))
  c.imageSmoothingEnabled = !p.pixel && !l.pixel
  c.imageSmoothingQuality = 'high'
  const cel = activeCell(l, t)
  const fx = looks.get(l)
  if (l.image && pass !== 'contour') {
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
  const width = fx?.lineScale === undefined ? undefined : scale * fx.lineScale
  const high = isFloat(c)
  const areas = washes?.get(l)
  const useTiles =
    !high && !areas && playback && !l.pixel && !p.pixel && width === undefined && pass === 'normal'
  const paths = localPaths(l, p, t, cel)
  const start = useTiles && backdrop !== undefined ? liveBackdrop(c, paths, m, backdrop) : 0
  for (let i = start; i < paths.length; i++) {
    const shape = paths[i]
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
  if (pass !== 'contour')
    for (const pin of l.pins)
      if (pin.kind === 'blink' && pin.enabled) blink(c, pin, value(pin.close, t, p), p, l)
  c.restore()
}

export type RasterPath = 'cpu' | 'gpu' | 'hybrid' | 'gpuFloat'
export type RenderOptions = PixelOptions & {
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
function drawLayers(
  c: CanvasRenderingContext2D,
  p: Project,
  t: number,
  o: RenderOptions = {},
  washes?: Washes,
) {
  const { canvas } = c
  const high = isFloat(c)
  const surface = (i: number, w: number, h: number) => pad(i, w, h, high)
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
            (l.image || l.pins.length || activeCell(l, t).paths.length || looks.has(l) || finishes.has(l)),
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
  ) => {
    const selected = l.id === o.selected
    const draft = selected ? o.draft : undefined
    const target = dest.canvas
    const density = plane === view ? ratio : Math.sqrt(Math.abs(plane[0] * plane[3] - plane[1] * plane[2]))
    const draw = (time: number, opacity: number, ghost = false) => {
      const m = mul(plane, transform(l, p, time))
      if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-17) return
      const alpha = clamp(value(l.opacity, time, p) / 100, 0, 1) * opacity
      if (alpha === 0) return
      const style = looks.get(l)
      dest.save()
      const cuts = beforeCrop ? finishes.get(l)?.staticCuts : finishes.get(l)?.cuts
      if (cuts?.length) {
        dest.setTransform(...plane)
        for (const d of cuts) dest.clip(curve(d))
        dest.resetTransform()
      }
      const mattes = style?.masks?.filter((mask) => {
        if (mask.inverted || style?.blur) return true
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
      const isolate = !!(style?.inks?.length || mattes?.length || blur)
      const ctx = isolate ? surface(level, target.width, target.height) : dest
      dest.globalAlpha = alpha
      dest.globalCompositeOperation = asMask ? 'source-over' : l.blend
      const moves = fields(l, p, time)
      const stroke = ghost ? undefined : draft
      const content = (ctx: CanvasRenderingContext2D, mat: Matrix) =>
        drawContent(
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
          first === l && ctx === c && !l.image && !l.pins.length && !style && !finishes.has(l) && !grids.has(l)
            ? (bg ?? '')
            : undefined,
          ctx === c && pass === 'normal' && !asMask ? washes : undefined,
          beforeCrop,
        )
      if (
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
          drawLayer(source, matte, level + 2, 'normal', true, plane)
          ctx.globalCompositeOperation = mask.inverted ? 'destination-out' : 'destination-in'
          ctx.drawImage(matte.canvas, 0, 0)
        }
        ctx.restore()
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
          (l, dest, plane, casting) => drawLayer(l, dest, 3, 'normal', true, plane, casting),
          !!(o.draft || o.bitmap),
        )
  }
  for (const l of p.layers) {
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
            for (const member of group.layers) drawLayer(member, union, 3, 'normal', true)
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
    const limbs = p.layers.filter((v) => v.visible && joint.layers.includes(v.id) && value(v.opacity, t, p) > 0)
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
          if (!part.visible) continue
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
  if (!p.pixel && !o.layerOnly && !o.onion && !o.draft && !o.bitmap && o.clear !== false) {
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
    !!o.draft ||
    p.layers.some(
      (l) =>
        (o.layerOnly ? o.layerOnly === l.id : l.visible) &&
        (finishes.has(l) ||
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
      bitmap: o.bitmap,
      layerOnly: o.layerOnly,
      draft: o.draft,
      background: null,
    })
  const data = plain ? ctx.getImageData(0, 0, p.width, p.height) : ctx.createImageData(p.width, p.height)
  snapPixels(p, t, o, new Uint32Array(data.data.buffer), plain)
  ctx.putImageData(data, 0, 0)
  return board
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
export function snapshot(p: Project, t: number, max: number, layerOnly?: string, region?: number[]) {
  if (region && (region.length !== 4 || !region.every(Number.isFinite) || region[2] <= 0 || region[3] <= 0))
    throw Error('区域需为 x,y,宽,高')
  const [x, y, w, h] = region ?? [0, 0, p.width, p.height]
  const k = region ? max / Math.max(w, h) : Math.min(1, max / Math.max(w, h))
  const out = canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)))
  const sx = out.width / w,
    sy = out.height / h
  render(out.getContext('2d')!, p, t, {
    view: [sx, 0, 0, sy, -x * sx, -y * sy],
    layerOnly,
    background: layerOnly ? null : undefined,
  })
  return out
}
