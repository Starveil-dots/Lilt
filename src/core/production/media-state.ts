import type { Project, Layer } from '../model'
import { materialIndex, type Material, type MaterialSource } from '../ink/media-data'
import { fingerprint } from './cache-key'
import { samplingTime } from './timing'

export type MediaFeed = { path: string; token: string; fps: number }
type Manifest = MediaFeed & {
  kind: 'video' | 'sequence'
  frames: number
  width: number
  height: number
  stamps: string[]
  bytes: number
}
type Decoded = ImageBitmap | HTMLImageElement
type Cell = {
  index: number
  bank: Map<number, Cell>
  image?: Decoded
  pending?: Promise<Decoded>
  bytes: number
}
type Entry = { manifest?: Manifest; cache: Map<number, Cell>; offline?: boolean }
const books = new WeakMap<MaterialSource, Entry>()
const working = new Set<Cell>()
let memory = 0
const budget = 192 * 1024 * 1024
const placement = new WeakMap<Layer, { v: Material; index: number }>()

function touch(cell: Cell) {
  if (working.delete(cell)) memory -= cell.bytes
  working.add(cell)
  memory += cell.bytes
  // A source can exceed the ordinary cache budget. Always keep at least
  // its latest decoded frame, never discard the one we are handing back.
  if (memory <= budget) return
  for (const old of working) {
    if (memory <= budget) break
    if (old === cell || old.bank.size < 2) continue
    old.bank.delete(old.index)
    working.delete(old)
    if (old.image instanceof ImageBitmap) old.image.close()
    memory -= old.bytes
  }
}
function discard(entry?: Entry) {
  if (!entry || entry.offline) return
  for (const cell of entry.cache.values())
    if (working.delete(cell)) {
      memory -= cell.bytes
      if (cell.image instanceof ImageBitmap) cell.image.close()
    }
  entry.cache.clear()
}
function install(s: MaterialSource, m?: Manifest) {
  const prev = books.get(s)
  if (prev && prev.manifest?.token === m?.token) return prev
  if (
    m &&
    (m.frames !== s.frames ||
      s.width !== m.width ||
      s.height !== m.height ||
      Math.abs(m.fps - s.fps) > 1e-7 ||
      m.kind !== s.kind)
  )
    throw Error('素材尺寸、帧数或帧率已变，请重新指定来源：' + s.file)
  discard(prev)
  const entry: Entry = { manifest: m, cache: new Map() }
  books.set(s, entry)
  return entry
}
async function probe(file: string, rate: number) {
  if (!window.lilt) throw Error('本机素材片段请在绘动桌面版打开，交付离线播放器请先另存内嵌工程')
  return (await window.lilt.footage('open', { file, fps: rate })) as Manifest
}
export async function probeSource(
  file: string,
  fps: number | undefined,
  clock: number,
): Promise<MaterialSource> {
  const m = await probe(file, fps ?? clock)
  if (fps !== undefined && m.kind === 'video' && Math.abs(fps - m.fps) > 1e-7)
    throw Error('视频按探测帧率导入；需要变速请用 speed')
  return { file: m.path, width: m.width, height: m.height, kind: m.kind, frames: m.frames, fps: m.fps }
}
export function materialSources(p: Project) {
  const sources = new Set<MaterialSource>()
  for (const c of [p, ...(p.clips ?? [])])
    for (const l of c.layers) if (l.live?.media) sources.add(l.live.media.source)
  return [...sources]
}
export async function prepareMaterials(p: Project, refresh = false, feeds?: MediaFeed[]) {
  const probes = new Map<string, Promise<Manifest>>()
  for (const s of materialSources(p)) {
    if (!refresh && books.has(s)) continue
    if (s.images) {
      install(s)
      continue
    }
    const file = s.file!
    if (window.renderHelper) {
      const info = feeds?.find((f) => f.path === file && f.fps === s.fps)
      if (info) install(s, { ...s, ...info, stamps: [], bytes: 0 })
      continue
    }
    const key = s.fps + ':' + file
    if (!probes.has(key)) probes.set(key, probe(file, s.fps))
    install(s, await probes.get(key)!)
  }
}

