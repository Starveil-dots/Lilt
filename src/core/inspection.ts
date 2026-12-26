import { type Project, type Point } from './model'
import { makeAudit } from './pixel'
import { nativePixels } from './render'
import { canvas } from './images'
import { waitFrame } from './png'

export type Problem = {
  kind: '半透明' | '色表外' | '疑似漏底' | '循环首尾'
  frame: number
  amount: number
  point?: Point
  colors?: string[]
}
export type AuditReport = { issues: Problem[]; frames: number; seam: number; maxStep: number; colors: string[] }
export function findHoles(owners: Int32Array, w: number, h: number) {
  // Empty components up to 4 cells that touch two different parts. Larger
  // negative spaces, cutouts in a single part and exterior space are ignored.
  const seen = new Uint8Array(w * h)
  const holes: number[] = []
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const seed = y * w + x
      if (owners[seed] || seen[seed]) continue
      // Test the top-left candidate of each component before doing any walk.
      if (!owners[seed - 1] || !owners[seed - w]) continue
      const open = [seed],
        cells = [seed],
        parts = new Set<number>()
      let edge = false
      seen[seed] = 1
      while (open.length && cells.length <= 4) {
        const i = open.pop()!,
          x = i % w
        if (x === 0 || x === w - 1 || i < w || i >= w * (h - 1)) {
          edge = true
          break
        }
        for (const at of [i - 1, i + 1, i - w, i + w]) {
          if (owners[at]) parts.add(owners[at])
          else if (!seen[at]) {
            seen[at] = 1
            open.push(at)
            cells.push(at)
          } else if (!cells.includes(at)) edge = true
        }
      }
      if (!edge && cells.length <= 4 && parts.size > 1) holes.push(...cells)
    }
  return holes
}
export function diff(a: Uint32Array, b: Uint32Array) {
  let count = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++
  return count
}
export async function inspectScene(p: Project, progress?: (n: number) => void): Promise<AuditReport> {
  if (!p.pixel) throw Error('这项检查只适用于像素工程，请勿切换。平涂动画请用 check --flat。')
  const report: AuditReport = { issues: [], frames: p.frames, seam: 0, maxStep: 0, colors: [] }
  const tmp = canvas(p.width, p.height),
    ctx = tmp.getContext('2d', { willReadFrequently: true })!
  let first: Uint32Array | undefined,
    last: Uint32Array | undefined,
    firstHoles = new Set<number>()
  const outside = new Set<string>()
  for (let t = 0; t < p.frames; t++) {
    const audit = makeAudit(p)
    nativePixels(p, t, { inspect: audit }, tmp)
    const bytes = new Uint32Array(ctx.getImageData(0, 0, p.width, p.height).data.buffer)
    if (audit.semi) report.issues.push({ kind: '半透明', frame: t, amount: audit.semi, point: audit.firstBad })
    if (audit.foreign) {
      const colors = [...audit.outside.keys()]
      colors.forEach((c) => outside.add(c))
      report.issues.push({
        kind: '色表外',
        frame: t,
        amount: audit.foreign,
        point: audit.firstBad,
        colors: colors.slice(0, 8),
      })
    }
    const holes = findHoles(audit.owner, p.width, p.height)
    if (!first) {
      first = bytes
      firstHoles = new Set(holes)
    } else if (last) report.maxStep = Math.max(report.maxStep, diff(bytes, last))
    const fresh = holes.filter((i) => !firstHoles.has(i) || t === 0)
    if (fresh.length)
      report.issues.push({
        kind: '疑似漏底',
        frame: t,
        amount: fresh.length,
        point: { x: fresh[0] % p.width, y: Math.floor(fresh[0] / p.width) },
      })
    last = bytes
    if (t % 6 === 0) {
      progress?.(t + 1)
      await waitFrame()
    }
  }
  report.colors = [...outside]
  if (first && last) {
    report.seam = diff(first, last)
    if (p.loop && report.seam > report.maxStep * 1.6)
      report.issues.push({ kind: '循环首尾', frame: p.frames - 1, amount: report.seam })
  }
  progress?.(p.frames)
  return report
}
