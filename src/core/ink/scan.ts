// Store runs and literal spans, not encoded video. A cached preview of flat
// colours can survive hundreds of frames without 8 MB of VRAM per frame.
// Every channel, including alpha and antialiased edge pixels, is retained.
export function packScan(words: Uint32Array, tmp: Uint32Array) {
  let n = 0,
    i = 0
  const length = words.length
  const raw = () => ({ raw: true, data: words.slice() })
  while (i < length) {
    if (n + 3 >= length) return raw()
    const start = i,
      color = words[i++]
    if (words[i] === color && words[i + 1] === color) {
      i += 2
      while (i < length && words[i] === color) i++
      tmp[n++] = i - start
      tmp[n++] = color
    } else {
      const slot = n++
      tmp[n++] = color
      while (i < length) {
        const pixel = words[i]
        if (pixel === words[i + 1] && pixel === words[i + 2]) break
        if (n >= length) return raw()
        tmp[n++] = pixel
        i++
      }
      tmp[slot] = (i - start) | 0x80000000
    }
  }
  return { raw: false, data: tmp.slice(0, n) }
}
export type Block = ReturnType<typeof packScan>
export function unpackScan({ raw, data }: Block, out: Uint32Array) {
  if (raw) {
    out.set(data)
    return
  }
  let i = 0,
    j = 0
  while (i < data.length) {
    const size = data[i++] | 0
    if (size < 0) {
      const end = i + (size & 0x7fffffff)
      while (i < end) out[j++] = data[i++]
    } else {
      const pixel = data[i++]
      if (size < 24) {
        const end = j + size
        while (j < end) out[j++] = pixel
      } else {
        out.fill(pixel, j, j + size)
        j += size
      }
    }
  }
}
