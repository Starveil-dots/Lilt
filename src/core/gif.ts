// GIF has a real 8-bit index table. Keys are the full 24-bit RGB, not
// reduced 4/4/4 buckets; two very similar colours must survive round trips.
const linear = Array.from({ length: 256 }, (_, n) => {
  const v = n / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
})
function lab(r: number, g: number, b: number) {
  r = linear[r]
  g = linear[g]
  b = linear[b]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
const rgb = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255]
type Sample = { rgb: number[]; lab: number[]; n: number; bin: number }
type Box = { samples: Sample[]; score: number; axis: number }
function box(samples: Sample[]): Box {
  const sums = [0, 0, 0],
    squares = [0, 0, 0]
  let total = 0
  for (const { lab, n } of samples) {
    total += n
    for (let i = 0; i < 3; i++) {
      sums[i] += lab[i] * n
      squares[i] += lab[i] * lab[i] * n
    }
  }
  const variance = sums.map((x, i) => (squares[i] - (x * x) / total) * (i ? 1.4 : 1))
  const score = samples.length < 2 ? 0 : Math.max(...variance)
  return { samples, score, axis: variance.indexOf(score) }
}
function perceptual(words: Uint32Array, transparent: boolean) {
  // Bins bound the cost on photographs. Weighted median cuts and the final
  // nearest-neighbour lookup both operate in OKLab, including shadow colours.
  const bins = new Map<number, number[]>()
  const bin = (n: number) => ((n & 248) << 8) | ((n >>> 5) & 2016) | ((n >>> 19) & 31)
  for (const n of words)
    if (n >>> 31) {
      const id = bin(n),
        a = bins.get(id)
      if (a) {
        a[0] += n & 255
        a[1] += (n >>> 8) & 255
        a[2] += (n >>> 16) & 255
        a[3]++
      } else bins.set(id, [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, 1])
    }
  const all: Sample[] = []
  for (const [i, v] of bins) {
    const c = v.slice(0, 3).map((x) => Math.round(x / v[3]))
    all.push({ bin: i, n: v[3], rgb: c, lab: lab(c[0], c[1], c[2]) })
  }
  const groups = [box(all.slice())]
  while (groups.length < 256 - Number(transparent)) {
    let i = 0
    for (let j = 1; j < groups.length; j++) if (groups[j].score > groups[i].score) i = j
    const b = groups[i]
    if (!(b.score > 1e-14)) break
    const sorted = b.samples.sort((a, c) => a.lab[b.axis] - c.lab[b.axis])
    const mid = sorted.reduce((n, a) => n + a.n, 0) / 2
    let k = 0,
      count = 0
    while (k < sorted.length - 1 && count < mid) count += sorted[k++].n
    groups.splice(i, 1, box(sorted.slice(0, k)), box(sorted.slice(k)))
  }
  const palette = groups.map((g) => {
    const sums = [0, 0, 0]
    let n = 0
    for (const a of g.samples) {
      n += a.n
      for (let i = 0; i < 3; i++) sums[i] += a.rgb[i] * a.n
    }
    return sums.map((x) => Math.round(x / n))
  })
  const labTable = palette.map((c) => lab(c[0], c[1], c[2]))
  const lookup = new Uint8Array(65536)
  for (const sample of all) {
    let best = Infinity,
      pos = 0
    const [l, a, b] = sample.lab
    for (let i = 0; i < labTable.length; i++) {
      const q = labTable[i],
        d = (q[0] - l) ** 2 + (q[1] - a) ** 2 + (q[2] - b) ** 2
      if (d < best) {
        best = d
        pos = i
      }
    }
    lookup[sample.bin] = pos + Number(transparent)
  }
  if (transparent) palette.unshift([0, 0, 0])
  const index = new Uint8Array(words.length)
  for (let i = 0; i < index.length; i++) if (words[i] >>> 31) index[i] = lookup[bin(words[i])]
  return { index, palette, transparentIndex: transparent ? 0 : -1, lossy: true }
}
export function gifIndices(data: Uint8ClampedArray) {
  const words = new Uint32Array(data.buffer, data.byteOffset, data.length / 4)
  const table = new Map<number, number>()
  const index = new Uint8Array(words.length)
  let transparentIndex = -1,
    over = false
  for (let i = 0; i < words.length; i++) {
    const v = words[i],
      key = v >>> 31 ? v & 0xffffff : -1
    if (over) {
      if (key === -1) {
        transparentIndex = 0
        break
      }
      continue
    }
    let j = table.get(key)
    if (j === undefined) {
      j = table.size
      if (key === -1) transparentIndex = j
      if (j === 256) {
        over = true
        if (transparentIndex !== -1) break
        continue
      }
      table.set(key, j)
    }
    index[i] = j
  }
  if (over) return perceptual(words, transparentIndex !== -1)
  const palette = Array.from(table.keys(), (v) => (v === -1 ? [0, 0, 0] : rgb(v)))
  if (palette.length < 2) palette.push([0, 0, 0])
  return { index, palette, transparentIndex, lossy: false }
}
