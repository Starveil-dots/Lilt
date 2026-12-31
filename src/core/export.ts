import { finishes, gradedBackground } from './ink/grade'
import { strToU8, Zip, ZipPassThrough } from 'fflate'
import type { OutputKind } from '../desktop'
import { type Project, activeCell } from './model'
import { render, releaseRenderSurfaces } from './render'
import { prepareMaterials, materialSources, embedMaterials } from './production/media-state'
import { needsFloat } from './precision'
import { value, fields } from './motion'
import { canvas, dataURL } from './images'
import { workload } from './ink/workload'
import { blurBleed } from './production/look'
import {
  frameFilters,
  layerFilters,
  shutterSamples,
  fullPlane,
  supportsScreenEffects,
} from './production/frame-fx'
import { encodePNG, type Sink, waitFrame } from './png'
import { game } from './game'
import { gifIndices } from './gif'
import { requireScale } from './pixel'
import { requireFrame } from './production/evaluate'
import { readyFrame, viewOf, atSegment, timeline, shotFrame, productionView } from './production/cuts'
import { actions, clipProject } from './clips'
import { looks } from './production/look'
import type { MovieStats, RenderPlan } from './production/movie'
import type { RenderPrefs, VideoInfo } from './production/video'
import { matte } from './production/matte'
import { panelFrames, panelScene, includedLayer } from './production/panel-state'

export interface Options {
  embed?: boolean
  kind: OutputKind
  w: number
  h: number
  depth: 8 | 16
  sample: 1 | 2 | 4
  fps: number
  frames: number
  time: number
  pad: number
  pageSize: number
  columns: number
  background?: string | null
  name: string
  rawSequence?: boolean
  compact?: boolean
  allActions?: boolean
  origin?: [number, number]
  start?: number
  assembled?: boolean
  receipt?: string
  fresh?: boolean
  fast?: boolean
  silent?: boolean
  mode?: RenderPrefs['mode']
  jobs?: number
  quality?: number
  video?: VideoInfo
  audioBitrate?: number
  audioReport?: { peak: number; gain: number; codec: string; bitrate?: string }
  waveRequest?: { documentId: string; revision: number; version: string }
  wave?: import('./production/pcm').WaveDelivery
  warnings?: {
    kind: 'transparent' | 'eviction' | 'cache' | 'empty' | 'size'
    frame: number
    outputFrame: number
    shot?: string
    fill: string
    label: string
  }[]
  autoMatte?: boolean
  language?: 'none' | 'zh' | 'en'
  stats?: MovieStats
  renderPlan?: RenderPlan
}
export type Notify = (t: number, detail: string, frame?: number, total?: number) => void
export const outputNames: Record<OutputKind, string> = {
  png: 'PNG 静帧',
  svg: 'SVG 矢量图',
  sequence: 'PNG 序列',
  mp4: 'MP4 视频',
  mov: 'MOV 透明视频',
  gif: 'GIF 动画',
  game: '游戏精灵包',
  html: 'HTML 播放器',
}
export function settings(p: Project, kind: OutputKind, time = 0): Options {
  const fps = kind === 'gif' ? Math.min(100, p.fps) : p.fps
  return {
    w: p.width,
    h: p.height,
    kind,
    time,
    fps,
    frames: Math.max(1, Math.round((p.frames * fps) / p.fps)),
    name: p.name,
    compact: kind === 'game' && (!!p.pixel || !!p.clips?.length),
    allActions: kind === 'game' && !!p.clips?.length,
    origin: p.origin ?? [p.width / 2, p.pixel ? p.height : p.height / 2],
    depth: kind === 'mov' ? 16 : 8,
    sample: 1,
    columns: 0,
    pad: 0,
    pageSize: Math.max(4096, p.width, p.height),
    autoMatte: kind === 'mp4' && !p.background,
    background: kind === 'mp4' ? (p.background ?? matte(p)) : p.background,
  }
}
export const pngFrame = async (
  p: Project,
  o: Options,
  t: number,
  sink: Sink,
  report: (ratio: number) => void,
  only?: string,
) => {
  await readyFrame(p, t)
  // Evaluate once. All tiles use the very same program results, working
  // precision and view; a tile with no thin strokes must not switch modes.
  const frame =
    o.kind === 'png' ? await workload('transient').sample(p, t, () => requireFrame(p, t)) : requireFrame(p, t)
  return encodePNG(
    o.w,
    o.h,
    o.depth,
    o.sample,
    (ctx, { x, y, sample }) => {
      render(ctx, frame.p, frame.t, {
        view: [(o.w / p.width) * sample, 0, 0, (o.h / p.height) * sample, -x * sample, -y * sample],
        layerOnly: only,
        background: only ? null : o.background,
      })
    },
    sink,
    report,
    needsFloat(frame.p, frame.t, only),
    blurBleed(frame.p, o.w, o.h),
    fullPlane(frame.p),
    supportsScreenEffects(frame.p),
  )
}

