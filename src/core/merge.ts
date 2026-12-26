import { type ImageRef, type Project, uid, projectSpec, pruneAssets } from './model'
import { current, actions, uniqueAction, linkedLayers, clipProject } from './clips'
import { canvas, getImage, keepBitmap, prepare } from './images'
import { bitmapWords, appendColors, imageColors } from './pixel'
import { readStored } from './production/references'

function native(im: ImageRef) {
  const src = getImage(im.asset)
  return (
    !im.inset &&
    Number.isInteger(im.x) &&
    Number.isInteger(im.y) &&
    im.w * im.cols === src.width &&
    im.h * im.rows === src.height
  )
}
function alignedTile(ref: ImageRef, i: number, x: number, y: number, w: number, h: number) {
  const src = getImage(ref.asset),
    pixels = bitmapWords(src),
    out = new Uint32Array(w * h)
  const sx = (i % ref.cols) * ref.w,
    sy = Math.floor(i / ref.cols) * ref.h
  for (let row = 0; row < ref.h; row++) {
    const from = (sy + row) * src.width + sx
    out.set(pixels.subarray(from, from + ref.w), (ref.y - y + row) * w + ref.x - x)
  }
  return out
}
// V1 converters packed every action independently. A part on a bigger sheet
// may be the same drawing with different transparent padding. Compare in
// character coordinates, retaining all original tile indices for old clips.
function combine(dest: Project, src: Project, a: ImageRef, b: ImageRef) {
  const refs = linkedLayers(dest, a.asset)
  if (
    !native(a) ||
    !native(b) ||
    refs.some(
      (l) =>
        l.locked ||
        !l.image ||
        l.image.x !== a.x ||
        l.image.y !== a.y ||
        l.image.w !== a.w ||
        l.image.h !== a.h ||
        l.image.cols !== a.cols ||
        l.image.rows !== a.rows ||
        l.image.inset,
    )
  )
    return
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  const w = Math.max(a.x + a.w, b.x + b.w) - x,
    h = Math.max(a.y + a.h, b.y + b.h) - y
  const n = a.cols * a.rows,
    m = b.cols * b.rows
  // Oversized/unaligned assets stay independent, rather than silently
  // rasterizing, reducing their resolution or losing original coordinates.
  if (w * h * (n + m) > 32_000_000) return
  const tiles = Array.from({ length: n }, (_, i) => alignedTile(a, i, x, y, w, h))
  const names = Array.from({ length: n }, (_, i) => dest.tileNames?.[a.asset]?.[i] ?? '')
  const map: number[] = []
  for (let j = 0; j < m; j++) {
    const item = alignedTile(b, j, x, y, w, h)
    let index = tiles.findIndex((other) => other.every((v, i) => item[i] === v))
    const name = src.tileNames?.[b.asset]?.[j] ?? ''
    if (index < 0) {
      index = tiles.length
      tiles.push(item)
      names.push(name && !names.includes(name) ? name : '')
    } else if (!names[index] && !names.includes(name)) names[index] = name
    map.push(index)
  }
  const cols = Math.min(8, tiles.length),
    rows = Math.ceil(tiles.length / cols)
  const img = canvas(w * cols, h * rows),
    ctx = img.getContext('2d')
  if (!ctx) return
  for (const [i, d] of tiles.entries())
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(d.buffer as ArrayBuffer), w, h),
      (i % cols) * w,
      Math.floor(i / cols) * h,
    )
  const srcUrl = img.toDataURL()
  if (srcUrl === 'data:,') return
  const ref = { x, y, w, h, cols, rows, asset: uid() }
  while (names.length < cols * rows) names.push('')
  dest.tileNames ??= {}
  dest.tileNames[ref.asset] = names
  dest.assets[ref.asset] = srcUrl
  keepBitmap(ref.asset, img)
  for (const l of refs) l.image = { ...ref }
  return { map, ref }
}

