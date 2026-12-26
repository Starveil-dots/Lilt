import type { Pin, Project } from '../model'
import { canvas } from '../images'
import { hex, rgba } from '../pixel'
import { fields, inverse, mul, transform, warp, type Matrix } from '../motion'
import { evaluate } from '../production/evaluate'
import { render } from '../render'
import { blinkColors } from './grade'

// Sample once, before inserting the pin. Sampling while drawing the eyelid
// would feed its own colour back into the next frame and break random access.
export function setBlinkInk(
  p: Project,
  id: string,
  q: Pin,
  time: number,
  provided: { skin?: string; lash?: string } = {},
) {
  q.flatInk = true
  if (provided.skin) q.skin = provided.skin
  if (provided.lash) q.lash = provided.lash
  if (provided.skin && provided.lash) return '指定颜色'
  if (p.production?.flat?.colors.length || p.pixel?.colors.length) {
    const colors = blinkColors(p, p.layers.find((l) => l.id === id)!, q)
    q.skin = colors.skin
    q.lash = colors.lash
    return '工程色表'
  }
  const hint = '眼周未找到可用的两种颜色。请框住眼睛和周围底色，或先设工程色表；AI 可指定 skin 和 lash。'
  if (typeof document === 'undefined') throw Error(hint)
  if (time < 0 || time >= p.frames) throw Error('眨眼取色帧超出动作时长')
  // Use original pigments, not a temporary full-shot colour inversion.
  const b = p.production
  const base = b?.flat?.grades.length ? { ...p, production: { ...b, flat: { ...b.flat, grades: [] } } } : p
  const frame = evaluate(base, time)
  const l = frame.p.layers.find((l) => l.id === id)
  if (!l?.visible) throw Error(hint)
  const m = transform(l, frame.p, frame.t)
  const center = warp(fields(l, frame.p, frame.t), q.x, q.y)
  const angle = (q.angle * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle)
  const eye: Matrix = [q.rx * cos, q.rx * sin, -q.ry * sin, q.ry * cos, center.x, center.y]
  const view = mul([20, 0, 0, 20, 32, 32], inverse(mul(m, eye)))
  const c = canvas(64, 64).getContext('2d', { willReadFrequently: true })!
  render(c, frame.p, frame.t, { view })
  const words = new Uint32Array(c.getImageData(0, 0, 64, 64).data.buffer)
  const outside = new Map<number, number>(),
    inside = new Map<number, number>()
  for (let i = 0; i < words.length; i++) {
    const col = words[i]
    if (col >>> 24 !== 255) continue
    const r = Math.hypot((i % 64) - 31.5, Math.floor(i / 64) - 31.5)
    const region = r < 20 ? inside : r >= 22 && r < 31 ? outside : undefined
    if (region) region.set(col, (region.get(col) ?? 0) + 1)
  }
  const skin = provided.skin ? rgba(provided.skin) : [...outside].toSorted((a, b) => b[1] - a[1])[0]?.[0]
  if (skin === undefined) throw Error(hint)
  // Favour real flat regions over the dark fringe of an antialiased edge.
  const contrast = (v: number) =>
    Math.max(
      Math.abs((v & 255) - (skin & 255)),
      Math.abs(((v >>> 8) & 255) - ((skin >>> 8) & 255)),
      Math.abs(((v >>> 16) & 255) - ((skin >>> 16) & 255)),
    )
  const lash = provided.lash
    ? rgba(provided.lash)
    : [...inside]
        .filter(([col, count]) => col !== skin && count >= 3)
        .toSorted(([a, n], [b, m]) => contrast(b) * Math.sqrt(m) - contrast(a) * Math.sqrt(n))[0]?.[0]
  if (lash === undefined) throw Error(hint)
  q.skin = provided.skin ?? hex(skin)
  q.lash = provided.lash ?? hex(lash)
  return '第 ' + time + ' 帧取色'
}
