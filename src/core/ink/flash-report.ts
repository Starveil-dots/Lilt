import { flashMonitor } from './flash'
import { windowFlash } from './window-flash'
export { flashMonitor, windowFlash }
export type FlashSample = {
  at: number
  legacy: number
  red: number
  net: number
  netRed: number
  shot?: string
  cross: boolean
}
export function flashSize(width: number, height: number) {
  const k = Math.min(1, 320 / Math.max(width, height))
  return [Math.max(1, Math.round(k * width)), Math.max(1, Math.round(k * height))] as const
}
// A counter-phase pattern may cancel in the sliding window; keep the
// separate block review. This is shared by project QC and decoded video.
export function eachFlash(
  samples: FlashSample[],
  visit: (sample: FlashSample, kind: string | undefined, amount: number, review: boolean) => void,
) {
  const alert = (q: FlashSample) => q.legacy > 3 || q.red > 0 || q.net > 3 || q.netRed > 3
  for (let i = 0; i < samples.length; ) {
    if (!alert(samples[i])) {
      i++
      continue
    }
    let j = i,
      high = 0
    while (j < samples.length && alert(samples[j])) {
      const f = samples[j++]
      high = Math.max(high, f.legacy, f.red, f.net, f.netRed)
    }
    while (i < j) {
      const f = samples[i++],
        rate = Math.max(f.net, f.netRed),
        old = Math.max(f.legacy, f.red)
      if (rate > 3) visit(f, f.netRed > f.net ? 'windowRed' : 'windowFlash', rate, false)
      else if (old > 3) visit(f, 'flash', old, true)
      else if (high <= 3 && f.red) visit(f, 'red', f.red, false)
      else visit(f, undefined, 0, false)
    }
  }
}
export function flashLabel(kind: string, n: number, cross = false) {
  if (kind === 'flash') return '分区一秒内 ' + n + ' 次往返，可能是平移，也可能是反相闪'
  if (kind === 'red') return '一秒内 ' + n + ' 次大面积饱和红往返'
  return (
    '滑窗一秒内 ' + n + ' 次' + (kind === 'windowRed' ? '饱和红' : '明暗') + '往返' + (cross ? ' · 跨切点' : '')
  )
}
export function flashSeries(width: number, height: number, fps: number) {
  const flash = flashMonitor(width, height, fps),
    windowed = windowFlash(width, height, fps)
  const samples: FlashSample[] = []
  function push(pixels: Uint8ClampedArray, at: number, shot?: string, cross = false) {
    const diff = flash.push(pixels, at),
      net = windowed.push(pixels, at, samples.length > 0 && !diff.changed)
    samples.push({
      at,
      shot,
      cross,
      legacy: diff.peak,
      red: diff.red,
      net: net.light.rate,
      netRed: net.red.rate,
    })
    return diff.changed
  }
  const summary = () => mergePeaks(flash.summary(), windowed.summary())
  const report = () => flashReport(width, height, fps, samples, summary())
  return { push, summary, report, samples }
}
export function mergePeaks(
  a: ReturnType<ReturnType<typeof flashMonitor>['summary']>,
  b: ReturnType<ReturnType<typeof windowFlash>['summary']>,
) {
  const top = b.red > a.red ? b : a
  return { ...a, block: a, window: b, red: top.red, redFrame: top.redFrame, redTimes: top.redTimes }
}
export function flashReport(
  width: number,
  height: number,
  fps: number,
  samples: FlashSample[],
  flash: ReturnType<typeof mergePeaks>,
) {
  type Entry = {
    kind: string
    frame: number
    end: number
    amount: number
    at: number
    label: string
    startSeconds: number
    endSeconds: number
  }
  const issues: Entry[] = [],
    reviews: Entry[] = []
  eachFlash(samples, (f, kind, n, review) => {
    if (!kind) return
    const rows = review ? reviews : issues
    const prev = rows.at(-1)
    if (prev && prev.kind === kind && prev.end === f.at - 1) {
      prev.end = f.at
      prev.endSeconds = (f.at + 1) / fps
      if (n > prev.amount) {
        prev.at = f.at
        prev.amount = n
        prev.label = flashLabel(kind, n)
      }
    } else
      rows.push({
        kind,
        frame: f.at,
        end: f.at,
        amount: n,
        at: f.at,
        label: flashLabel(kind, n),
        startSeconds: f.at / fps,
        endSeconds: (f.at + 1) / fps,
      })
  })
  return {
    flash,
    issues,
    reviews,
    total: issues.length,
    reviewCount: reviews.length,
    sample: [width, height],
    notice: '这是剪辑预检，不能替代专业检测。',
  }
}
export type FlashReport = ReturnType<ReturnType<typeof flashSeries>['report']> & {
  fps: number
  frames: number
  from: number
  to: number
  width: number
  height: number
  partial: boolean
  seconds: number
  decoder: string
}
