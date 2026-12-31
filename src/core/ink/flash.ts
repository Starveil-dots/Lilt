// Work on the existing audit raster, without decoding or keeping a second
// movie. Count opposing transitions independently: motion on another side
// of the picture cannot cancel a flash in this cell.
const linear = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})
type Turn = { dir: number; times: number[]; total: number }
function redShift(r: number, g: number, b: number, R: number, G: number, B: number) {
  // CIE 1976 u',v'. WCAG 2.2, general flash and red flash thresholds.
  const uv = (r: number, g: number, b: number) => {
    const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b
    const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
    const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b
    const k = x + 15 * y + 3 * z || 1
    return [(4 * x) / k, (9 * y) / k]
  }
  const [x, y] = uv(r, g, b),
    [u, v] = uv(R, G, B)
  return Math.hypot(x - u, y - v) > 0.2
}
const track = (): Turn => ({ dir: 0, times: [], total: 0 })
function event(row: Turn, up: number, down: number, size: number, t: number, fps: number) {
  const direction = Math.max(up, down) * 4 >= size ? (up >= down ? 1 : -1) : 0
  const changed = direction !== 0 && row.dir !== direction
  if (changed) {
    row.times.push(t)
    row.dir = direction
    row.total++
  }
  while (row.times.length && row.times[0] <= t - fps) row.times.shift()
  return Math.floor(row.times.length / 2)
}
function bands(size: Int32Array, fps: number) {
  const states = Array.from(size, track)
  const up = new Int32Array(size.length),
    down = up.slice()
  const last = size.length - 1
  const histogram = new Map<number, number>()
  const result = { peak: 0, frame: 0, times: [] as number[], area: 0, rapidArea: 0 }
  let lastPeak = 0
  function end(t: number) {
    histogram.clear()
    let changed = 0,
      rapid = 0
    const prior = states[last].total
    for (let i = 0; i < last; i++) {
      const count = event(states[i], up[i], down[i], size[i], t, fps)
      if (count) {
        changed += size[i]
        if (count > 3) rapid += size[i]
        histogram.set(count, (histogram.get(count) ?? 0) + size[i])
      }
    }
    const full = event(states[last], up[last], down[last], size[last], t, fps)
    let area = 0,
      peak = full
    for (const rate of [...histogram.keys()].sort((a, b) => b - a)) {
      area += histogram.get(rate)!
      if (area > size[last] * 0.25) {
        peak = Math.max(rate, full)
        break
      }
    }
    if (peak > result.peak) {
      result.frame = t
      result.peak = peak
    }
    result.area = Math.max(result.area, changed / size[last])
    result.rapidArea = Math.max(result.rapidArea, rapid / size[last])
    if (
      result.times.length < 100 &&
      ((prior !== states[last].total && !(states[last].total % 2)) || (!full && peak > lastPeak))
    )
      result.times.push(t)
    lastPeak = peak
    up.fill(0)
    down.fill(0)
    return peak
  }
  return { up, down, end, result }
}

export function flashMonitor(w: number, h: number, fps: number) {
  const cols = Math.min(w, 32),
    rows = Math.min(h, 18),
    full = cols * rows
  const size = new Int32Array(full + 1)
  const cells = Uint16Array.from({ length: w * h }, (_, k) => {
    const cell = Math.floor(((k % w) * cols) / w) + Math.floor((Math.floor(k / w) * rows) / h) * cols
    size[cell]++
    return cell
  })
  size[full] = w * h
  const light = bands(size, fps),
    red = bands(size, fps)
  const luminance = new Float64Array(w * h)
  const redPixel = new Uint8Array(w * h)
  let prev: Uint8ClampedArray | undefined
  function push(now: Uint8ClampedArray, t: number) {
    let changed = false
    if (!prev) {
      for (let k = 0, i = 0; k < cells.length; k++, i += 4) {
        const r = linear[now[i]],
          g = linear[now[i + 1]],
          b = linear[now[i + 2]]
        luminance[k] = 0.2126 * r + 0.7152 * g + 0.0722 * b
        redPixel[k] = Number(r > 0 && r >= 0.8 * (r + g + b))
      }
    } else {
      const a = new Uint32Array(prev.buffer, prev.byteOffset, w * h),
        b = new Uint32Array(now.buffer, now.byteOffset, w * h)
      for (let k = 0; k < cells.length; k++) {
        if (a[k] === b[k]) continue
        changed = true
        const i = k * 4
        const R = linear[now[i]],
          G = linear[now[i + 1]],
          B = linear[now[i + 2]]
        const old = luminance[k],
          cur = 0.2126 * R + 0.7152 * G + 0.0722 * B
        luminance[k] = cur
        const delta = cur - old
        const general = Math.abs(delta) >= 0.1 && Math.min(cur, old) < 0.8
        if (general) {
          const vote = delta > 0 ? light.up : light.down
          vote[cells[k]]++
          vote[full]++
        }
        const before = redPixel[k]
        const after = Number(R > 0 && R >= 0.8 * (R + G + B))
        redPixel[k] = after
        if (!before && !after) continue
        // Screen conservatively for saturated-red entries and exits,
        // including near-equiluminant changes. This is an editorial alert,
        // not a viewing-angle / display-specific compliance measurement.
        if (general || redShift(linear[prev[i]], linear[prev[i + 1]], linear[prev[i + 2]], R, G, B)) {
          const vote = (before === after ? delta > 0 : after) ? red.up : red.down
          vote[cells[k]]++
          vote[full]++
        }
      }
    }
    prev = now
    return { changed, peak: light.end(t), red: red.end(t) }
  }
  const summary = () => ({
    ...light.result,
    grid: [cols, rows],
    red: red.result.peak,
    redFrame: red.result.frame,
    redTimes: red.result.times,
    redArea: red.result.area,
    redRapidArea: red.result.rapidArea,
  })
  return { push, summary }
}