export async function mergeScene(original: Project, text: string, name?: string, share = true) {
  const src = await readStored(text)
  const sourceAssets = src.assets,
    sourceNames = src.tileNames
  if (src.width !== original.width || src.height !== original.height) throw Error('两个工程的画布尺寸必须相同')
  const title = uniqueAction(original, name?.trim() || src.action?.name || src.name)
  // Namespace all incoming bitmaps before decoding: unrelated v1 sheets
  // commonly have the same identifiers (a0, a1, ...).
  const assetIds = new Map<string, string>(),
    newAssets: Record<string, string> = {},
    names: Record<string, string[]> = {}
  for (const l of src.layers)
    if (l.image) {
      const old = l.image.asset,
        asset = assetIds.get(old) ?? uid()
      assetIds.set(old, asset)
      newAssets[asset] = src.assets[old]
      if (src.tileNames?.[old]) names[asset] = src.tileNames[old]
      l.image.asset = asset
    }
  src.assets = newAssets
  src.tileNames = names
  await prepare(src)
  const p = structuredClone(original)
  const c = current(src),
    importId = uid(),
    oldId = c.action.id
  c.action = { id: importId, name: title, order: Math.max(...actions(p).map((a) => a.action.order)) + 1 }
  const used = new Set<string>(),
    ids = new Map<string, string>(),
    maps = new Map<string, number[]>()
  let shared = 0
  for (const l of c.layers) {
    const existing = actions(p)
      .flatMap((a) => a.layers)
      .find((a) => a.name === l.name && !used.has(a.id))
    const old = l.id
    l.id = existing?.id ?? uid()
    ids.set(old, l.id)
    used.add(l.id)
    if (!l.image) continue
    const b = l.image,
      a = existing?.image
    if (p.pixel && !p.pixel.locked) appendColors(p.pixel, imageColors(getImage(b.asset)))
    if (share && a) {
      if (a.cols === b.cols && a.rows === b.rows && p.assets[a.asset] === src.assets[b.asset]) {
        l.image = { ...b, asset: a.asset }
        shared++
        continue
      }
      if (p.pixel && c.layers.filter((x) => x.image?.asset === b.asset).length === 1) {
        const merged = combine(p, src, a, b)
        if (merged) {
          for (const cell of l.cells) cell.tile = merged.map[cell.tile ?? 0]
          l.image = { ...merged.ref }
          maps.set(old, merged.map)
          shared++
          continue
        }
      }
    }
    p.assets[b.asset] = src.assets[b.asset]
    if (src.tileNames[b.asset]) {
      p.tileNames ??= {}
      p.tileNames[b.asset] = src.tileNames[b.asset]
    }
  }
  for (const l of c.layers) if (l.parent) l.parent = ids.get(l.parent)
  if (c.audio) {
    const id = uid()
    p.sounds ??= {}
    p.sounds[id] = src.sounds![c.audio.id]
    c.audio = { ...c.audio, id }
  }
  for (const note of src.notes ?? [])
    if (note.clip === oldId) {
      ;(p.notes ??= []).push({ ...note, id: uid(), clip: importId, layer: ids.get(note.layer) ?? note.layer })
    }
  const remap = (table: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(table)
        .filter(([id]) => ids.has(id))
        .map(([id, n]) => [ids.get(id)!, maps.get(id)?.[n] ?? n]),
    )
  for (const f of src.expressions ?? []) {
    if (p.expressions?.some((ex) => ex.name === f.name)) continue
    const tiles = remap(f.tiles)
    if (!Object.keys(tiles).length) continue
    const head = f.head ? ids.get(f.head) : undefined
    const byHead =
      head && f.byHead
        ? Object.fromEntries(
            Object.entries(f.byHead).map(([n, v]) => [maps.get(f.head!)?.[Number(n)] ?? n, remap(v)]),
          )
        : undefined
    ;(p.expressions ??= []).push({ ...f, head, tiles, byHead })
  }
  if (p.version === 1) p.version = 2
  ;(p.clips ??= []).push(c)
  if (src.production) {
    const { importMotion } = await import('./production/import-action')
    await importMotion(p, src, oldId, c, ids, maps, sourceAssets, sourceNames, assetIds)
  }
  pruneAssets(p)
  const next = clipProject(p, c.action.id)
  projectSpec.parse(next)
  return { next, shared }
}