type Packet = { png?: Uint8Array; rgba?: Uint8Array }
async function readPacket(m: Manifest, index: number, portable = false) {
  const response = window.renderHelper
    ? await window.renderHelper.material(m.token, index)
    : await window.lilt!.footage('frame', { token: m.token, index, portable })
  return response as Packet
}
async function decode(s: MaterialSource, entry: Entry, index: number): Promise<Decoded> {
  if (s.images) {
    const im = new Image()
    im.src = s.images[index]
    await im.decode()
    return im
  }
  const packet = await readPacket(entry.manifest!, index)
  if (packet.png) return createImageBitmap(new Blob([packet.png as BlobPart], { type: 'image/png' }))
  if (!packet.rgba || packet.rgba.length !== s.width * s.height * 4) throw Error('视频像素不完整')
  const pixels = new Uint8ClampedArray(
    packet.rgba.buffer as ArrayBuffer,
    packet.rgba.byteOffset,
    packet.rgba.byteLength,
  )
  return createImageBitmap(new ImageData(pixels, s.width, s.height))
}
async function acquire(s: MaterialSource, index: number): Promise<Decoded> {
  let entry = books.get(s)
  if (!entry) {
    if (window.renderHelper && s.file) throw Error('渲染任务缺少素材授权')
    entry = install(s, s.file ? await probe(s.file, s.fps) : undefined)
  }
  const cache = entry.cache
  let cell = cache.get(index)
  if (!cell) {
    cell = { index, bank: cache, bytes: s.width * s.height * 4 }
    cache.set(index, cell)
  }
  const current = cell
  if (current.image) {
    if (!entry.offline) touch(current)
    return current.image
  }
  return (current.pending ??= decode(s, entry, index)
    .then((image) => {
      if (books.get(s) !== entry || image.width !== s.width || image.height !== s.height) {
        if (image instanceof ImageBitmap) image.close()
        throw Error('素材已经变化或尺寸不一致')
      }
      current.image = image
      current.pending = undefined
      if (!entry!.offline) touch(current)
      return image
    })
    .catch((e) => {
      cache.delete(index)
      throw Error((s.file ?? '内嵌素材') + ' · 源帧 ' + index + '：' + e.message)
    }))
}
export async function offlineMedia(p: Project) {
  for (const s of materialSources(p)) {
    if (!s.images) throw Error('外链素材片段需要先在桌面版使用 save --embed 另存，再交给播放器')
    const entry = install(s)
    entry.offline = true
    // The browser may page decoded image surfaces out under memory pressure.
    // Encoded PNGs remain available for synchronous, arbitrary draw() calls.
    for (let i = 0; i < s.frames; i += 4)
      await Promise.all(Array.from({ length: Math.min(4, s.frames - i) }, (_, j) => acquire(s, i + j)))
  }
}
export function pickFrame(p: Project, l: Layer, t: number) {
  const media = l.live?.media
  if (!media) return
  const index = materialIndex(media, samplingTime(p, l, t), p.fps)
  return index === undefined ? undefined : { v: media, index }
}
export function attachMedia(p: Project, l: Layer, t: number) {
  const pos = pickFrame(p, l, t)
  if (pos) placement.set(l, pos)
  else l.visible = false
}
export function materialImage(l: Layer) {
  const pos = placement.get(l)
  if (!pos) return
  const { v, index } = pos
  const image = books.get(v.source)?.cache.get(index)?.image
  if (!image) throw Error('素材帧尚未就绪：' + l.name + ' · ' + index)
  return { image, rect: v.rect, index }
}
export function pendingMaterial(p: Project) {
  const wait: Promise<Decoded>[] = []
  for (const l of p.layers) {
    const pos = placement.get(l)
    if (pos && !books.get(pos.v.source)?.cache.get(pos.index)?.image)
      wait.push(acquire(pos.v.source, pos.index))
  }
  return wait.length ? Promise.all(wait) : undefined
}
export function needMedia(p: Project, t: number) {
  let wait: Promise<Decoded>[] | undefined
  for (const l of p.layers) {
    if (!l.live?.media) continue
    const pos = pickFrame(p, l, t)
    if (pos) (wait ??= []).push(acquire(pos.v.source, pos.index))
  }
  return wait ? Promise.all(wait) : undefined
}
// Keep at most a few frames in transit. All reads share the ordinary
// source LRU, including repeated frames at a different project rate.
export function materialQueue(total: number, frame: (index: number) => { p: Project; t: number }) {
  const first = frame(0)
  const bytes = first.p.layers.reduce((n, l) => {
    const s = l.live?.media?.source
    return n + (s ? s.width * s.height * 4 : 0)
  }, 0)
  if (!bytes) return
  const depth = Math.max(1, Math.min(4, Math.floor((budget * 0.5) / bytes)))
  const pending = new Map<number, Promise<unknown>>()
  let sent = 0
  return {
    async prepare(i: number) {
      while (sent < total && sent < i + depth) {
        const f = sent === 0 ? first : frame(sent)
        const p = needMedia(f.p, f.t)
        if (p)
          pending.set(
            sent,
            p.then(
              () => undefined,
              (e) => e,
            ),
          )
        sent++
      }
      const issue = await pending.get(i)
      pending.delete(i)
      if (issue) throw issue
    },
    close: () => Promise.all(pending.values()),
  }
}
export function feedsFor(p: Project) {
  const refs: MediaFeed[] = []
  for (const l of p.layers) {
    const s = l.live?.media?.source
    if (s?.file) {
      const m = books.get(s)?.manifest
      if (!m) throw Error('没有准备好外部素材：' + l.name)
      refs.push({ path: s.file, token: m.token, fps: s.fps })
    }
  }
  return refs
}
// Embedded footage must not be serialised in full for every shot.
// Cache immutable PNG identities once, and include only sampled frames.
const imageIDs = new WeakMap<MaterialSource, Map<number, string>>()
export function forRecipe(l: Layer) {
  const v = l.live?.media
  if (!v?.source.images) return l
  return { ...l, live: { ...l.live, media: { ...v, source: { ...v.source, images: undefined } } } }
}
export async function revisions(p: Project, t: number, hidden?: string[]) {
  const result = []
  for (const l of p.layers) {
    if (!l.live?.media || !l.visible || hidden?.includes(l.id)) continue
    const q = pickFrame(p, l, t)
    if (!q) continue
    const source = q.v.source
    let tag: string | undefined
    if (source.images) {
      let bank = imageIDs.get(source)
      if (!bank) imageIDs.set(source, (bank = new Map()))
      tag = bank.get(q.index)
      if (!tag) {
        tag = await fingerprint(source.images[q.index])
        bank.set(q.index, tag)
      }
    } else tag = books.get(source)?.manifest?.stamps[source.kind === 'video' ? 0 : q.index]
    if (!tag) throw Error('缺少素材帧索引：' + l.name)
    result.push([l.id, q.index, tag])
  }
  return result
}
// Re-check the read set before publication, including an all-cache
// assembly whose original files may have changed during a long render.
export async function watchMaterials(p: Project) {
  const refs = materialSources(p).filter((s) => s.file)
  if (!refs.length) return
  await prepareMaterials(p, true)
  const tokens = refs.map((s) => books.get(s)?.manifest?.token)
  return async () => {
    await prepareMaterials(p, true)
    for (const [i, s] of refs.entries())
      if (!tokens[i] || tokens[i] !== books.get(s)?.manifest?.token)
        throw Error('渲染期间素材已变化，请刷新后重新出片：' + s.file)
  }
}
export async function embedMaterials(p: Project, progress?: (done: number, total: number) => void) {
  const refs = materialSources(p).filter((s) => !!s.file)
  if (!refs.length) return p
  const check = await watchMaterials(p)
  const done = new Map<MaterialSource, MaterialSource>()
  const total = refs.reduce((n, s) => n + s.frames, 0)
  let chars = 0,
    n = 0
  for (const s of refs) {
    const images: string[] = []
    const m = books.get(s)!.manifest!
    for (let i = 0; i < s.frames; i++) {
      progress?.(n, total)
      const packet = await readPacket(m, i, true)
      if (!packet.png) throw Error('没有完整的 PNG 源帧：' + i)
      const blob = new Blob([packet.png as BlobPart], { type: 'image/png' })
      const src = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result))
        r.onerror = () => reject(Error('序列读取失败'))
        r.readAsDataURL(blob)
      })
      if (!src.startsWith('data:image/png;base64,')) throw Error('无法内嵌第 ' + i + ' 帧')
      chars += src.length
      if (chars >= 500000000) throw Error('内嵌 PNG 超过了单个工程文本的容量，请分镜另存或保留外链')
      images.push(src)
      n++
    }
    done.set(s, { ...s, file: undefined, images })
  }
  await check?.()
  progress?.(n, total)
  const map = (l: Layer) => {
    const v = l.live?.media
    if (!v || !done.has(v.source)) return l
    return { ...l, live: { ...l.live, media: { ...v, source: done.get(v.source)! } } }
  }
  return { ...p, layers: p.layers.map(map), clips: p.clips?.map((c) => ({ ...c, layers: c.layers.map(map) })) }
}
export function releaseMaterials(p: Project, keep?: Project) {
  const prior = materialSources(p)
  if (!prior.length) return
  const others = keep && new Set(materialSources(keep))
  for (const s of prior) {
    if (others?.has(s)) continue
    discard(books.get(s))
    books.delete(s)
  }
}
