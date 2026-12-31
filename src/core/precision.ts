import { activeCell, type Project, type Shape } from './model'
import { value } from './motion'
import { panelFrames, panelScene } from './production/panel-state'

// A GPU Canvas2D may advertise float16 but still quantise each blend in
// the driver. Keep mixing in the software rasteriser; the finished frame
// can still go straight to a hardware encoder.
const settings = { willReadFrequently: true, colorType: 'float16' } as CanvasRenderingContext2DSettings
const read = { pixelFormat: 'rgba-float16' } as const
const failure = '当前画布不支持浮点合成与 16 位读回，无法可靠导出。请使用新版绘动桌面端。'
let supported: boolean | undefined
export function isFloat(c: CanvasRenderingContext2D) {
  const attrs = c.getContextAttributes?.() as
    | (CanvasRenderingContext2DSettings & { colorType?: string })
    | undefined
  return attrs?.colorType === 'float16' && !!attrs.willReadFrequently
}
function probe() {
  const board = document.createElement('canvas')
  board.width = board.height = 1
  const c = board.getContext('2d', settings)
  if (!c || !isFloat(c)) return false
  c.globalAlpha = 0.5
  c.fillRect(0, 0, 1, 1)
  const data = c.getImageData(0, 0, 1, 1, read).data
  // Requesting a Float16Array alone also works on an 8-bit canvas.
  return data.BYTES_PER_ELEMENT === 2 && data[3] === 0.5
}
export function floatAvailable() {
  if (supported === undefined) {
    try {
      supported = probe()
    } catch {
      // Some older browsers reject the settings instead of ignoring them.
      supported = false
    }
  }
  return supported
}
export function floatContext(board: HTMLCanvasElement) {
  if (!floatAvailable()) throw Error(failure)
  const c = board.getContext('2d', settings)
  if (!c || !isFloat(c)) throw Error(failure)
  return c
}
export function readPixels(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  high: boolean,
) {
  const { data } = c.getImageData(x, y, w, h, high ? read : {})
  if (high && (data.BYTES_PER_ELEMENT !== 2 || !isFloat(c))) throw Error(failure)
  if (c.isContextLost()) throw Error('画布已失效，无法读取画面；请减少同时渲染的镜头数')
  return data
}

export function pigmentAlpha(color: string) {
  if (color.length === 9) return parseInt(color.slice(7), 16) / 255
  if (color.length === 5) return parseInt(color[4], 16) / 15
  return 1
}
// Unlike legacy CSS rgba(), color(srgb …) does not round the alpha to
// a byte when Chromium parses a colour stop.
export function pigment(color: string, alpha = 1) {
  if (alpha === 1) return color
  const short = color.length <= 5
  const part = (i: number) =>
    short ? parseInt(color[i + 1], 16) / 15 : parseInt(color.slice(2 * i + 1, 2 * i + 3), 16) / 255
  return 'color(srgb ' + part(0) + ' ' + part(1) + ' ' + part(2) + ' / ' + alpha * pigmentAlpha(color) + ')'
}
export function translucent(s: Shape) {
  return !!(
    s.blend ||
    (s.alpha ?? 1) < 1 ||
    (s.fill && ((s.fillAlpha ?? 1) < 1 || pigmentAlpha(s.fill) < 1)) ||
    (s.stroke && ((s.strokeAlpha ?? 1) < 1 || pigmentAlpha(s.stroke) < 1)) ||
    s.strokeGradient?.stops.some(([, c, a]) => (a ?? 1) < 1 || pigmentAlpha(c) < 1) ||
    (s.gradient &&
      ((s.fillAlpha ?? 1) < 1 ||
        s.gradient.stops.some(([, color, a]) => (a ?? 1) < 1 || pigmentAlpha(color) < 1)))
  )
}
// Test the evaluated frame, including baked strokes, parts and shots,
// not program source text. Opaque vector animation keeps its fast path.
export function needsFloat(p: Project, t: number, only?: string, draft?: Shape): boolean {
  if (draft && translucent(draft)) return true
  return p.layers.some((l) => {
    if (only ? only !== l.id : !l.visible) return false
    const opacity = value(l.opacity, t, p)
    if (opacity <= 0) return false
    if (l.blend !== 'source-over' || opacity < 100) return true
    if (l.live?.panel) {
      const pane = panelFrames.get(l)
      if (pane) {
        const scene = panelScene(pane)
        if (needsFloat(scene.p, scene.t)) return true
      }
    }
    if (l.morph && l.morph !== 'hold') return l.cells.some((c) => c.paths.some(translucent))
    return activeCell(l, t).paths.some(translucent)
  })
}

export function faint(s: Shape) {
  if (s.erase || s.sprite) return false
  const a = s.alpha ?? 1
  const fill = a * (s.fillAlpha ?? 1)
  return (
    (!s.fill || fill * pigmentAlpha(s.fill) <= 0.1) &&
    (!s.stroke || a * (s.strokeAlpha ?? 1) * pigmentAlpha(s.stroke) <= 0.1) &&
    (!s.strokeGradient ||
      s.strokeGradient.stops.every(
        ([, c, b]) => a * (s.strokeAlpha ?? 1) * (b ?? 1) * pigmentAlpha(c) <= 0.1,
      )) &&
    (!s.gradient ||
      s.gradient.stops.every(([, color, alpha]) => fill * (alpha ?? 1) * pigmentAlpha(color) <= 0.1))
  )
}
