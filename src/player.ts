// A small embeddable runtime. No editor UI, Node APIs or remote services.
import { projectSpec, type Channel, type Project, type Track, lookup, clamp, mod, track } from './core/model'
import { prepare, dropImages } from './core/images'
import { makePreview, type Preview } from './core/ink/preview'
import { render } from './core/render'
import { readProjectFile } from './core/project-file'
import { partFrames } from './core/ink/stage'
import { point, transform, type Matrix } from './core/motion'
import { releaseProgram } from './core/ink/program'
import { clipProject, actions, layerBy } from './core/clips'
import { rigOf, byBone } from './core/production/rig'
import { embedSources, namespace, sceneKey, readScene } from './core/production/external'
import { invalidate, requireFrame } from './core/production/evaluate'
import { productionView, type Scope, viewOf, shotFrame } from './core/production/cuts'
// Let offline preview tools check the runtime they actually loaded.
export const features = Object.freeze({
  rimSignal: true,
  region: true,
  brushBlend: true,
  programApi: 3,
  strokeGradient: true,
  blur: true,
  panel: true,
  paper: true,
  curveInputs: true,
  voice: true,
  partMask: true,
})
export type PlayOptions = {
  autoplay?: boolean
  region?: [number, number, number, number]
  responsive?: boolean
  interpolate?: boolean
  action?: string
  scope?: Scope
  sources?: Record<string, unknown>
}