async function gif(p: Project, o: Options, write: Sink, report: Notify) {
  if (Math.max(o.w, o.h) > 65535) throw Error('GIF 的单边上限是 65535 像素。大图请用 PNG 序列。')
  const { GIFEncoder } = await import('gifenc')
  const tmp = canvas(o.w, o.h),
    c = tmp.getContext('2d', { willReadFrequently: true })!
  const gif = GIFEncoder({ auto: false })
  for (let i = 0; i < o.frames; i++) {
    const time = (o.start ?? 0) + (i * p.fps) / o.fps
    await readyFrame(p, time)
    render(c, p, time, { background: o.background })
    const { data } = c.getImageData(0, 0, o.w, o.h)
    const { palette, index, transparentIndex } = gifIndices(data)
    const delay = Math.max(1, Math.round(((i + 1) * 100) / o.fps) - Math.round((i * 100) / o.fps)) * 10
    gif.reset()
    if (i === 0) gif.writeHeader()
    gif.writeFrame(index, o.w, o.h, {
      first: i === 0,
      palette,
      transparent: transparentIndex >= 0,
      transparentIndex,
      delay,
      dispose: 2,
      repeat: p.loop ? 0 : -1,
    })
    if (i === o.frames - 1) gif.finish()
    await write(gif.bytes())
    report((i + 1) / o.frames, '编码第 ' + (i + 1) + ' / ' + o.frames + ' 帧')
    await waitFrame()
  }
}
export function rasterLayer(l: Project['layers'][number], p: Project, t: number): boolean {
  if (l.live?.media) return true
  if (layerFilters.has(l) || shutterSamples.has(l)) return true
  const pane = panelFrames.get(l)
  if (pane) {
    if (pane.curl || pane.turn || pane.quad || looks.get(l)?.inks?.length || looks.get(l)?.joint) return true
    const child = panelScene(pane)
    if (
      child.p.pixel ||
      frameFilters.has(child.p) ||
      child.p.layers.some(
        (v) =>
          v.visible &&
          includedLayer(v, child.shown) &&
          (looks.get(v)?.joint ||
            finishes.get(v)?.groups.length ||
            finishes.get(v)?.rims.length ||
            finishes.get(v)?.cuts.length ||
            rasterLayer(v, child.p, child.t)),
      )
    )
      return true
  }
  return !!(
    looks.get(l)?.masks?.some((mask) => {
      const source = p.layers.find((a) => a.id === mask.id)
      return !source || !!source.live?.panel || !!looks.get(source)?.masks?.length || rasterLayer(source, p, t)
    }) ||
    l.image ||
    fields(l, p, t).length ||
    l.pins.some((q) => q.kind === 'blink' && q.enabled && value(q.close, t, p) > 0) ||
    activeCell(l, t).paths.some(
      (a) => a.erase || (a as import('./model').Shape).sprite || a.blend === 'lighter',
    )
  )
}
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
async function svg(source: Project, o: Options, write: Sink, report: Notify) {
  await readyFrame(source, o.time)
  const { p, t } = requireFrame(source, o.time)
  await write(
    strToU8(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${o.w}" height="${o.h}" viewBox="0 0 ${p.width} ${p.height}" preserveAspectRatio="none" stroke-linecap="round" stroke-linejoin="round">\n<title>${esc(p.name)}</title>\n`,
    ),
  )
  const bg = gradedBackground(p, o.background)
  if (bg && !frameFilters.has(p)) await write(strToU8(`<rect width="100%" height="100%" fill="${bg}"/>\n`))
  const layers = p.layers.filter((l) => l.visible)
  const { vectorLayer, vectorJoin } = await import('./production/vector')
  const joints = (l: Project['layers'][number]) => {
    const joint = looks.get(l)?.joint
    return joint ? layers.filter((v) => joint.layers.includes(v.id) && value(v.opacity, t, p) > 0) : []
  }
  if (
    frameFilters.has(p) ||
    layers.some((l) => {
      if (finishes.get(l)?.groups.length || finishes.get(l)?.rims.length || finishes.get(l)?.cuts.length)
        return true
      const parts = joints(l)
      return (
        parts.length >= 2 &&
        (layers.indexOf(parts.at(-1)!) - layers.indexOf(parts[0]) + 1 > parts.length ||
          parts.some(
            (a) =>
              a.blend !== 'source-over' ||
              value(a.opacity, t, p) < 100 ||
              looks.get(a)?.masks?.length ||
              rasterLayer(a, p, t),
          ))
      )
    })
  ) {
    // A continuous outline combines multiple layers. Embed the joined
    // composition once; exporting each limb on its own reintroduces seams.
    const blocks: Uint8Array[] = []
    await pngFrame(
      source,
      frameFilters.has(p) ? o : { ...o, background: null },
      o.time,
      async (b) => {
        blocks.push(b)
      },
      (r) => report(r, '嵌入连续轮廓'),
    )
    const src = await dataURL(new Blob(blocks as BlobPart[], { type: 'image/png' }))
    await write(strToU8(`<image width="${p.width}" height="${p.height}" href="${src}"/></svg>`))
    return
  }
  for (const [i, l] of layers.entries()) {
    const mode = l.blend === 'source-over' ? 'normal' : l.blend === 'lighter' ? 'plus-lighter' : l.blend
    const meta = `id="layer-${esc(l.id)}" aria-label="${esc(l.name)}" style="mix-blend-mode:${mode}"`
    if (rasterLayer(l, p, t)) {
      const blocks: Uint8Array[] = []
      const single = { ...p, production: undefined }
      await pngFrame(
        single,
        o,
        t,
        async (d) => {
          blocks.push(d)
        },
        (r) => report((i + r) / layers.length, '嵌入位图层 · ' + l.name),
        l.id,
      )
      const src = await dataURL(new Blob(blocks as BlobPart[], { type: 'image/png' }))
      await write(
        strToU8(
          `<image ${meta} width="${p.width}" height="${p.height}" preserveAspectRatio="none" href="${src}"/>\n`,
        ),
      )
    } else {
      const limbs = joints(l)
      if (limbs.length >= 2 && limbs[0] === l) await write(strToU8(vectorJoin(limbs, p, t, i)))
      await write(strToU8(vectorLayer(l, p, t, i, meta, limbs.length >= 2)))
    }
    report((i + 1) / layers.length, '导出图层 · ' + l.name)
  }
  await write(strToU8('</svg>\n'))
}
async function sequence(p: Project, o: Options, write: Sink, report: Notify) {
  const native = o.rawSequence ? undefined : window.lilt
  const zipFrames = o.kind === 'sequence' && !native && !o.rawSequence
  const queue: Uint8Array[] = []
  let fault: Error | undefined
  const zip = zipFrames
    ? new Zip((e, data) => {
        if (e) fault = e
        else queue.push(data)
      })
    : undefined
  const flush = async () => {
    if (fault) throw fault
    for (const d of queue) await write(d)
    queue.length = 0
  }
  for (let i = 0; i < o.frames; i++) {
    const file = zip ? new ZipPassThrough('frame_' + String(i).padStart(6, '0') + '.png') : undefined
    if (zip && file) zip.add(file)
    if (o.kind === 'sequence' && native) await native.nextFrame(i)
    const sink: Sink = file
      ? async (d) => {
          file.push(d)
          await flush()
        }
      : write
    await pngFrame(p, o, (o.start ?? 0) + (i * p.fps) / o.fps, sink, (r) =>
      report((i + r) / o.frames, '绘制第 ' + (i + 1) + ' / ' + o.frames + ' 帧'),
    )
    if (file) {
      file.push(new Uint8Array(), true)
      await flush()
    }
    await waitFrame()
  }
  if (zip) {
    zip.end()
    await flush()
  }
}

