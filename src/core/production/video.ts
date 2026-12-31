import { expandWindows } from '../ink/panel-archive'
import { prepareMaterials, materialQueue, releaseMaterials, type MediaFeed } from './media-state'
import { type Project } from '../model'
import { render, releaseRenderSurfaces } from '../render'
import { canvas, prepare, dropImages } from '../images'
import { rasterMode, sizeCanvas } from '../deform'
import { floatContext, needsFloat, readPixels } from '../precision'
import { resolvePixels, tilePlan, waitFrame, windowFor, type Sink } from '../png'
import { requireFrame } from './evaluate'
import { productionView, type Scope, shotFrame } from './cuts'
import { sceneKey, embedSources, namespace } from './external'
import { clearPrograms, pendingProgram } from '../ink/program'
import { workload, type Workload } from '../ink/workload'
import type { RasterPath } from '../render'
import type { Options } from '../export'
import { blurBleed } from './look'
import { fullPlane, verifyPlane, supportsScreenEffects } from './frame-fx'
import { matte, opaquePlate } from './matte'
import { Evidence } from './segment-proof'

export type RenderPrefs = { mode: 'auto' | 'gpu' | 'cpu'; jobs: number; quality: number }
export type Pipeline = RenderPrefs & {
  canvas: 'gpu' | 'cpu'
  encoder: 'h264_nvenc' | 'libx264' | 'prores_ks' | 'webcodecs'
  adapter: string
  reason?: string
  format: 'h264' | 'rgba' | 'rgba64be'
  bitrate?: number
  quantizer?: number
}
export type VideoInfo = Pipeline & {
  compositing: 'adaptive' | 'float16' | 'fast'
  raster: RasterReport
  stages: { preflight: number; paintEncode: number; assemble: number; setup: number }
  processes: number
  rendererPids: number[]
  samples: number
  seconds: number
}
export type FrameJob = {
  feeds?: MediaFeed[]
  track?: string[]
  fast?: boolean
  name: string
  start: number
  frames: number
  w: number
  h: number
  clock: number
  fps: number
  sample: number
  background?: string | null
  autoMatte?: boolean
  paletteMatte?: boolean
  pipeline: Pipeline
  scope: Scope
  movieStart: number
  language?: 'none' | 'zh' | 'en'
}
function config(w: number, h: number, fps: number, bitrate?: number): VideoEncoderConfig {
  return {
    codec: w * h * fps > 1920 * 1080 * 60 ? 'avc1.640034' : 'avc1.64002a',
    width: w,
    height: h,
    framerate: fps,
    hardwareAcceleration: 'prefer-hardware',
    ...(bitrate ? { bitrate, bitrateMode: 'variable' as const } : { bitrateMode: 'quantizer' as const }),
    // Segments are joined without transcoding; keep packets in display order.
    latencyMode: 'realtime',
    avc: { format: 'annexb' },
  }
}
export async function decide(o: Options, previous?: Pipeline, failure?: string): Promise<Pipeline> {
  const api = window.lilt!.movie
  const prefs = (await api('settings')) as RenderPrefs
  const { w, h, fps, depth, sample } = o
  const mode = o.mode ?? prefs.mode,
    quality = o.quality ?? prefs.quality,
    jobs = o.jobs ?? prefs.jobs
  const common = { mode, quality, jobs }
  const format = depth === 16 ? 'rgba64be' : 'rgba'
  const cpu = (reason?: string): Pipeline => ({
    ...common,
    canvas: 'cpu',
    adapter: 'CPU',
    encoder: o.kind === 'mov' ? 'prores_ks' : 'libx264',
    format,
    reason,
  })
  if (mode === 'cpu') return cpu()
  if (previous && previous.encoder !== 'webcodecs') return cpu(failure)
  const dev = (await api('device')) as { canvas: boolean; hardware: boolean; adapter: string }
  if (!dev.canvas) return cpu('没有可用的显卡画布')
  const shared = { ...common, canvas: depth === 16 ? ('cpu' as const) : ('gpu' as const), adapter: dev.adapter }
  if (o.kind === 'mov')
    return { ...shared, format, encoder: 'prores_ks', reason: '透明 MOV 用 ProRes 4444 编码' }
  // Some drivers advertise AVC support even below the encoder's actual
  // block limit. A failing attempt would waste a render and invalidate
  // every later cache plan. Check this device/size before the first shot.
  const unusual = w < 256 || h < 128 || w > 4096 || h > 4096
  const nvenc = () => api('nvenc', unusual ? { w, h } : undefined)
  if (unusual && /NVIDIA/i.test(dev.adapter) && !(await nvenc()))
    return cpu('当前尺寸不支持显卡 AVC 编码，已按原尺寸用 CPU 编码')
  if (
    !previous &&
    dev.hardware &&
    w % 2 === 0 &&
    h % 2 === 0 &&
    w <= 4096 &&
    h <= 4096 &&
    sample === 1 &&
    depth === 8 &&
    typeof VideoEncoder !== 'undefined'
  ) {
    const supports = async (settings: VideoEncoderConfig) => {
      try {
        const r = await VideoEncoder.isConfigSupported(settings)
        return r.supported && r.config?.bitrateMode === settings.bitrateMode
      } catch {
        return false
      }
    }
    // Calibrate the existing quality scale to hardware QP, not x264 CRF.
    // 22 → 31 keeps the fast-motion sample near its former size; 8 → 12
    // is still available for a fine master. Static frames spend fewer bits.
    if (await supports(config(w, h, fps)))
      return {
        ...shared,
        format: 'h264',
        encoder: 'webcodecs',
        quantizer: quality + Math.min(9, Math.round(quality / 2)),
      }
    if (await nvenc())
      return { ...shared, format, encoder: 'h264_nvenc', reason: '显卡直编不支持逐帧量化，改用 NVENC 恒定质量' }
    const bitrate = Math.round(
      Math.max(650000, Math.min(230000000, w * h * fps * 0.049 * 2 ** ((18 - quality) / 6))),
    )
    if (await supports(config(w, h, fps, bitrate)))
      return {
        ...shared,
        format: 'h264',
        encoder: 'webcodecs',
        bitrate,
        reason: '显卡不支持逐帧量化，使用可变码率',
      }
  }
  if (await nvenc()) return { ...shared, format, encoder: 'h264_nvenc', reason: failure }
  return cpu(failure ?? '显卡编码不可用，整片已切换至 CPU')
}
export type RasterReport = Record<RasterPath, number> & { layers: Record<string, number> }
export const emptyReport = (): RasterReport => ({
  cpu: 0,
  gpu: 0,
  gpuFloat: 0,
  hybrid: 0,
  layers: Object.create(null),
})
export type SegmentResult = {
  proof?: Record<string, string>
  work: Workload
  raster: RasterReport
  transparent?: TransparentFrame
  paint: number
}
type Sample = (i: number) => Promise<ReturnType<typeof requireFrame>>
export type TransparentFrame = { index: number; fill: string }
// Check the composited frame, not the presence of an alpha channel on an
// individual layer. An eraser may reveal an opaque layer underneath it.
function videoSurface(p: Project, o: FrameJob, raster: RasterReport) {
  let last = -1
  let first: TransparentFrame | undefined
  function draw(
    c: CanvasRenderingContext2D,
    q: Project,
    t: number,
    index: number,
    interior?: [number, number, number, number],
    view?: import('../motion').Matrix,
  ) {
    const check = o.autoMatte && !q.background
    render(c, q, t, {
      view,
      video: {
        fast: o.fast,
        route: (route, layers) => {
          if (last === index) return
          last = index
          raster[route]++
          for (const id of layers) raster.layers[id] = (raster.layers[id] ?? 0) + 1
        },
      },
      background: o.autoMatte ? (q.background ?? null) : o.background,
    })
    if (!check || (!first && opaquePlate(q, t))) return
    const w = c.canvas.width,
      h = c.canvas.height
    const fill = o.paletteMatte ? matte(p, q) : (o.background ?? matte(p, q))
    if (!first) {
      const data = c.getImageData(...(interior ?? ([0, 0, w, h] as const))).data
      for (let i = 3; i < data.length; i += 4)
        if (data[i] < 255) {
          first = { index, fill }
          break
        }
      if (!first) return
    }
    c.save()
    c.resetTransform()
    c.globalCompositeOperation = 'destination-over'
    c.fillStyle = fill
    c.fillRect(0, 0, w, h)
    c.restore()
  }
  return {
    draw,
    get first() {
      return first
    },
  }
}
async function hardware(
  p: Project,
  o: FrameJob,
  write: Sink,
  progress: (n: number) => void,
  sample: Sample,
  raster: RasterReport,
) {
  const surface = videoSurface(p, o, raster)
  const target = canvas(o.w, o.h)
  const c = target.getContext('2d', { willReadFrequently: false, alpha: !!o.autoMatte })!
  let failure: Error | undefined,
    packets = 0
  let flushed = Promise.resolve()
  const encoder = new VideoEncoder({
    output(packet) {
      const bytes = new Uint8Array(packet.byteLength)
      packet.copyTo(bytes)
      if (Math.abs(Math.round((packets * 1e6) / o.fps) - packet.timestamp) > 1)
        failure = Error('硬件编码输出帧次序不符')
      packets++
      flushed = flushed
        .then(() => write(bytes))
        .catch((e) => {
          failure = e
        })
    },
    error(e) {
      failure = new Error('硬件编码失败：' + e.message, { cause: e })
    },
  })
  try {
    try {
      encoder.configure(config(o.w, o.h, o.fps, o.pipeline.bitrate))
    } catch (e) {
      throw new Error('硬件编码初始化失败：' + (e as Error).message, { cause: e })
    }
    const interval = Math.max(1, Math.round(o.fps * 2))
    for (let i = 0; i < o.frames; i++) {
      if (failure) throw failure
      const { p: q, t } = await sample(i)
      surface.draw(c, q, t, i)
      // Feed the GPU-backed surface directly to WebCodecs. Only the
      // compressed Annex B stream leaves this renderer.
      const frame = new VideoFrame(target, {
        timestamp: Math.round((i * 1e6) / o.fps),
        duration: Math.round(1e6 / o.fps),
      })
      try {
        // Every shot begins independently. Don't force a second intra
        // frame just before a cut that already starts on a key frame.
        const keyFrame = i === 0 || (i % interval === 0 && o.frames - i >= o.fps / 2)
        const options =
          o.pipeline.quantizer === undefined
            ? { keyFrame }
            : { keyFrame, avc: { quantizer: o.pipeline.quantizer } }
        encoder.encode(frame, options)
      } catch (e) {
        throw new Error('硬件编码失败：' + (e as Error).message, { cause: e })
      } finally {
        frame.close()
      }
      if (encoder.encodeQueueSize > 5) {
        await new Promise<void>((resolve) => {
          const unstick = () => {
            clearTimeout(timer)
            encoder.removeEventListener('dequeue', unstick)
            resolve()
          }
          const timer = setTimeout(unstick, 35)
          encoder.addEventListener('dequeue', unstick)
        })
      }
      if (i % 8 === 7) {
        await flushed
        progress((i + 1) / o.frames)
      }
    }
    await encoder.flush().catch((e: Error) => {
      throw failure ?? new Error('硬件编码收尾失败：' + e.message, { cause: e })
    })
    await flushed
    if (failure) throw failure
    if (packets !== o.frames) throw Error('硬件编码丢帧：' + packets + ' / ' + o.frames)
    return surface.first
  } finally {
    if (encoder.state !== 'closed') encoder.close()
    await flushed
    target.width = target.height = 1
  }
}
async function pixels(
  p: Project,
  o: FrameJob,
  write: Sink,
  progress: (n: number) => void,
  sample: Sample,
  raster: RasterReport,
) {
  const surface = videoSurface(p, o, raster)
  const cpu = o.pipeline.canvas === 'cpu',
    depth = o.pipeline.format === 'rgba64be' ? 16 : 8
  const aa = o.sample,
    limit = Math.floor(4096 / aa),
    stride = (o.w * depth) / 2
  const ordinary = canvas(1, 1),
    precise = canvas(1, 1)
  let pending = Promise.resolve()
  async function push(data: Uint8Array) {
    await pending
    pending = write(data)
    pending.catch(() => {})
  }
  try {
    for (let i = 0; i < o.frames; i++) {
      const { p: q, t } = await sample(i)
      const high = depth === 16 || (needsFloat(q, t) && (!o.fast || cpu))
      const target = high ? precise : ordinary
      const ctx = high ? floatContext(target) : target.getContext('2d', { willReadFrequently: cpu })
      if (!ctx) throw Error('无法创建视频渲染画布')
      const {
        side,
        band,
        guard: margin,
      } = high
        ? tilePlan(o.w, o.h, aa, true)
        : { side: limit, band: limit, guard: o.w > limit || o.h > limit ? 2 : 0 }
      const whole = fullPlane(q)
      const bounded = supportsScreenEffects(q)
      const guard = whole ? 0 : side < o.w || band < o.h ? Math.max(margin, blurBleed(q, o.w, o.h)) : margin
      if (whole) {
        verifyPlane(o.w, o.h, aa)
        sizeCanvas(target, o.w * aa, o.h * aa)
        surface.draw(ctx, q, t, i)
      }
      for (let y = 0; y < o.h; y += band) {
        const h = Math.min(band, o.h - y),
          direct = o.w <= side && aa === 1 && depth === 8
        const strip = direct ? undefined : new Uint8Array(stride * h)
        for (let x = 0; x < o.w; x += side) {
          const w = Math.min(side, o.w - x)
          const region = windowFor(o.w, o.h, x, y, w, h, guard, bounded)
          if (!whole) {
            sizeCanvas(target, region.w * aa, region.h * aa)
            surface.draw(
              ctx,
              q,
              t,
              i,
              [region.left * aa, region.top * aa, w * aa, h * aa],
              [(o.w / q.width) * aa, 0, 0, (o.h / q.height) * aa, -region.x * aa, -region.y * aa],
            )
          }
          const pixels = readPixels(
            ctx,
            (whole ? x : region.left) * aa,
            (whole ? y : region.top) * aa,
            w * aa,
            h * aa,
            high && (depth === 16 || aa > 1),
          )
          if (direct) await push(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength))
          else resolvePixels(strip!, stride, x, pixels, w, h, aa, depth, 0)
        }
        if (strip)
          for (let off = 0; off < strip.byteLength; off += 16777216)
            await push(strip.subarray(off, off + 16777216))
      }
      progress((i + 1) / o.frames)
    }
    await pending
    return surface.first
  } finally {
    ordinary.width = ordinary.height = precise.width = precise.height = 1
  }
}
export async function renderVideo(
  p: Project,
  job: FrameJob,
  write: Sink,
  progress: (n: number) => void,
): Promise<SegmentResult> {
  const media = materialQueue(job.frames, (i) => shotFrame(p, job.start + (i * job.clock) / job.fps))
  const meter = workload(undefined, {
      frames: job.frames,
      at: (i) => job.start + (i * job.clock) / job.fps,
      jobs: job.pipeline.jobs,
    }),
    proof = new Evidence(job.track ?? []),
    raster = emptyReport(),
    started = performance.now()
  let tick = started
  // Streaming preflight: hand each verified frame straight to the encoder.
  // A failed segment is never sealed, and the client gets no partial movie.
  const sample: Sample = async (i) => {
    const t = job.start + (i * job.clock) / job.fps
    try {
      if (performance.now() - tick >= 45) {
        progress(i / job.frames)
        await waitFrame()
        progress(i / job.frames)
        tick = performance.now()
      }
      const { p: shot, t: local } = shotFrame(p, t)
      if (media) await media.prepare(i)
      let pending
      while ((pending = pendingProgram(shot, local))) {
        await pending
        if (performance.now() - tick >= 45) {
          progress(i / job.frames)
          await waitFrame()
          tick = performance.now()
        }
      }
      const result = await meter.sample(
        p,
        t,
        () => requireFrame(p, t),
        (job.movieStart + i / job.fps) * job.clock,
        (n) => progress((i + (0.9 * (n + 1)) / Math.max(1, local)) / job.frames),
      )
      await proof.collect(result.p.layers)
      return result
    } catch (e) {
      throw Error(
        job.name + ' · 全片 ' + (job.movieStart + i / job.fps).toFixed(4) + ' 秒 · ' + (e as Error).message,
      )
    }
  }
  rasterMode(job.pipeline.canvas === 'cpu')
  try {
    const run = job.pipeline.encoder === 'webcodecs' ? hardware : pixels
    const transparent = await run(p, job, write, progress, sample, raster)
    await meter.drain()
    const work = meter.result()
    return {
      proof: await proof.finish(job.frames),
      transparent,
      work,
      raster,
      paint: Math.max(0, (performance.now() - started) / 1000 - work.compute),
    }
  } finally {
    rasterMode(false)
    await meter.close()
    await media?.close()
  }
}

export async function renderHelper(job: FrameJob, text: string, write: Sink) {
  clearPrograms()
  const { root, external } = JSON.parse(text) as { root: Project; external?: Project }
  expandWindows(root)
  if (external) expandWindows(external)
  const drop: string[] = []
  try {
    await prepareMaterials(external ?? root, false, job.feeds ?? [])
    if (external) {
      const shot = root.production!.shots.find((s) => s.id === job.scope.shot)!
      const prepared = namespace(external)
      drop.push(...Object.keys(prepared.assets))
      await prepare(prepared)
      embedSources(root, new Map([[sceneKey(shot.external!), prepared]]))
    } else {
      drop.push(...Object.keys(root.assets))
      await prepare(root)
    }
    const p = productionView(root, job.scope)
    let prev = -1
    return await renderVideo(p, job, write, (n) => {
      if (n > prev) window.renderHelper?.progress(n)
      prev = n
    })
  } finally {
    dropImages(drop)
    releaseRenderSurfaces()
    releaseMaterials(external ?? root)
    clearPrograms()
  }
}