// Only the in-memory image table is shared between players. A process-local
// namespace also works inside sandboxed game frames without randomUUID.
let serial = 0
const isolated = (p: Project) => namespace(p, 'player-' + ++serial + '-')
/** Bind an exported Lilt project to a canvas in a web game. */
export async function createPlayer(canvas: HTMLCanvasElement, data: unknown, opts: PlayOptions = {}) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('需要 Canvas 2D 画布')
  const crop = opts.region
  if (
    crop &&
    (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite) || crop[2] <= 0 || crop[3] <= 0)
  )
    throw Error('局部预览需要 [x,y,宽,高]，宽高须为正数')
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    const bytes =
      data instanceof ArrayBuffer ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
    data = new Blob([bytes])
  }
  if (data instanceof Blob) data = await readProjectFile(data)
  const root = isolated(
    projectSpec.parse(typeof data === 'string' ? JSON.parse(data.replace(/^\uFEFF/, '')) : data),
  )
  const sources = new Map<string, Project>()
  for (const [id, scene] of Object.entries(opts.sources ?? {}))
    sources.set(id, isolated(projectSpec.parse(scene)))
  const initial = clipProject(root, opts.action)
  let p = productionView(initial, opts.scope)
  for (const { shot } of viewOf(p)?.segments ?? []) {
    const ext = shot.external
    if (!ext || sources.has(sceneKey(ext))) continue
    if (!ext.embedded) throw Error('独立播放器需使用「另存内嵌副本」的镜头工程')
    sources.set(sceneKey(ext), isolated(await readScene(root, ext)))
  }
  embedSources(initial, sources)
  const sheets = [...Object.keys(p.assets), ...[...sources.values()].flatMap((s) => Object.keys(s.assets))]
  try {
    await prepare(root)
    for (const scene of sources.values()) await prepare(scene)
  } catch (e) {
    dropImages(sheets)
    throw e
  }
  let time = 0,
    playing = false,
    speed = 1,
    raf = 0,
    previous = 0,
    disposed = false
  let cache: Preview | undefined,
    generation = 0
  const forget = () => {
    generation++
    cache = undefined
  }
  const overrides = new Map<Track, Track>()
  const invalidatePrograms = () => {
    for (const scene of [root, ...sources.values()])
      for (const action of actions(scene))
        for (const layer of action.layers) {
          if (layer.live?.program) releaseProgram(layer.live.program)
        }
  }
  const hasSequence =
    actions(root).some((c) => c.layers.some((l) => l.live?.program?.sequence)) ||
    [...sources.values()].some((q) => actions(q).some((c) => c.layers.some((l) => l.live?.program?.sequence)))
  const renderNow = () => {
    if (disposed) throw Error('播放器已释放')
    const k = Math.min(canvas.width / p.width, canvas.height / p.height)
    const view: Matrix = crop
      ? [
          canvas.width / crop[2],
          0,
          0,
          canvas.height / crop[3],
          (-crop[0] * canvas.width) / crop[2],
          (-crop[1] * canvas.height) / crop[3],
        ]
      : [k, 0, 0, k, (canvas.width - p.width * k) / 2, (canvas.height - p.height * k) / 2]
    const discrete =
      opts.interpolate === false || (playing && (hasSequence || !!cache) && opts.interpolate !== true)
    if (
      cache &&
      (discrete || Number.isInteger(time)) &&
      Math.max(view[0], view[3]) <= 1 &&
      cache.draw(ctx, time, view)
    )
      return
    const source = discrete ? Math.floor(time) : time
    const q = requireFrame(p, source)
    render(ctx, q.p, q.t, { view })
  }
  const resize = () => {
    if (disposed) return
    if (opts.responsive) {
      const width = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio)),
        height = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
    }
    renderNow()
  }
  const ro = opts.responsive ? new ResizeObserver(resize) : null
  ro?.observe(canvas)
  if (ro) window.addEventListener('resize', resize)
  const seek = (frame: number) => {
    if (!Number.isFinite(frame)) throw Error('需要有效的帧号')
    time = p.loop ? mod(frame, p.frames) : clamp(frame, 0, p.frames - 1)
    renderNow()
  }
  const pause = () => {
    playing = false
    cancelAnimationFrame(raf)
  }
  function tick(now: number) {
    if (disposed || !playing) return
    const next = time + (Math.max(0, now - previous) * speed * p.fps) / 1000
    previous = now
    seek(next)
    if (!p.loop && (next < 0 || (next >= p.frames - 1 && speed > 0))) {
      pause()
      return
    }
    raf = requestAnimationFrame(tick)
  }
  function play(rate = speed) {
    if (!Number.isFinite(rate) || rate === 0) throw Error('请使用非零播放速度')
    if (disposed) throw Error('播放器已释放')
    pause()
    speed = rate
    if (!p.loop && time >= p.frames - 1 && rate > 0) time = 0
    if (!p.loop && time <= 0 && rate < 0) time = p.frames - 1
    playing = true
    previous = performance.now()
    raf = requestAnimationFrame(tick)
  }
  const set = (id: string, values: Partial<Record<Channel, number | null>>, pinId?: string) => {
    const l = layerBy(shotFrame(p, time).p, id)
    const pin = pinId ? l.pins.find((a) => a.id === pinId || a.name === pinId) : undefined
    if (pinId && !pin) throw Error('找不到控制点：' + pinId)
    const changes = Object.entries(values).map(([name, v]) => {
      const keys = pin
        ? pin.kind === 'blink'
          ? ['close']
          : pin.kind === 'warp'
            ? ['dx', 'dy']
            : []
        : ['x', 'y', 'scaleX', 'scaleY', 'opacity', 'rotation']
      if (!keys.includes(name) || (v !== null && !Number.isFinite(v))) throw Error('无效通道或值：' + name)
      return { tr: lookup(l, pin?.id, name as Channel), v }
    })
    override(changes)
  }
  const setParams = (id: string, values: Record<string, number | null>) => {
    const l = layerBy(shotFrame(p, time).p, id)
    const pr = l.live?.program
    if (!pr) throw Error('不是程序层：' + id)
    const changes = Object.entries(values).map(([name, v]) => {
      const param = pr.parameters[name]
      if (
        !Object.hasOwn(pr.parameters, name) ||
        (v !== null &&
          (!Number.isFinite(v) || (!param.autoMin && v < param.min) || (!param.autoMax && v > param.max)))
      )
        throw Error('无效的程序参数或值：' + name)
      return { tr: param.track, v }
    })
    override(changes)
  }
  const anchor = (id: string, name: string, world = false) => {
    if (disposed) throw Error('播放器已释放')
    const frame = requireFrame(p, opts.interpolate === false ? Math.floor(time) : time)
    const l = layerBy(frame.p, id),
      key = partFrames.get(l)?.points.get(name)
    if (!key) return null
    return world ? { ...key.world } : point(transform(l, frame.p, frame.t), key.local.x, key.local.y)
  }
  const setBone = (
    id: string,
    values: Partial<Record<'x' | 'y' | 'rotation' | 'length' | 'ikX' | 'ikY', number | null>>,
  ) => {
    const r = rigOf(shotFrame(p, time).p)
    if (!r) throw Error('当前动作未绑定骨骼')
    const b = byBone(r, id)
    const changes = Object.entries(values).map(([key, v]) => {
      if (v !== null && !Number.isFinite(v)) throw Error('无效骨骼通道值：' + key)
      if (key === 'length' && v !== null && v <= 0) throw Error('骨长比例必须大于零')
      if (key === 'ikX' || key === 'ikY') {
        if (!b.ik?.enabled) throw Error('请先在工程中启用 IK')
        return { tr: key === 'ikX' ? b.ik.x : b.ik.y, v }
      }
      if (key !== 'x' && key !== 'y' && key !== 'rotation' && key !== 'length')
        throw Error('无效骨骼通道：' + key)
      return { tr: b[key], v }
    })
    override(changes)
  }
  function override(changes: { tr: Track; v: number | null }[]) {
    if (disposed) throw Error('播放器已释放')
    for (const { tr, v } of changes) {
      if (v === null) {
        const old = overrides.get(tr)
        if (old) {
          Object.assign(tr, old)
          overrides.delete(tr)
        }
      } else {
        if (!overrides.has(tr)) overrides.set(tr, { ...tr })
        Object.assign(tr, track(v))
      }
    }
    forget()
    invalidatePrograms()
    invalidate(p)
    if (!playing) renderNow()
  }
  function reset() {
    for (const [tr, v] of overrides) Object.assign(tr, v)
    overrides.clear()
    forget()
    invalidatePrograms()
    invalidate(p)
    if (!playing) renderNow()
  }
  function switchAction(id: string, autoplay = playing) {
    if (disposed) throw Error('播放器已释放')
    if (viewOf(p)) throw Error('镜头播放中不能切换源动作，请用 seek 定位')
    const next = productionView(clipProject(root, id), opts.scope)
    pause()
    for (const [tr, v] of overrides) Object.assign(tr, v)
    overrides.clear()
    p = next
    time = 0
    forget()
    invalidatePrograms()
    invalidate(p)
    renderNow()
    if (autoplay) play()
  }
  function dispose() {
    pause()
    ro?.disconnect()
    window.removeEventListener('resize', resize)
    forget()
    invalidatePrograms()
    disposed = true
    dropImages(sheets)
    sources.clear()
  }
  resize()
  if (opts.autoplay !== false) play()
  return {
    play,
    pause,
    seek,
    async preload(progress: (n: number) => void = () => {}) {
      pause()
      const stamp = ++generation
      const next = await makePreview(p, progress, () => stamp !== generation || disposed)
      if (stamp !== generation || disposed) throw Error('预览已变更')
      cache = next
      progress(1)
      return { width: next.w, height: next.h, frames: next.to - next.from, bytes: next.bytes }
    },
    clearPreview: forget,
    set,
    setParams,
    anchor,
    setBone,
    switchAction,
    actions: actions(root).map((c) => ({ ...c.action, frames: c.frames, fps: c.fps })),
    get bones() {
      return (
        rigOf(shotFrame(p, time).p)?.bones.map((b) => ({
          id: b.id,
          name: b.name,
          parent: b.parent,
          ik: !!b.ik?.enabled,
        })) ?? []
      )
    },
    reset,
    resize,
    dispose,
    get frame() {
      return time
    },
    get playing() {
      return playing
    },
    get fps() {
      return p.fps
    },
    get frames() {
      return p.frames
    },
    width: p.width,
    height: p.height,
    get layers() {
      return shotFrame(p, time).p.layers.map(describeLayer)
    },
  }
}
function describeLayer(l: Project['layers'][number]) {
  return {
    id: l.id,
    name: l.name,
    params: l.live?.program ? Object.keys(l.live.program.parameters) : undefined,
    pins: l.pins.map((q) => ({ id: q.id, name: q.name, kind: q.kind })),
  }
}
