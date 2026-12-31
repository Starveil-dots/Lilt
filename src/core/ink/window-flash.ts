// Parallel editorial screen, not a compliance test. Use the same spatial
// and temporal sampling as the production team's 96 × 54 reference, keeping
// just the extrema, last three votes and a rolling second of transitions.
const cols = 96,
  rows = 54,
  w = cols / 3,
  h = rows / 3
const size = cols * rows,
  stride = cols + 1
const light = Float32Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4,
)
function measure(step: number, fps: number) {
  const low = new Float32Array(size),
    high = low.slice()
  const sign = new Int8Array(size),
    history = new Uint8Array(size)
  const area = new Int16Array(stride * (rows + 1))
  const count = (cols - w + 1) * (rows - h + 1)
  const last = new Int8Array(count),
    sum = new Int32Array(count)
  const events: number[][] = []
  const seconds = Math.max(1, Math.round(fps))
  let used = 0,
    peak = 0,
    at = 0,
    origin = [0, 0],
    times: number[] = []
  function vote(i: number, x: number) {
    if (!used) {
      low[i] = high[i] = x
      return
    }
    const rise = sign[i] <= 0 && x - low[i] >= step && (step !== 0.1 || low[i] < 0.8)
    const fall = !rise && sign[i] >= 0 && high[i] - x >= step && (step !== 0.1 || x < 0.8)
    if (rise || fall) {
      sign[i] = rise ? 1 : -1
      low[i] = high[i] = x
    } else {
      low[i] = Math.min(low[i], x)
      high[i] = Math.max(high[i], x)
    }
    history[i] = ((history[i] << 2) | (rise ? 1 : fall ? 2 : 0)) & 63
  }
  function end(t: number, repeat = false) {
    for (let y = 0, i = 0; y < rows; y++) {
      let acc = 0
      for (let x = 1; x <= cols; x++, i++) {
        // A duplicate sample cannot cross a new extremum. Its age still
        // matters: shift out old votes and advance the one-second window.
        const v = repeat ? (history[i] = (history[i] << 2) & 63) : history[i]
        acc += Number(!!(v & 21)) - Number(!!(v & 42))
        area[(y + 1) * stride + x] = area[y * stride + x] + acc
      }
    }
    const turns: number[] = []
    if (events.length === seconds) for (const k of events.shift()!) sum[k]--
    events.push(turns)
    let rate = 0,
      where = 0
    for (let y = 0, k = 0; y <= rows - h; y++) {
      for (let x = 0; x <= cols - w; x++, k++) {
        const i = y * stride + x,
          j = i + h * stride
        const net = area[j + w] - area[j] - area[i + w] + area[i]
        const dir = net >= (w * h) / 4 ? 1 : net <= (-w * h) / 4 ? -1 : 0
        if (dir && last[k] !== dir) {
          turns.push(k)
          sum[k]++
          last[k] = dir
        }
        if (sum[k] > rate) {
          rate = sum[k]
          where = k
        }
      }
    }
    used++
    rate = Math.floor(rate / 2)
    const pos = [(100 * (where % (cols - w + 1))) / cols, (100 * Math.floor(where / (cols - w + 1))) / rows]
    if (rate > peak) {
      peak = rate
      at = t
      origin = pos
      times = events.flatMap((list, i) => (list.includes(where) ? [t - events.length + i + 1] : []))
    }
    return { rate, pos }
  }
  return { vote, end, summary: () => ({ peak, frame: at, origin, times }) }
}
function axis(source: number, dest: number) {
  return Array.from({ length: dest }, (_, i) => {
    const first = (i * source) / dest,
      last = ((i + 1) * source) / dest
    const cells = [] as { n: number; amount: number }[]
    for (let n = Math.floor(first); n < Math.ceil(last); n++)
      cells.push({ n, amount: ((Math.min(last, n + 1) - Math.max(first, n)) * dest) / source })
    return cells
  })
}
export function windowFlash(width: number, height: number, fps: number) {
  const X = axis(width, cols),
    Y = axis(height, rows)
  const lum = measure(0.1, fps),
    red = measure(20, fps)
  // Precompute the exact area footprint of each cell once. Keep the same
  // row-major sum order and double precision, including half-byte ties.
  const taps = X.reduce((n, v) => n + v.length, 0) * Y.reduce((n, v) => n + v.length, 0)
  const offset = new Uint32Array(taps),
    weight = new Float64Array(taps),
    stops = new Uint32Array(size)
  let at = 0,
    cell = 0
  for (const row of Y)
    for (const col of X) {
      for (const y of row)
        for (const x of col) {
          offset[at] = 4 * (width * y.n + x.n)
          weight[at++] = x.amount * y.amount
        }
      stops[cell++] = at
    }
  function push(pixels: Uint8ClampedArray, t: number, repeat = false) {
    if (!repeat)
      for (let i = 0, j = 0; i < size; i++) {
        let r = 0,
          g = 0,
          b = 0
        for (const end = stops[i]; j < end; j++) {
          const k = offset[j],
            scale = weight[j]
          r += pixels[k] * scale
          g += pixels[k + 1] * scale
          b += pixels[k + 2] * scale
        }
        r = light[Math.round(r)]
        g = light[Math.round(g)]
        b = light[Math.round(b)]
        lum.vote(i, 0.2126 * r + 0.7152 * g + 0.0722 * b)
        red.vote(i, r / (r + g + b + 1e-6) >= 0.8 ? Math.max(0, (r - g - b) * 320) : 0)
      }
    return { light: lum.end(t, repeat), red: red.end(t, repeat) }
  }
  function summary() {
    const r = red.summary()
    return {
      ...lum.summary(),
      red: r.peak,
      redFrame: r.frame,
      redTimes: r.times,
      redOrigin: r.origin,
      grid: [cols, rows],
      window: [w, h],
    }
  }
  return { push, summary }
}
