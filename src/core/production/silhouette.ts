export type ShapeMask = { data: Uint8Array; count: number; w: number; h: number }
export function silhouette(
  bytes: Uint8ClampedArray,
  w: number,
  h: number,
  alpha: number,
  window?: number[],
): ShapeMask {
  const data = new Uint8Array(w * h)
  const [left, top, right, bottom] = window ?? [0, 0, w, h]
  let count = 0
  for (let y = Math.max(0, Math.floor(top)); y < Math.min(h, Math.ceil(bottom)); y++)
    for (let x = Math.max(0, Math.floor(left)); x < Math.min(w, Math.ceil(right)); x++) {
      const i = y * w + x
      if (bytes[4 * i + 3] >= alpha) {
        data[i] = 1
        count++
      }
    }
  return { data, count, w, h }
}
export function overlap(a: ShapeMask, b: ShapeMask) {
  let pixels = 0,
    at = -1
  for (let i = 0; i < a.data.length; i++)
    if (a.data[i] && b.data[i]) {
      pixels++
      if (at < 0) at = i
    }
  return { pixels, at }
}

// Exact nearest foreground centres in two linear passes. Each column first
// stores the closest y coordinate. The lower envelope of squared distances
// in each row then also recovers which two source pixels were closest.
export function nearest(a: ShapeMask, b: ShapeMask) {
  const { w, h } = b
  if (!a.count || !b.count) return
  const nearestY = new Int32Array(w * h)
  for (let x = 0; x < w; x++) {
    let prev = -1
    for (let y = 0; y < h; y++) {
      const i = y * w + x
      if (b.data[i]) prev = y
      nearestY[i] = prev
    }
    prev = -1
    for (let y = h - 1; y >= 0; y--) {
      const i = y * w + x
      if (b.data[i]) prev = y
      if (prev >= 0 && (nearestY[i] < 0 || prev - y < y - nearestY[i])) nearestY[i] = prev
    }
  }
  let min = Infinity,
    ax = 0,
    ay = 0,
    bx = 0,
    by = 0
  const v = new Int32Array(w),
    z = new Float64Array(w)
  for (let y = 0; y < h; y++) {
    const offset = y * w
    let top = -1
    for (let x = 0; x < w; x++) {
      const yp = nearestY[offset + x]
      if (yp < 0) continue
      let start = -Infinity
      while (top >= 0) {
        const k = v[top],
          ky = nearestY[offset + k]
        start = (x * x + (yp - y) ** 2 - k * k - (ky - y) ** 2) / (2 * (x - k))
        if (start > z[top]) break
        top--
      }
      top++
      v[top] = x
      z[top] = top ? start : -Infinity
    }
    for (let x = 0, j = 0; x < w; x++) {
      if (!a.data[offset + x]) continue
      while (j < top && z[j + 1] < x) j++
      const k = v[j],
        yp = nearestY[offset + k]
      const square = (x - k) ** 2 + (y - yp) ** 2
      if (square < min) {
        min = square
        ax = x
        ay = y
        bx = k
        by = yp
      }
    }
  }
  return {
    gap: Math.max(0, Math.sqrt(min) - 1),
    left: { x: ax + 0.5, y: ay + 0.5 },
    right: { x: bx + 0.5, y: by + 0.5 },
  }
}
