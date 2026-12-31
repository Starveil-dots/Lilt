import { activeCell, type Project } from '../model'
import { hex, rgba, outputColors } from '../pixel'
import { normalize } from '../art'
import { inverse, mul, point, transform, value } from '../motion'
import { pigmentAlpha } from '../precision'
import { finishes } from '../ink/grade'
import { looks } from './look'
import { grids } from './rigmesh'
import { frameFilters, layerFilters, shutterSamples } from './frame-fx'

/** Match the opaque background used for an unset MP4 stage in the audit. */
export function matte(p: Project, scene = p) {
  const first =
    p.production?.flat?.colors[0] ??
    scene.production?.flat?.colors[0] ??
    (scene.pixel ? outputColors(scene.pixel)[0] : undefined)
  return first ? hex(rgba(first)) : '#142132'
}

// Prove a solid backdrop instead of reading HD pixels back from the GPU
// on every exposure. For any other geometry, inspect the actual alpha.
export function opaquePlate(p: Project, t: number) {
  if (p.pixel || frameFilters.has(p)) return false
  for (const layer of p.layers) {
    if (
      !layer.visible ||
      layerFilters.has(layer) ||
      shutterSamples.has(layer) ||
      layer.pins.length ||
      layer.image ||
      layer.live?.panel ||
      layer.live?.media ||
      looks.has(layer) ||
      grids.has(layer) ||
      finishes.get(layer)?.cuts.length ||
      layer.blend !== 'source-over' ||
      value(layer.opacity, t, p) !== 100 ||
      (layer.morph && layer.morph !== 'hold')
    )
      continue
    const paths = activeCell(layer, t).paths
    const s = paths[0]
    if (
      !s ||
      s.clip ||
      s.clips?.length ||
      s.blend ||
      s.d.length > 240 ||
      !s.fill ||
      s.gradient ||
      (s.alpha ?? 1) !== 1 ||
      (s.fillAlpha ?? 1) !== 1 ||
      pigmentAlpha(s.fill) !== 1 ||
      /[^mMlLhHvVzZ0-9eE.,+\s-]/.test(s.d) ||
      paths.some((q) => q.erase)
    )
      continue
    const segments = normalize(s.d).segments
    if (
      segments.length !== 5 ||
      segments
        .map((r) => r[0])
        .join('')
        .toUpperCase() !== 'MLLLZ'
    )
      continue
    const [a, b, c, d] = segments
    if (
      !(
        (a[1] === b[1] && b[2] === c[2] && c[1] === d[1] && d[2] === a[2]) ||
        (a[2] === b[2] && b[1] === c[1] && c[2] === d[2] && d[1] === a[1])
      )
    )
      continue
    const m = transform(layer, p, t)
    const basis = s.matrix ? mul(m, s.matrix) : m
    if (Math.abs(basis[0] * basis[3] - basis[1] * basis[2]) < 1e-10) continue
    const inv = inverse(basis)
    const x0 = Math.min(Number(a[1]), Number(c[1])),
      x1 = Math.max(Number(a[1]), Number(c[1])),
      y0 = Math.min(Number(a[2]), Number(c[2])),
      y1 = Math.max(Number(a[2]), Number(c[2]))
    if (
      [
        [0, 0],
        [p.width, 0],
        [p.width, p.height],
        [0, p.height],
      ].every(([x, y]) => {
        const q = point(inv, x, y)
        return q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1
      })
    )
      return true
  }
  return false
}