async function verifyPrograms(p: Project, o: Options, report: Notify) {
  const meter = workload('transient')
  let last = performance.now()
  const all =
    o.kind === 'game' && o.compact && o.allActions ? actions(p).map((a) => clipProject(p, a.action.id)) : [p]
  for (const scope of all) {
    const view = viewOf(scope),
      start = o.kind === 'game' ? 0 : (o.start ?? 0)
    const n =
      o.kind === 'game' && o.compact ? Math.max(1, Math.round((scope.frames * o.fps) / scope.fps)) : o.frames
    const offset = view?.scope.shot ? timeline(view.root).find((a) => a.shot.id === view.scope.shot)!.start : 0
    if (!view && !scope.layers.some((l) => l.live?.program?.enabled)) continue
    for (let i = 0; i < n; i++) {
      const t = start + (i * scope.fps) / o.fps,
        segment = atSegment(scope, t)
      const name = segment?.shot.name ?? scope.action?.name ?? scope.name
      await readyFrame(scope, t, true)
      if (view && !shotFrame(scope, t).p.layers.some((l) => l.live?.program?.enabled)) continue
      try {
        await meter.sample(
          scope,
          t,
          () => requireFrame(scope, t),
          t,
          (n) => report((0.1 * i) / scope.frames, '预跑第 ' + n + ' 帧'),
        )
      } catch (e) {
        throw Error(name + ' · 全片 ' + ((offset + t) / scope.fps).toFixed(4) + ' 秒 · ' + (e as Error).message)
      }
      if (performance.now() - last > 45) {
        report((0.1 * (i + 1)) / n, '程序预检 · ' + name)
        await waitFrame()
        last = performance.now()
      }
    }
  }
}
export async function exportTo(p: Project, o: Options, sink: Sink, progress: Notify) {
  try {
    return await writeExport(p, o, sink, progress)
  } finally {
    releaseRenderSurfaces()
  }
}
async function writeExport(p: Project, o: Options, sink: Sink, progress: Notify) {
  if (o.w < 1 || o.h < 1 || o.fps <= 0 || o.frames < 1) throw Error('请检查分辨率、帧数和帧率')
  if (o.kind !== 'html' && p.pixel) {
    requireScale(p, o.w, o.h)
    if (o.sample !== 1) throw Error('像素工程不能超采样，请按整数倍输出')
  }
  if (o.assembled && window.lilt && (o.kind === 'mp4' || o.kind === 'mov'))
    return (await import('./production/movie')).assemble(p, o, sink, progress)
  const initial = viewOf(p)?.root ?? p
  await prepareMaterials(initial, true)
  if (
    ['sequence', 'game', 'gif', 'mov', 'mp4'].includes(o.kind) &&
    p.production &&
    (viewOf(p) || [p, ...(p.clips ?? [])].some((a) => a.layers.some((l) => l.live?.program?.enabled)))
  ) {
    await verifyPrograms(p, o, progress)
    const original = progress
    progress = (r, msg) => original(0.1 + 0.9 * r, msg)
  }
  switch (o.kind) {
    case 'html': {
      const { standalone } = await import('./html')
      if (materialSources(initial).some((s) => s.file)) {
        if (!o.embed) throw Error('HTML 不能引用本机素材路径。请勾选内嵌，或使用 render --embed')
        const root = await embedMaterials(initial, (n, total) =>
          progress((n / total) * 0.85, '内嵌素材 ' + n + ' / ' + total),
        )
        return standalone(productionView(root, viewOf(p)?.scope), o.background, sink, progress)
      }
      return standalone(p, o.background, sink, progress)
    }
    case 'png':
      return pngFrame(p, o, o.time, sink, (r) => progress(r, '分块渲染 PNG'))
    case 'svg':
      return svg(p, o, sink, progress)
    case 'game':
      return game(p, o, sink, (r) => progress(r, '绘制精灵图集'))
    case 'gif':
      return gif(p, o, sink, progress)
    case 'sequence':
    case 'mp4':
    case 'mov':
      return sequence(p, o, sink, progress)
    default:
      throw Error('不支持的导出类型')
  }
}
