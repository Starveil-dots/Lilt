import { type Project, activeCell } from '../model'
import { transform, fields, value } from '../motion'
import { localPaths } from '../morph'
import { viewOf, atSegment, timeline, readyFrame, type Segment, shotFrame } from './cuts'
import { watchMaterials, feedsFor, revisions, forRecipe } from './media-state'
import { requireFrame } from './evaluate'
import { cacheDescription } from './cache-key'
import type { Sink } from '../png'
import type { Options, Notify } from '../export'
import { mixLevels, soundView } from './audio'
import { matte } from './matte'
import { exportAudio } from '../audio'
import { looks } from './look'
import { grids } from './rigmesh'
import { readScene, prepareEditing } from './external'
import { filmCacheKey } from './shot-clock'
import { actions, clipProject } from '../clips'
import { clipID } from './data'
import {
  decide,
  renderVideo,
  emptyReport,
  type SegmentResult,
  type FrameJob,
  type Pipeline,
  type TransparentFrame,
} from './video'
import { combineRow, type LayerReuse } from '../ink/workload'
import { Evidence, replayable } from './segment-proof'
import { shareWindows } from '../ink/panel-archive'
import { fxIdentity } from './frame-fx'
import { isScreen } from './effect-data'

export type MovieStats = {
  brushWorkers?: number
  encoded: string[]
  reused: string[]
  segments?: { shot: string; from: number; to: number; reused: boolean }[]
  warnings?: string[]
  emptySummary?: { segments: number; skipped: number; missing: number }
  localPrograms?: (LayerReuse & { shot: string })[]
}
type Range = { row?: Segment; start: number; length: number }
type Plan = Range & { key: string; hit: boolean; job: FrameJob }
export type SegmentPlan = {
  shot: string
  name: string
  from: number
  to: number
  filmFrom: number
  filmTo: number
  reused: boolean
  reasons: string[]
  changed: string[]
}
export type RenderPlan = {
  segments: SegmentPlan[]
  encodeFrames: number
  reuseFrames: number
  encoded: string[]
  reused: string[]
}
type Probe = {
  key: string
  hit: boolean
  transparent?: TransparentFrame
  reasons: string[]
  changed: string[]
  verify?: string[]
}
const time = (p: Project, o: Options, i: number) => (o.start ?? 0) + (i * p.fps) / o.fps
function spans(p: Project, o: Options) {
  const list: Range[] = []
  if (!viewOf(p)) return [{ start: 0, length: o.frames }]
  for (let i = 0; i < o.frames; i++) {
    const row = atSegment(p, time(p, o, i))!
    const last = list.at(-1)
    if (row === last?.row) last.length++
    else list.push({ row, start: i, length: 1 })
  }
  return list
}
function recipe(p: Project) {
  const b = p.production,
    id = clipID(p),
    needed = new Set([id])
  for (const clip of needed)
    for (const row of [...(b?.strips ?? []), ...(b?.angles ?? [])])
      if (row.clip === clip) needed.add(row.source)
  const rows = actions(p)
    .filter((c) => needed.has(c.action.id))
    .map((c) => ({
      id: c.action.id,
      fps: c.fps,
      frames: c.frames,
      loop: c.loop,
      layers: c.action.id === id ? c.layers.map(forRecipe) : c.layers,
    }))
  const art = new Set<string>(),
    code = new Set<string>(),
    images = new Set<string>()
  for (const q of rows)
    for (const l of q.layers) {
      for (const k of l.live?.cards ?? []) art.add(k.art)
      for (const pin of l.pins) for (const key of [pin.closed, pin.half]) if (key) art.add(key)
      for (const v of Object.values(l.live?.program?.uses ?? {})) art.add(v)
      for (const k of l.live?.program?.modules ?? []) code.add(k)
      if (l.image) images.add(l.image.asset)
      for (const im of Object.values(l.live?.program?.images ?? {})) images.add(im.asset)
    }
  const f = b?.flat
  const effects = b?.effects?.filter((v) => needed.has(v.clip) && !isScreen(v.type))
  return {
    rows,
    palette: p.pixel,
    width: p.width,
    height: p.height,
    background: p.background,
    images: [...images].map((k) => [k, p.assets[k], p.tileNames?.[k]]),
    voices: b?.voices
      ?.filter((v) => needed.has(v.clip))
      .map((v) => [v.clip, v.speaker, v.from, v.values, v.closed]),
    clips: [...needed].map((k) => [k, b?.rigs?.[k], b?.cameras[k], f?.beats[k], f?.songStarts?.[k]]),
    layers: effects?.length ? effects : undefined,
    turns: b?.turns?.filter((v) => needed.has(v.clip)),
    angles: b?.angles?.filter((v) => needed.has(v.clip)),
    strips: b?.strips?.filter((v) => needed.has(v.clip)),
    exposures: b?.exposures.filter((v) => needed.has(v.clip)),
    colors: f?.colors,
    art: f?.drawings.filter((v) => art.has(v.id)),
    code: f?.modules?.filter((v) => code.has(v.id)),
  }
}
async function signature(p: Project, o: Options, r: Range, job: FrameJob) {
  const s = r.row?.shot,
    root = viewOf(p)?.root ?? p,
    f = root.production?.flat
  const pipe = job.pipeline
  let media
  if (!s?.external && clipProject(root, s?.clip).layers.some((l) => !!l.live?.media)) {
    media = []
    for (let i = 0; i < r.length; i++) {
      const frame = shotFrame(p, time(p, o, r.start + i))
      media.push(await revisions(frame.p, frame.t, s?.hidden))
    }
  }
  const attrs = {
    engine: 11,
    media,
    fx: s?.external
      ? undefined
      : fxIdentity(p, clipProject(root, s?.clip), r.length, (i) => time(p, o, r.start + i)),
    fast: !!o.fast,
    kind: o.kind,
    w: o.w,
    h: o.h,
    fps: o.fps,
    len: r.length,
    aa: o.sample,
    depth: o.depth,
    bg: o.background,
    autoMatte: job.autoMatte,
    paletteMatte: job.paletteMatte,
    clock: p.fps,
    encoder: pipe.encoder,
    mode: pipe.mode,
    surface: pipe.canvas,
    quality: pipe.quality,
    quantizer: pipe.quantizer,
    rate: pipe.bitrate,
    device: pipe.adapter,
    grade: f?.grades.filter((g) => (g.shot ? g.shot === s?.id : g.clip === (s?.clip ?? clipID(p)))),
    film: r.row ? filmCacheKey(root, r.row, job.movieStart - job.start / job.clock) : f?.film,
    language: job.language,
    panelClock: (
      s?.external
        ? s.external.usesFilmFrames
        : clipProject(root, s?.clip).layers.some((l) => l.live?.panel?.clock === 'film')
    )
      ? job.movieStart
      : undefined,
    captions: job.language !== 'none' ? f?.subtitles : undefined,
  }
  const options = s && {
    source: s.clip,
    from: s.from,
    to: s.to,
    reverse: s.reverse,
    speed: s.speed,
    hidden: s.hidden,
    overrides: s.overrides,
    camera: s.camera,
    songStart: s.songStart,
    inherit: s.inheritBeat,
  }
  if (s?.external)
    return cacheDescription({
      attrs,
      asset: s.external.asset,
      version: s.external.version,
      options,
      archive: s.external.embedded ? root.production?.packed?.[s.external.embedded] : undefined,
      phase: job.start,
    })
  const base = clipProject(root, s?.clip)
  // Never sample a program just to look up a cached shot.
  if (base.layers.some((l) => l.live) || base.production?.flat)
    return cacheDescription({ attrs, options, phase: job.start, active: clipID(base), source: recipe(base) })
  const table: unknown[] = [],
    ids = new Map<unknown, number>()
  function ref(item: unknown) {
    if (!ids.has(item)) {
      ids.set(item, table.length)
      table.push(item)
    }
    return ids.get(item)
  }
  const frames = []
  for (let i = 0; i < r.length; i++) {
    const { p: q, t } = requireFrame(p, time(p, o, r.start + i))
    frames.push([
      q.width,
      q.height,
      q.background,
      ref(q.pixel),
      q.layers.map((l) => {
        const cel = activeCell(l, t)
        return [
          l.id,
          l.visible,
          l.pixel,
          l.blend,
          value(l.opacity, t, q),
          transform(l, q, t),
          fields(l, q, t),
          looks.get(l),
          grids.get(l),
          l.pins
            .filter((pin) => pin.enabled && pin.kind === 'blink')
            .map((pin) => [
              pin.x,
              pin.y,
              pin.rx,
              pin.ry,
              pin.angle,
              pin.mask,
              pin.skin,
              pin.lash,
              pin.flatInk,
              pin.closed,
              pin.half,
              pin.flip,
              pin.retouch,
              value(pin.close, t, q),
            ]),
          l.image ? [l.image, cel.tile, ref(q.assets[l.image.asset])] : null,
          ref(localPaths(l, q, t, cel)),
        ]
      }),
    ])
  }
  return cacheDescription({ attrs, frames, table })
}
function parameters(p: Project, o: Options, r: Range, pipeline: Pipeline): FrameJob {
  const view = viewOf(p),
    row = r.row,
    local = time(p, o, r.start) - (row?.start ?? 0)
  const offset =
    row && view?.scope.shot
      ? timeline(view.root).find((x) => x.shot.id === row.shot.id)!.start
      : (row?.start ?? 0)
  return {
    name: row?.shot.name ?? p.name,
    fast: o.fast,
    start: local,
    frames: r.length,
    clock: p.fps,
    fps: o.fps,
    w: o.w,
    h: o.h,
    sample: o.sample,
    background: o.background,
    autoMatte: o.autoMatte,
    paletteMatte: o.autoMatte && o.background === matte(p),
    pipeline,
    scope: row ? { shot: row.shot.id, language: o.language } : { language: o.language },
    movieStart: (offset + local) / p.fps,
    language: o.language ?? view?.scope.language ?? p.production?.flat?.language ?? 'none',
  }
}
function stripped(p: Project) {
  return {
    ...p,
    notes: undefined,
    sounds: undefined,
    audio: undefined,
    production: p.production
      ? { ...p.production, packed: undefined, music: 'none', audio: undefined, links: undefined }
      : undefined,
    clips: p.clips?.map((c) => ({ ...c, audio: undefined })),
  }
}
async function payload(p: Project, r: Plan) {
  const root = viewOf(p)?.root ?? p
  const e = r.row?.shot.external
  if (e) {
    const shell = {
      ...stripped(root),
      assets: {},
      layers: [],
      clips: root.clips?.map((c) => ({ ...c, audio: undefined, layers: [] })),
    }
    return JSON.stringify({ root: shell, external: shareWindows(stripped(await readScene(root, e))) })
  }
  return JSON.stringify({ root: shareWindows(stripped(root)) })
}
async function plannedRanges(p: Project, o: Options, pipe: Pipeline) {
  const shots = spans(p, o),
    list: Range[] = []
  const root = viewOf(p)?.root ?? p
  for (const span of shots) {
    const external = span.row?.shot.external
    const parallel = shots.length < pipe.jobs && span.length >= Math.max(4, pipe.jobs)
    let n = span.length > 180 ? Math.ceil(span.length / 90) : 1
    if (parallel || n > 1) {
      const source = external ? await readScene(root, external) : clipProject(root, span.row?.shot.clip)
      // Stateful brushes may not start halfway through their history on
      // another VM. A single serial lane can still seal long sequences.
      const ordered = source.layers.some((l) => l.live?.program?.enabled && l.live.program.sequence)
      if (ordered) {
        if (pipe.jobs > 1) n = 1
      } else if (parallel) {
        const lanes = Math.ceil(pipe.jobs / shots.length)
        n = Math.max(lanes, Math.ceil(n / lanes) * lanes)
      }
    }
    for (let i = 0; i < n; i++) {
      const offset = Math.floor((i * span.length) / n)
      list.push({
        ...span,
        start: span.start + offset,
        length: Math.floor(((i + 1) * span.length) / n) - offset,
      })
    }
  }
  return list
}
async function inspectSegments(p: Project, o: Options, report: Notify, pipe: Pipeline, preview: boolean) {
  const verifyMedia = await watchMaterials(viewOf(p)?.root ?? p)
  const movie = window.lilt!.movie,
    base = { kind: o.kind, fps: o.fps }
  const list = await plannedRanges(p, o, pipe),
    stats: MovieStats = (o.stats = { encoded: [], reused: [] })
  const segmentsDone: NonNullable<MovieStats['segments']> = []
  const byShot = new Map<string, boolean>()
  const todo: Plan[] = [],
    all: Plan[] = [],
    planned = new Set<string>()
  const transparency = new Map<string, TransparentFrame>()
  const segments: SegmentPlan[] = []
  let completed = 0
  for (const [i, r] of list.entries()) {
    const job = parameters(p, o, r, pipe),
      id = r.row?.shot.id ?? clipID(p)
    const weight = preview ? 1 : 0.02
    report((weight * i) / list.length, '核对 ' + job.name)
    const root = viewOf(p)?.root ?? p
    if (root.production?.flat?.film && r.row?.shot.external) await prepareEditing(r.row.shot.external, root)
    if (!r.row?.shot.external) {
      const scene = clipProject(root, r.row?.shot.clip)
      job.track = replayable(scene)
      const feeds = feedsFor(scene)
      if (feeds.length) job.feeds = feeds
    }
    const identity = await signature(p, o, r, job)
    const options = {
      ...base,
      track: job.track,
      slot: JSON.stringify([root.production?.id ?? root.name, id, job.start, job.language, o.kind]),
      frames: r.length,
      fresh: o.fresh,
      w: o.w,
      h: o.h,
      encoder: pipe.encoder,
      quality: pipe.quality,
      format: pipe.format,
    }
    const call = async (proof?: Record<string, string>) =>
      (await movie(preview ? 'probe' : 'start', { ...options, proof }, identity)) as Probe
    let meta = await call()
    if (meta.verify) {
      const evidence = new Evidence(meta.verify)
      const proof = await evidence.check(
        p,
        r.length,
        (frame) => time(p, o, r.start + frame),
        (frame) =>
          report(
            (weight * (i + frame / r.length)) / list.length,
            '验证局部改动 · ' + job.name,
            frame,
            r.length,
          ),
      )
      meta = await call(proof ?? {})
    }
    if (!meta.key) throw Error('镜头缓存状态已变化，请重新检查')
    if (meta.transparent) transparency.set(meta.key, meta.transparent)
    const item = { ...r, ...meta, job }
    all.push(item)
    const reused = meta.hit || planned.has(meta.key)
    segments.push({
      shot: id,
      name: job.name,
      from: r.start,
      to: r.start + r.length,
      filmFrom: job.movieStart * job.clock,
      filmTo: (job.movieStart + r.length / job.fps) * job.clock,
      reused,
      reasons: !meta.hit && reused ? ['shared'] : meta.reasons,
      changed: meta.changed,
    })
    segmentsDone.push({ shot: id, from: item.start, to: item.start + item.length, reused })
    byShot.set(id, (byShot.get(id) ?? true) && reused)
    if (reused) completed += item.length
    else {
      todo.push(item)
      planned.add(meta.key)
    }
  }
  for (const [id, hit] of byShot) (hit ? stats.reused : stats.encoded).push(id)
  if (list.length > byShot.size) stats.segments = segmentsDone
  o.renderPlan = {
    segments,
    encodeFrames: o.frames - completed,
    reuseFrames: completed,
    encoded: stats.encoded,
    reused: stats.reused,
  }
  return { stats, segmentsDone, todo, all, transparency, completed, verifyMedia }
}
export async function planMovie(p: Project, o: Options, report: Notify) {
  if (!window.lilt || !['mp4', 'mov'].includes(o.kind)) throw Error('重渲预估仅用于桌面版 MP4 / MOV')
  const pipe = await decide(o)
  await inspectSegments(p, o, report, pipe, true)
  return o.renderPlan!
}
async function attempt(p: Project, o: Options, write: Sink, report: Notify, pipe: Pipeline) {
  const start = performance.now(),
    raster = emptyReport()
  const stages = { preflight: 0, paintEncode: 0, assemble: 0, setup: 0 }
  const movie = window.lilt!.movie
  const planned = await inspectSegments(p, o, report, pipe, false)
  const { stats, segmentsDone, todo, all, transparency } = planned
  let { completed } = planned
  const slots = Math.min(todo.length, pipe.jobs)
  const pids = new Set<number>()
  const inProgress = new Map<string, number>()
  const byKey = new Map(todo.map((v) => [v.key, v]))
  let index = 0,
    fault: unknown
  const progress = (item: Plan, n: number) => {
    if (fault) throw fault
    inProgress.set(item.key, n * item.length)
    const count = completed + [...inProgress.values()].reduce((a, b) => a + b, 0)
    report(
      0.02 + (0.93 * count) / o.frames,
      '逐帧检查与编码 · ' + item.job.name + ' · ' + slots + ' 路',
      count,
      o.frames,
    )
  }
  const release = window.lilt!.onSegment((key, n) => {
    const item = byKey.get(key)
    if (item && inProgress.has(key))
      try {
        progress(item, n)
      } catch (e) {
        fault ??= e
      }
  })
  const notices = new Set<string>()
  const store = (shot: string, entry: SegmentResult) => {
    if (entry.work.workers) stats.brushWorkers = Math.max(stats.brushWorkers ?? 0, entry.work.workers)
    stages.preflight += entry.work.compute
    stages.paintEncode += entry.paint
    const loss = entry.work.dropped
    if (loss.frames || loss.boxes) notices.add('内存达到预算，已回收旧矢量帧或闲置沙箱；可按段复用磁盘缓存')
    if (entry.work.cacheError) notices.add(entry.work.cacheError)
    for (const row of entry.work.rows) {
      const rows = (stats.localPrograms ??= [])
      const existing = rows.find((v) => v.shot === shot && v.layer === row.layer)
      if (existing) combineRow(existing, row)
      else rows.push({ shot, ...row })
      if (row.warning) notices.add(row.layer + '：' + row.warning)
    }
    for (const mode of ['cpu', 'gpu', 'gpuFloat', 'hybrid'] as const) raster[mode] += entry.raster[mode]
    for (const [name, n] of Object.entries(entry.raster.layers))
      raster.layers[name] = (raster.layers[name] ?? 0) + n
  }
  const processSlot = async (slot: number) => {
    while (!fault && index < todo.length) {
      const item = todo[index++]
      const { job, length, key } = item
      progress(item, 0)
      let result: SegmentResult
      if (!slot) {
        const at = time(p, o, item.start)
        await readyFrame(p, at)
        result = await renderVideo(
          p,
          { ...job, start: at },
          async (bytes) => {
            if (fault) throw fault
            await movie('encode', { key }, bytes)
          },
          (n) => progress(item, n),
        )
      } else {
        const other = (await movie(
          'helper',
          { slot, key, meta: job },
          await payload(p, item),
        )) as SegmentResult & { pid: number }
        pids.add(other.pid)
        result = other
      }
      if (fault) break
      const { transparent } = result
      if (transparent) transparency.set(key, transparent)
      store(item.row?.shot.id ?? clipID(p), result)
      const seal = performance.now()
      await movie('seal', { key, transparent, proof: result.proof })
      stages.paintEncode += (performance.now() - seal) / 1000
      inProgress.delete(key)
      completed += length
      report(0.02 + (0.93 * completed) / o.frames, '已封存 · ' + job.name, completed, o.frames)
    }
  }
  stages.setup = (performance.now() - start) / 1000
  try {
    await Promise.all(
      Array.from({ length: slots }, (_, i) =>
        processSlot(i).catch((e) => {
          fault ??= e
        }),
      ),
    )
  } finally {
    release()
  }
  if (fault) throw fault
  await planned.verifyMedia?.()
  const empty = { segments: 0, skipped: 0, missing: 0 }
  const missing = new Map<string, { from: number; count: number }>()
  for (const row of stats.localPrograms ?? []) {
    empty.skipped += row.skipped
    empty.missing += row.missing
    if (row.missing && row.firstMissing !== undefined) {
      const item = missing.get(row.layer) ?? { from: Infinity, count: 0 }
      item.count += row.missing
      item.from = Math.min(item.from, row.firstMissing)
      missing.set(row.layer, item)
    } else if (
      !row.declared &&
      !row.skipped &&
      segmentsDone.filter((q) => q.shot === row.shot).every((q) => !q.reused)
    )
      empty.segments++
  }
  if (empty.segments || empty.skipped || empty.missing) stats.emptySummary = empty
  if (missing.size)
    stats.warnings = [...missing].map(
      ([id, m]) => id + '：出场窗内有 ' + m.count + ' 次采样为空，首处 F' + Number(m.from.toFixed(3)),
    )
  if (empty.segments) notices.add(empty.segments + ' 个程序层镜段没有图形、接点或标记（已汇总）')
  if (notices.size) stats.warnings = [...(stats.warnings ?? []), ...notices]
  const mixStart = performance.now()
  report(0.958, '混音与拼接 · 复用 ' + stats.reused.length + ' 镜', o.frames, o.frames)
  const warned = new Set<string>()
  o.warnings = all.flatMap((item) => {
    const hit = transparency.get(item.key)
    const id = item.row?.shot.id ?? clipID(p)
    if (!hit || warned.has(id)) return []
    warned.add(id)
    const outputFrame = item.start + hit.index,
      frame = time(p, o, outputFrame)
    return [
      {
        kind: 'transparent' as const,
        frame,
        outputFrame,
        shot: item.row?.shot.id,
        fill: hit.fill,
        label: '第 ' + Number(frame.toFixed(4)) + ' 帧起有透明区，MP4 已填 ' + hit.fill,
      },
    ]
  })
  const audioView = o.silent ? undefined : await soundView(p)
  const audio = audioView && exportAudio(audioView)
  const info = audio && audioView && (await mixLevels(audioView))
  if (o.waveRequest) {
    if (!audio) throw Error('没有可旁交的声音，请先启用音轨')
    const { matchWave } = await import('./pcm')
    o.wave = await matchWave(audio, (o.start ?? 0) / p.fps, {
      ...o.waveRequest,
      sourceFps: p.fps,
      firstFrame: Number((all[0].job.movieStart * p.fps).toFixed(8)),
      frames: o.frames,
      fps: o.fps,
    })
  }
  o.audioReport = info
    ? {
        ...info,
        codec: o.kind === 'mp4' ? 'aac' : 'pcm_s16le',
        bitrate: o.kind === 'mp4' ? (o.audioBitrate ?? 192) + 'k' : undefined,
      }
    : undefined
  const segments = all.map((r) => ({ key: r.key, frames: r.length }))
  const selection = viewOf(p)?.scope
  const partial = o.start || o.frames !== Math.round((p.frames * o.fps) / p.fps)
  const { size: total, receipt } = (await movie(
    'assemble',
    {
      kind: o.kind,
      fps: o.fps,
      segments,
      language: o.language,
      scope: partial ? 'range' : selection?.film ? 'film' : selection?.shot ? 'shot' : 'action',
      frames: o.frames,
      audioBitrate: o.audioBitrate,
      offset: o.wave ? 0 : (audio?.offset ?? 0) + (o.start ?? 0) / p.fps,
    },
    o.wave?.data ?? audio?.data,
  )) as { size: number; receipt: string }
  let n = 0
  while (n < total) {
    const chunk = (await movie('read')) as Uint8Array
    if (!chunk.byteLength) throw Error('成片写出不完整')
    await write(chunk)
    n += chunk.byteLength
    report(0.97 + (0.03 * n) / total, '写出整片', o.frames, o.frames)
  }
  o.receipt = receipt
  stages.assemble = (performance.now() - mixStart) / 1000
  return { processes: slots ? pids.size + 1 : 0, rendererPids: [...pids], raster, stages }
}
export async function assemble(p: Project, o: Options, write: Sink, report: Notify) {
  const api = window.lilt!.movie
  const start = performance.now()
  let pipe = await decide(o)
  for (;;) {
    try {
      const before = (performance.now() - start) / 1000
      const result = await attempt(p, o, write, report, pipe)
      result.stages.setup += before
      o.video = {
        ...pipe,
        ...result,
        compositing: o.depth === 16 ? 'float16' : o.fast ? 'fast' : 'adaptive',
        samples: o.frames,
        seconds: (performance.now() - start) / 1000,
      }
      return
    } catch (e) {
      const why = String((e as Error).message)
      if (
        (pipe.canvas !== 'gpu' && pipe.encoder !== 'h264_nvenc') ||
        !/硬件编码|VideoEncoder|EncodingError|编码失败|h264_nvenc|EPIPE|GPU 画布/.test(why)
      )
        throw e
      report(0, '显卡编码不可用，整片重新选择统一的渲染方式')
      pipe = await decide(o, pipe, why.slice(-260))
    } finally {
      await api('reset')
    }
  }
}
