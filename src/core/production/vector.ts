import svgpath from 'svgpath'
import { type Project, type Layer, type Shape, clamp } from '../model'
import { transform, value } from '../motion'
import { localPaths } from '../morph'
import { looks, type Look } from './look'
import { hexByte } from '../images'
import { panelFrames, panelScene, includedLayer, type PanelFrame } from './panel-state'
import { gradedBackground } from '../ink/grade'
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function svgShape(s: Shape, id: string) {
  let defs = '',
    fill = s.fill ?? 'none'
  let stroke = s.stroke ?? 'none'
  function shade(gradient: NonNullable<Shape['gradient']>, id: string) {
    const {
      kind,
      from: [x, y],
      to: [a, b],
      stops,
    } = gradient
    const tag = kind + 'Gradient',
      pos =
        kind === 'linear'
          ? `x1="${x}" y1="${y}" x2="${a}" y2="${b}"`
          : `cx="${x}" cy="${y}" r="${Math.hypot(a - x, b - y)}"`
    const colors = stops
      .slice()
      .sort((l, r) => l[0] - r[0])
      .map(
        ([at, c, a]) =>
          `<stop offset="${at}" stop-color="${c}"${a === undefined ? '' : ' stop-opacity="' + a + '"'} />`,
      )
      .join('')
    defs += `<defs><${tag} id="${id}" gradientUnits="userSpaceOnUse" ${pos}>${colors}</${tag}></defs>`
    return 'url(#' + id + ')'
  }
  if (s.gradient) fill = shade(s.gradient, id)
  if (s.strokeGradient && s.stroke) stroke = shade(s.strokeGradient, id + '-stroke')
  const dash = s.dash?.length
    ? ' stroke-dasharray="' + s.dash.join(' ') + '" stroke-dashoffset="' + (s.dashOffset ?? 0) + '"'
    : ''
  const miter = s.join === 'miter' ? ' stroke-miterlimit="' + (s.miterLimit ?? 10) + '"' : ''
  const blend = s.blend ? ' style="mix-blend-mode:' + s.blend + '"' : ''
  const alpha = s.alpha ?? 1
  return `${defs}<path${blend} d="${esc(s.d)}" fill="${fill}" stroke="${stroke}"${dash}${miter} stroke-width="${s.width ?? 1}" fill-opacity="${alpha * (s.fillAlpha ?? 1)}" stroke-opacity="${alpha * (s.strokeAlpha ?? 1)}" fill-rule="${s.rule ?? 'nonzero'}" stroke-linecap="${s.cap ?? 'round'}" stroke-linejoin="${s.join ?? 'round'}"/>`
}
function expand(c: string) {
  const raw = c.slice(1)
  return raw.length <= 4 ? [...raw].map((ch) => ch + ch).join('') : raw
}
function colour(c: string, inks: Look['inks'], solid?: string) {
  if (!inks?.length && !solid) return c
  const hex = expand(c),
    alpha = hex.slice(6)
  if (solid) return solid + alpha
  const channels = (s: string) => [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16))
  const rgb = channels(hex)
  for (const ink of inks ?? []) {
    const source = expand(ink.color),
      strength = ink.amount * (source.length === 8 ? parseInt(source.slice(6), 16) / 255 : 1)
    const tone = channels(source)
    for (let i = 0; i < 3; i++) rgb[i] += strength * (tone[i] - rgb[i])
  }
  return '#' + rgb.map((v) => hexByte(Math.round(v))).join('') + alpha
}
import { selectInk } from '../ink/trace'
function draw(
  l: Layer,
  p: Project,
  t: number,
  key: string,
  mode: 'normal' | 'contour' | 'joined' | 'white' | 'black' = 'normal',
  part?: string,
) {
  const fx = looks.get(l),
    joint = fx?.joint
  const fixed = mode === 'contour' ? (fx?.lineScale ?? joint?.zoom) : fx?.lineScale
  const m = transform(l, p, t)
  const pos = ([x, y]: [number, number]): [number, number] => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ]
  const tone = (c: string) =>
    colour(c, fx?.inks, mode === 'white' ? '#ffffff' : mode === 'black' ? '#000000' : undefined)
  const content = selectInk(l, localPaths(l, p, t), part ? { layer: l.id, part, mode: 'only' } : undefined)
    .map((raw, i) => {
      const border = raw.fill || raw.gradient
      if (mode === 'contour' && (!border || !joint)) return ''
      const s: Shape =
        mode === 'contour'
          ? { d: raw.d, stroke: joint!.stroke, width: joint!.width * 2 }
          : mode === 'joined' && border
            ? { ...raw, stroke: undefined }
            : raw
      let entry = svgShape(
        {
          ...s,
          d:
            fixed === undefined
              ? s.d
              : svgpath(s.matrix ? svgpath(s.d).matrix(s.matrix).toString() : s.d)
                  .matrix(m)
                  .toString(),
          width: fixed !== undefined ? (s.width ?? 1) * fixed : s.width,
          stroke: s.stroke ? tone(s.stroke) : undefined,
          strokeGradient: s.strokeGradient
            ? {
                ...s.strokeGradient,
                from: fixed === undefined ? s.strokeGradient.from : pos(s.strokeGradient.from),
                to: fixed === undefined ? s.strokeGradient.to : pos(s.strokeGradient.to),
                stops: s.strokeGradient.stops.map(([n, c, ...rest]) => [n, tone(c), ...rest]),
              }
            : undefined,
          dash: fixed === undefined ? s.dash : s.dash?.map((n) => n * fixed),
          dashOffset: (s.dashOffset ?? 0) * (fixed ?? 1),
          fill: s.fill ? tone(s.fill) : undefined,
          gradient: s.gradient
            ? {
                ...s.gradient,
                from: fixed === undefined ? s.gradient.from : pos(s.gradient.from),
                to: fixed === undefined ? s.gradient.to : pos(s.gradient.to),
                stops: s.gradient.stops.map(([n, c, ...rest]) => [n, tone(c), ...rest]),
              }
            : undefined,
        },
        key + '-' + i,
      )
      if (s.matrix && fixed === undefined)
        entry = '<g transform="matrix(' + s.matrix.join(' ') + ')">' + entry + '</g>'
      const clip = [
        ...(s.clips ?? []),
        ...(s.clip ? (typeof s.clip === 'string' ? [s.clip] : s.clip) : []).map((d) => ({
          d,
          rule: 'nonzero',
          matrix: s.matrix,
        })),
        ...(fx?.crop ? [{ d: fx.crop, rule: 'nonzero', matrix: undefined }] : []),
      ]
      for (const [j, c] of clip.entries()) {
        const base = c.matrix ? svgpath(c.d).matrix(c.matrix).toString() : c.d
        const d = fixed === undefined ? base : svgpath(base).matrix(m).toString()
        const id = 'cut-' + key + '-' + i + '-' + j
        entry =
          '<defs><clipPath id="' +
          id +
          '"><path d="' +
          esc(d) +
          '" clip-rule="' +
          (c.rule ?? 'nonzero') +
          '"/></clipPath></defs><g clip-path="url(#' +
          id +
          ')">' +
          entry +
          '</g>'
      }
      return entry
    })
    .join('\n')
  return `<g transform="matrix(${fixed === undefined ? m.join(' ') : '1 0 0 1 0 0'})" opacity="${clamp(value(l.opacity, t, p) / 100, 0, 1)}">\n${content}\n</g>`
}
function windowVector(pane: PanelFrame, l: Layer, p: Project, t: number, key: string) {
  const { p: scene, t: time, shown } = panelScene(pane)
  const { rect: r, background, clip } = pane.definition
  const bg = background ? gradedBackground(scene, undefined) : undefined
  const base = '<rect width="' + scene.width + '" height="' + scene.height + '"'
  let art = bg ? base + ' fill="' + bg + '"/>' : ''
  for (const [n, v] of scene.layers.entries()) {
    if (!v.visible || !includedLayer(v, shown)) continue
    const mode = v.blend === 'source-over' ? 'normal' : v.blend === 'lighter' ? 'plus-lighter' : v.blend
    art += vectorLayer(
      v,
      scene,
      time,
      key + '-' + n,
      'aria-label="' + esc(v.name) + '" style="mix-blend-mode:' + mode + '"',
    )
  }
  function cut(name: string, bounds: string, inside: string) {
    const id = key + '-' + name
    return (
      '<defs><clipPath id="' +
      id +
      '">' +
      bounds +
      '</clipPath></defs><g clip-path="url(#' +
      id +
      ')">' +
      inside +
      '</g>'
    )
  }
  let result = '<g transform="matrix(' + pane.matrix.join(' ') + ')">' + cut('stage', base + '/>', art) + '</g>'
  result = cut(
    'frame',
    '<rect x="' + r.x + '" y="' + r.y + '" width="' + r.w + '" height="' + r.h + '"/>',
    result,
  )
  const paths = [clip, looks.get(l)?.crop]
  paths.forEach((path, i) => {
    if (path) result = cut('shape' + i, '<path d="' + esc(path) + '"/>', result)
  })
  return (
    '<g style="isolation:isolate" transform="matrix(' +
    transform(l, p, t).join(' ') +
    ')" opacity="' +
    clamp(value(l.opacity, t, p) / 100, 0, 1) +
    '">' +
    result +
    '</g>'
  )
}
export function vectorLayer(
  l: Layer,
  p: Project,
  t: number,
  i: number | string,
  meta: string,
  joined = false,
): string {
  const pane = panelFrames.get(l)
  let content = pane
    ? windowVector(pane, l, p, t, 'panel' + i)
    : draw(l, p, t, 'g' + i, joined ? 'joined' : 'normal')
  const masks = looks.get(l)?.masks ?? []
  for (const [n, mask] of masks.entries()) {
    const matte = p.layers.find((a) => a.id === mask.id)!
    const id = 'mask-' + i + '-' + n
    const source = draw(matte, p, t, id, mask.inverted ? 'black' : 'white', mask.part)
    const bg = mask.inverted ? '<rect width="100%" height="100%" fill="white"/>' : ''
    content = `<defs><mask id="${id}" x="0" y="0" width="${p.width}" height="${p.height}" maskUnits="userSpaceOnUse" style="mask-type:luminance">${bg}${source}</mask></defs><g mask="url(#${id})">${content}</g>`
  }
  const blur = looks.get(l)?.blur
  if (blur) {
    const id = 'blur-' + i,
      pad = Math.ceil(4 * blur) + 3
    content = `<defs><filter id="${id}" filterUnits="userSpaceOnUse" x="-${pad}" y="-${pad}" width="${p.width + 2 * pad}" height="${p.height + 2 * pad}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${blur}"/></filter></defs><g filter="url(#${id})">${content}</g>`
  }
  return `<g ${meta}>\n${content}\n</g>\n`
}
// For opaque, adjacent vector parts emit a real outer contour and one fill
// per part. Intricate overlapping composites take the bitmap path instead.
export function vectorJoin(limbs: Layer[], p: Project, t: number, i: number) {
  const last = limbs.at(-1)!,
    look = looks.get(last)!,
    joint = look.joint!
  const border = limbs.map((l, n) => draw(l, p, t, 'joint-' + i + '-' + n, 'contour')).join('\n')
  const color = look.inks?.at(-1)?.color
  const width = 2 * joint.width * (look.lineScale ?? joint.zoom)
  const cap = `<circle cx="${joint.center.x}" cy="${joint.center.y}" r="${joint.radius * joint.zoom}" fill="${color ?? joint.fill}" stroke="${color ?? joint.stroke}" stroke-width="${width}" paint-order="stroke fill"/>`
  return `<g id="seam-${i}">${border}\n${cap}</g>\n`
}
