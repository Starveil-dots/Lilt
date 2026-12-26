import svgpath from 'svgpath'
import {
  blank,
  layer,
  clamp,
  projectSpec,
  type Shape,
  type Gradient,
  type Project,
  type Layer,
  uid,
  blendModes,
} from './model'
import { ellipse, rect } from './art'
import { type Matrix, mul, point } from './motion'
import { canvas, hexByte, prepare } from './images'

type Style = Record<string, string>
const supported = [
  'opacity',
  'stroke',
  'fill',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'fill-rule',
  'fill-opacity',
  'stroke-opacity',
  'visibility',
  'display',
  'color',
  'mix-blend-mode',
]
const ignored = ['title', 'desc', 'metadata', 'defs', 'namedview']
const attrs = (el: Element, inherited: Style) => {
  const style = { ...inherited, opacity: '1', 'mix-blend-mode': 'normal' } as Style
  for (const a of supported) if (el.hasAttribute(a)) style[a] = el.getAttribute(a)!
  for (const part of (el.getAttribute('style') || '').split(';')) {
    const [key, v] = part.split(':').map((a) => a.trim())
    if (supported.includes(key) && v) style[key] = v
  }
  return style
}
function matrix(el: Element, m: Matrix) {
  const str = el.getAttribute('transform')
  if (!str) return m
  const points = svgpath('M0 0 L1 0 L0 1').transform(str).abs().toString()
  const seg = svgpath(points).segments
  const [a, b, c] = seg.map((s) => [Number(s[1]), Number(s[2])])
  return mul(m, [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1], a[0], a[1]])
}
function numeric(a: string | null, fallback = 0) {
  if (a == null || a === '') return fallback
  const n = Number(a.replace(/px$/, ''))
  if (!Number.isFinite(n)) throw Error('SVG 长度请使用数值或 px：' + a.slice(0, 28))
  return n
}
function dOf(el: Element) {
  const n = (k: string, f = 0) => numeric(el.getAttribute(k), f)
  switch (el.localName) {
    case 'path':
      return el.getAttribute('d') ?? ''
    case 'circle':
      return ellipse(n('cx'), n('cy'), n('r'), n('r'))
    case 'ellipse':
      return ellipse(n('cx'), n('cy'), n('rx'), n('ry'))
    case 'rect': {
      const x = n('x'),
        y = n('y'),
        w = n('width'),
        h = n('height')
      const a = Math.min(n('rx', n('ry')), w / 2),
        b = Math.min(n('ry', n('rx')), h / 2)
      if (!a || !b) return rect(x, y, w, h)
      const arc = `A${a} ${b} 0 0 1 `
      return `M${x + a} ${y}H${x + w - a}${arc}${x + w} ${y + b}V${y + h - b}${arc}${x + w - a} ${y + h}H${x + a}${arc}${x} ${y + h - b}V${y + b}${arc}${x + a} ${y}Z`
    }
    case 'line':
      return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`
    case 'polyline':
    case 'polygon':
      return 'M' + el.getAttribute('points') + (el.localName === 'polygon' ? 'Z' : '')
    default:
      throw Error('SVG 暂不支持 <' + el.localName + '>，请先将文字和特效转为普通路径')
  }
}
function toColor(c: CanvasRenderingContext2D, color: string, opacity: number) {
  if (color === 'none') return
  if (opacity === 1 && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return color
  if (!CSS.supports('color', color)) throw Error('SVG 只支持纯色填充和描边。请将渐变或图案转换为路径。')
  c.clearRect(0, 0, 1, 1)
  c.fillStyle = color
  c.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data
  const alpha = clamp(Math.round(a * opacity), 0, 255)
  return '#' + hexByte(r) + hexByte(g) + hexByte(b) + (alpha === 255 ? '' : hexByte(alpha))
}
function gradient(el: Element, style: Style, m: Matrix, c: CanvasRenderingContext2D): Gradient | undefined {
  const id = /^url\(#([\w.-]+)\)$/.exec(style.fill)?.[1]
  if (!id) return
  const gr = el.ownerDocument.getElementById(id)
  if (
    !gr ||
    !['linearGradient', 'radialGradient'].includes(gr.localName) ||
    gr.getAttribute('gradientUnits') !== 'userSpaceOnUse' ||
    gr.hasAttribute('gradientTransform')
  )
    throw Error('可编辑渐变需使用 userSpaceOnUse 绝对坐标')
  const read = (key: string) => numeric(gr.getAttribute(key))
  const pos = (x: number, y: number): [number, number] => {
    const a = point(m, x, y)
    return [a.x, a.y]
  }
  const list: Gradient['stops'] = [...gr.querySelectorAll('stop')].map((stop) => {
    const offset = stop.getAttribute('offset') ?? '0'
    const t = offset.endsWith('%') ? Number(offset.slice(0, -1)) / 100 : Number(offset)
    const src = stop.getAttribute('stop-color') ?? '#000'
    return [
      t,
      toColor(c, src, numeric(stop.getAttribute('stop-opacity'), 1) * numeric(style['fill-opacity'], 1))!,
    ]
  })
  if (gr.localName === 'radialGradient')
    return {
      kind: 'radial',
      from: pos(read('cx'), read('cy')),
      to: pos(read('cx') + read('r'), read('cy')),
      stops: list,
    }
  return { kind: 'linear', from: pos(read('x1'), read('y1')), to: pos(read('x2'), read('y2')), stops: list }
}
function geometry(el: Element, m: Matrix, style: Style, ctx: CanvasRenderingContext2D, alpha: number) {
  const d = dOf(el)
  if (!d) return
  const path = svgpath(d)
  if (path.err) throw Error('SVG 路径错误：' + path.err)
  const color = (k: 'fill' | 'stroke') =>
    toColor(ctx, style[k] === 'currentColor' ? style.color : style[k], numeric(style[k + '-opacity'], 1))
  const grad = gradient(el, style, m, ctx)
  const fill = grad ? grad.stops[0][1] : color('fill'),
    stroke = color('stroke')
  if (!fill && !stroke) return
  const width = numeric(style['stroke-width'], 1) * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
  const shape: Shape = {
    d: path.matrix(m).toString(),
    fill,
    gradient: grad,
    stroke: width ? stroke : undefined,
    width: stroke && width ? width : undefined,
    alpha,
    cap:
      style['stroke-linecap'] === 'square' ? 'square' : style['stroke-linecap'] === 'round' ? 'round' : 'butt',
    join:
      style['stroke-linejoin'] === 'round' ? 'round' : style['stroke-linejoin'] === 'bevel' ? 'bevel' : 'miter',
    rule: style['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
  }
  return shape
}
/** Read an inert XML tree. Only numeric geometry and validated local pixels are retained. */
export async function importSvg(text: string, name: string): Promise<Project> {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error('请导出不含 DTD 或外部样式的普通 SVG')
  const xml = new DOMParser().parseFromString(text, 'image/svg+xml')
  const root = xml.documentElement
  if (root.localName !== 'svg' || xml.querySelector('parsererror')) throw Error('无法解析 SVG 文件')
  if (
    xml.querySelector('script,style,foreignObject,filter,clipPath,mask,pattern,[filter],[mask],[clip-path],use')
  )
    throw Error('请先将 SVG 样式、文字、克隆或蒙版转为普通路径')
  const view = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[,\s]+/)
    .map(Number)
  if (view && (view.length !== 4 || !view.every(Number.isFinite))) throw Error('SVG viewBox 格式错误')
  const [ox, oy, w, h] = view ?? [
    0,
    0,
    numeric(root.getAttribute('width'), 512),
    numeric(root.getAttribute('height'), 512),
  ]
  if (!(w > 0 && h > 0)) throw Error('SVG 画布尺寸必须大于零')
  const p = blank(name, Math.ceil(w), Math.ceil(h))
  p.layers = []
  const ctx = canvas(1, 1).getContext('2d', { willReadFrequently: true })!
  const base = attrs(root, { stroke: 'none', fill: '#000000', color: '#000000' })
  const matrix0 = matrix(root, [1, 0, 0, 1, -ox, -oy])
  function walk(el: Element, l: Layer, parent: Matrix, inherit: Style, opacity: number, top = false) {
    if (ignored.includes(el.localName)) return
    const style = attrs(el, inherit)
    if (style.display === 'none' || style.visibility === 'hidden') return
    const m = matrix(el, parent),
      alpha = clamp(opacity * numeric(style.opacity, 1), 0, 1)
    if (top) {
      const mode = style['mix-blend-mode']
      l.opacity.base = alpha * 100
      l.blend = mode === 'plus-lighter' ? 'lighter' : (blendModes.find((b) => b === mode) ?? 'source-over')
    }
    if (el.localName === 'g') {
      for (const child of el.children) walk(child, l, m, style, top ? 1 : alpha)
    } else if (el.localName === 'image') {
      const src = el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? ''
      if (
        !top ||
        !/^data:image\/(png|jpeg|webp|avif);base64,/.test(src) ||
        m[1] !== 0 ||
        m[2] !== 0 ||
        m[0] <= 0 ||
        m[3] <= 0
      )
        throw Error('只支持顶层内嵌位图，不加载外部素材')
      const id = uid(),
        a = point(m, numeric(el.getAttribute('x')), numeric(el.getAttribute('y')))
      p.assets[id] = src
      l.image = {
        asset: id,
        x: a.x,
        y: a.y,
        w: numeric(el.getAttribute('width')) * m[0],
        h: numeric(el.getAttribute('height')) * m[3],
        cols: 1,
        rows: 1,
      }
    } else {
      const shape = geometry(el, m, style, ctx, top ? 1 : alpha)
      if (shape) l.cells[0].paths.push(shape)
    }
  }
  let collection: Layer | undefined
  for (const el of root.children) {
    if (ignored.includes(el.localName)) continue
    const label = el.getAttribute('aria-label') || el.getAttribute('id')
    const separate = el.localName === 'g' || el.localName === 'image' || !!label
    if (separate || !collection) {
      collection = layer(label || name + ' ' + (p.layers.length + 1), p.width, p.height)
      p.layers.push(collection)
    }
    walk(el, collection, matrix0, base, numeric(base.opacity, 1), separate)
    if (separate) collection = undefined
  }
  p.layers = p.layers.filter((l) => l.image || l.cells[0].paths.length)
  if (!p.layers.length) throw Error('SVG 中没有可编辑的路径')
  return prepare(projectSpec.parse(p))
}
