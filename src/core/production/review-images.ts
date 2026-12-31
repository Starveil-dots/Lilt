import { z } from 'zod'
import { type Project, blank, uid } from '../model'
import { clipProject, layerBy } from '../clips'
import { snapshot } from '../render'
import { canvas, dropImages, prepare } from '../images'
import { pixelizeLegacy } from '../pixel'
import { readStored } from './references'
import { book, clipID } from './data'
import { embedSources, namespace } from './external'
import { readyFrame, shotFrame, productionView, type Scope } from './cuts'
import { requireFrame } from './evaluate'
import { workload } from '../ink/workload'
import { waitFrame } from '../png'
import { inkPick, scopedImage } from './review-lens'
import { fields, transform, value } from '../motion'
import { localPaths } from '../morph'
import { looks } from './look'
import { finishes } from '../ink/grade'
import { grids } from './rigmesh'
import { drivesScene } from '../ink/program'
import { layerFilters, shutterSamples } from './frame-fx'
type Progress = (n: number, stage: string, frame: number, total: number) => void
const box = z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])
const frameOpt = z.object({
  times: z.array(z.number().nonnegative()).min(1).optional(),
  from: z.number().int().nonnegative().optional(),
  to: z.number().int().positive().optional(),
  count: z.number().int().positive().optional(),
  width: z.number().int().positive().max(32767).optional(),
  cols: z.number().int().positive().optional(),
  region: box.optional(),
  layer: z.string().optional(),
  ink: inkPick.optional(),
})
const compareOpt = frameOpt.extend({
  allow: z.tuple([z.int().nonnegative(), z.int().positive()]).optional(),
  tolerance: z.number().nonnegative().max(255).default(0),
  exclude: z.array(box).default([]),
  sheet: z.boolean().optional(),
})
export function frameList(n: number, options: z.infer<typeof frameOpt>, sheet = false) {
  const { times, from = 0, to = n, count } = options
  if (times && (options.from !== undefined || options.to !== undefined || count !== undefined))
    throw Error('--times 与 --from / --to / --count 请选一种')
  if (times) {
    if (times.some((t) => !Number.isFinite(t) || t < 0 || t >= n))
      throw Error('取图帧超界，有效范围 0 ≤ 帧号 < ' + n)
    return times
  }
  if (to > n || from >= to || (count && count > to - from))
    throw Error('检查抽帧数量或区间，帧号范围 [0,' + n + ')')
  const length = count ?? (sheet ? Math.min(12, to - from) : to - from)
  return Array.from({ length }, (_, i) => from + Math.round((i * (to - from - 1)) / Math.max(1, length - 1)))
}
function board(cols: number, count: number, width: number, sourceW: number, sourceH: number) {
  const w = Math.floor(width / cols),
    h = Math.round((w * sourceH) / sourceW)
  const caption = Math.max(26, Math.min(46, Math.round(w / 16)))
  const height = Math.ceil(count / cols) * (h + caption)
  if (w < 12 || h < 1 || height > 32767 || width > 32767 || width * height > 160000000)
    throw Error('拼图尺寸超出画布，请调整列数、总宽或帧数')
  const image = canvas(width, height),
    c = image.getContext('2d')!
  c.font = Math.round(caption * 0.47) + 'px "Microsoft YaHei UI", sans-serif'
  function place(i: number, tile: HTMLCanvasElement, title: string) {
    const x = (i % cols) * w,
      y = Math.floor(i / cols) * (h + caption)
    c.drawImage(tile, x, y, w, h)
    c.fillStyle = '#151621'
    c.fillRect(x, y + h, w, caption)
    c.fillStyle = '#edf3ff'
    c.fillText(title, x + Math.min(11, w / 8), y + h + caption * 0.67, w * 0.93)
  }
  const png = () => {
    const data = image.toDataURL('image/png')
    if (!data.startsWith('data:image/png;base64,')) throw Error('拼图无法写出，请减少帧数或宽度')
    return data.slice(data.indexOf(',') + 1)
  }
  return { place, png, cellWidth: w, cellHeight: h, caption, width, height, cols }
}
export async function sheet(p: Project, settings: unknown, progress: Progress, titles?: string[]) {
  const o = frameOpt.parse(settings)
  const times = frameList(p.frames, o, true)
  const region = o.region ?? [0, 0, p.width, p.height]
  const grid = board(o.cols ?? Math.min(times.length, 4), times.length, o.width ?? 1600, region[2], region[3])
  const meter = workload('transient')
  let stamp = performance.now()
  for (const [i, t] of times.entries()) {
    await readyFrame(p, t)
    const f = await meter.sample(p, t, () => requireFrame(p, t))
    const layer = o.layer ? layerBy(shotFrame(p, t).p, o.layer).id : undefined
    const tile = scopedImage(f.p, f.t, Math.max(grid.cellWidth, grid.cellHeight), layer, region, o.ink)
    grid.place(i, tile, titles?.[i] ?? 'F ' + t)
    progress((i + 1) / times.length, '绘制拼图', i + 1, times.length)
    if (performance.now() - stamp >= 40) {
      await waitFrame()
      stamp = performance.now()
    }
  }
  const { place: _place, png, ...layout } = grid
  return { times, ...layout, png: png() }
}

// Temporary sources use namespaced image IDs, never replace the editor's
// document and never publish, link, update or detach library entries.
const inputs = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('current') }),
      z.object({ kind: z.literal('project'), text: z.string(), name: z.string() }),
      z.object({ kind: z.literal('png'), text: z.string().startsWith('data:image/png;base64,') }),
    ]),
  )
  .min(1)
export async function reviewInputs(raw: string, keep: string[], current?: Project, action?: string) {
  const files = inputs.parse(JSON.parse(raw))
  const sources: (Project | HTMLCanvasElement)[] = []
  for (const f of files) {
    if (f.kind === 'current') {
      if (!current) throw Error('没有打开工程，请先 open 或指定两个输入文件')
      sources.push(clipProject(current, action))
    } else if (f.kind === 'project') {
      const item = namespace(await readStored(f.text))
      keep.push(...Object.keys(item.assets))
      await prepare(item)
      sources.push(clipProject(pixelizeLegacy(item), action))
    } else {
      const im = new Image()
      im.src = f.text
      await im.decode()
      const out = canvas(im.naturalWidth, im.naturalHeight)
      out.getContext('2d', { willReadFrequently: true })!.drawImage(im, 0, 0)
      sources.push(out)
    }
  }
  return sources
}
export async function orderedFiles(raw: string, keep: string[], scope: Scope) {
  const all = await reviewInputs(raw, keep)
  if (all.some((q) => q instanceof HTMLCanvasElement)) throw Error('顺序检查请传入 .lilt 工程')
  const list = all as Project[],
    first = list[0]
  const root = blank('顺序审片', first.width, first.height, first.frames, first.fps)
  const data = book(root)
  data.music = 'none'
  data.filmFps = first.fps
  const source = new Map<string, Project>()
  data.shots = list.map((p, i) => {
    if (p.width !== root.width || p.height !== root.height)
      throw Error('第 ' + (i + 1) + ' 个工程画布尺寸不同，请统一舞台尺寸')
    const key = uid(),
      id = 'shot' + (i + 1)
    source.set(key, p)
    return {
      id,
      name: p.name,
      clip: clipID(p),
      from: 0,
      to: p.frames,
      speed: 1,
      reverse: false,
      muted: true,
      external: {
        asset: id,
        version: 1,
        embedded: key,
        locked: true,
        frames: p.frames,
        fps: p.fps,
        width: p.width,
        height: p.height,
        audible: false,
      },
    }
  })
  embedSources(root, source)
  return productionView(root, { film: true, language: scope.language })
}
// Most programme resubmissions touch one independent drawing. Its renderer
// still needs the original timing, module bank, document, camera and voice
// data. Never narrow a dependency, a partial owner, a matte or a rig.
function comparisonSource(p: Project, id?: string) {
  const b = p.production
  if (
    !id ||
    !b ||
    p.pixel ||
    b.effects?.length ||
    b.flat?.grades.length ||
    b.strips?.length ||
    b.angles?.length ||
    Object.keys(b.rigs ?? {}).length ||
    b.shots.some((s) => s.external || s.camera?.follow) ||
    Object.values(b.cameras).some((c) => c.follow)
  )
    return p
  function selected(scene: Pick<Project, 'layers'>) {
    const l = scene.layers.find((l) => l.id === id)
    const pr = l?.live?.program
    if (
      !l ||
      l.parent ||
      !pr?.enabled ||
      l.live?.dock ||
      pr.sequence ||
      Object.keys(pr.inputs ?? {}).length ||
      Object.keys(pr.cards ?? {}).length ||
      drivesScene({ ...p, layers: scene.layers }, id!)
    )
      return
    return l
  }
  const primary = selected(p)
  if (!primary) return p
  const clips = []
  for (const clip of p.clips ?? []) {
    const item = selected(clip)
    if (!item) return p
    clips.push({ ...clip, layers: [item] })
  }
  return { ...p, layers: [primary], clips }
}
export async function compare(
  current: Project | undefined,
  raw: string,
  settings: unknown,
  scope: Scope,
  progress: Progress,
  action?: string,
  candidate?: Project,
) {
  const keep: string[] = []
  const opt = compareOpt.parse(settings)
  try {
    const inputs =
      candidate && !raw ? [clipProject(current!, action)] : await reviewInputs(raw, keep, current, action)
    if (candidate) inputs.push(clipProject(candidate, action))
    if (inputs.length !== 2) throw Error('比对需要两个输入')
    const sources = inputs.map((p) =>
      p instanceof HTMLCanvasElement ? p : productionView(comparisonSource(p, opt.layer), scope),
    )
    const [a, b] = sources
    if (a.width !== b.width || a.height !== b.height)
      throw Error('两边画布尺寸不同，无法逐像素比对。请按同一舞台尺寸导出。')
    const [ox, oy, w, h] = opt.region ?? [0, 0, a.width, a.height]
    if (![ox, oy, w, h].every(Number.isInteger) || ox < 0 || oy < 0 || ox + w > a.width || oy + h > a.height)
      throw Error('对比区域应为画布内的整数像素')
    const lengths = sources.flatMap((p) => (p instanceof HTMLCanvasElement ? [] : [p.frames]))
    if (lengths.length === 2 && lengths[0] !== lengths[1] && !opt.times && opt.to === undefined)
      throw Error('两边长度不同，请指定共同帧或区间')
    const times = frameList(lengths.length ? Math.min(...lengths) : 1, opt)
    if (opt.allow && (opt.allow[0] >= opt.allow[1] || opt.allow[1] > Math.min(...lengths)))
      throw Error('允许变动区间超界，格式为 [起帧,结束帧)')
    if (
      candidate &&
      (lengths.length !== 2 ||
        lengths[0] !== lengths[1] ||
        a instanceof HTMLCanvasElement ||
        b instanceof HTMLCanvasElement ||
        a.fps !== b.fps)
    )
      throw Error('返修保护要求两版具有相同帧数与帧率')
    // The sheet contains three cells per sample, not a single tile.
    const grid = opt.sheet ? board(3, 3 * times.length, opt.width ?? 1800, w, h) : undefined
    const rects = opt.exclude.map(([x, y, width, height]) => [x - ox, y - oy, x + width - ox, y + height - oy])
    const read = async (p: Project | HTMLCanvasElement, t: number) => {
      if (p instanceof HTMLCanvasElement) {
        if (opt.layer) throw Error('PNG 不能提取图层')
        return {
          geometry: undefined,
          fast: false,
          draw: () => {
            if (!opt.region) return p
            const c = canvas(w, h)
            c.getContext('2d')!.drawImage(p, -ox, -oy)
            return c
          },
        }
      }
      await readyFrame(p, t)
      const f = requireFrame(p, t)
      const l = opt.layer ? layerBy(f.p, opt.layer) : undefined
      const geometry = l
        ? JSON.stringify([
            l.visible,
            l.blend,
            transform(l, f.p, f.t),
            value(l.opacity, f.t, f.p),
            fields(l, f.p, f.t),
            localPaths(l, f.p, f.t),
          ])
        : undefined
      const fast =
        !!l &&
        !f.p.pixel &&
        !l.image &&
        !l.live?.panel &&
        !l.live?.media &&
        !layerFilters.has(l) &&
        !shutterSamples.has(l) &&
        !localPaths(l, f.p, f.t).some((s) => s.sprite) &&
        !l.pins.length &&
        !looks.has(l) &&
        !finishes.has(l) &&
        !grids.has(l)
      return { geometry, fast, draw: () => snapshot(f.p, f.t, Math.max(w, h), l?.id, opt.region) }
    }
    const frames = []
    const outside: number[] = [],
      belowTolerance: number[] = [],
      geometryOnly: number[] = []
    const outOfWindow = (t: number) => opt.allow && (t < opt.allow[0] || t >= opt.allow[1])
    let tick = performance.now()
    function progressAt(i: number, kind: string) {
      if (i === times.length - 1 || performance.now() - tick > 35) {
        progress((i + 1) / times.length, kind, i + 1, times.length)
        tick = performance.now()
        return waitFrame()
      }
    }
    let changed = 0,
      maxDelta = 0
    for (const [index, time] of times.entries()) {
      const leftInput = await read(a, time),
        rightInput = await read(b, time)
      const geometric = leftInput.geometry !== rightInput.geometry
      if (!grid && !geometric && leftInput.fast && rightInput.fast) {
        frames.push({ frame: time, changed: 0, maxDelta: 0, bounds: null })
        await progressAt(index, '比对图层')
        continue
      }
      const u = leftInput.draw(),
        v = rightInput.draw()
      const left = u.getContext('2d')!.getImageData(0, 0, w, h).data,
        right = v.getContext('2d')!.getImageData(0, 0, w, h).data
      const diff = grid ? new ImageData(w, h) : undefined
      // Most retakes differ in only a small patch. Full RGBA equality
      // can be checked in one read; keep the old channel-wise accounting
      // for every changed pixel, including hidden RGB and alpha.
      const rgbaA = new Uint32Array(left.buffer, left.byteOffset, w * h)
      const rgbaB = new Uint32Array(right.buffer, right.byteOffset, w * h)
      let hits = 0,
        largest = 0,
        x0 = w,
        y0 = h,
        x1 = -1,
        y1 = -1
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i += 4) {
          if (diff) diff.data[i + 3] = 255
          if (rgbaA[i >>> 2] === rgbaB[i >>> 2]) continue
          if (rects.length && rects.some((r) => x >= r[0] && y >= r[1] && x < r[2] && y < r[3])) continue
          const d = Math.max(
            Math.abs(left[i] - right[i]),
            Math.abs(left[i + 1] - right[i + 1]),
            Math.abs(left[i + 2] - right[i + 2]),
            Math.abs(left[i + 3] - right[i + 3]),
          )
          largest = Math.max(largest, d)
          if (d <= opt.tolerance) continue
          hits++
          x0 = Math.min(x0, x)
          y0 = Math.min(y0, y)
          x1 = Math.max(x1, x)
          y1 = Math.max(y1, y)
          if (diff) {
            diff.data[i] = 255
            diff.data[i + 1] = Math.min(232, d * 2)
            diff.data[i + 2] = 65
          }
        }
      changed += hits
      maxDelta = Math.max(maxDelta, largest)
      if (outOfWindow(time)) {
        if (hits) outside.push(time)
        else if (largest) belowTolerance.push(time)
        else if (geometric) geometryOnly.push(time)
      }
      frames.push({
        frame: time,
        changed: hits,
        maxDelta: largest,
        bounds: hits ? [x0 + ox, y0 + oy, x1 + ox, y1 + oy] : null,
      })
      if (grid && diff) {
        const delta = canvas(w, h)
        delta.getContext('2d')!.putImageData(diff, 0, 0)
        grid.place(index * 3, u, '原版  ·  F ' + time)
        grid.place(index * 3 + 1, v, '新版  ·  F ' + time)
        grid.place(index * 3 + 2, delta, '差异  ·  ' + hits + ' px')
      }
      await progressAt(index, '逐像素比对')
    }
    const span = (v: number[]) => ({ count: v.length, first: v[0] ?? null, last: v.at(-1) ?? null })
    return {
      width: w,
      height: h,
      layer: opt.layer,
      region: opt.region,
      ...(opt.allow && {
        guard: {
          layer: opt.layer,
          allow: opt.allow,
          checked: times.length,
          outside: span(outside),
          belowTolerance: span(belowTolerance),
          geometryOnly: span(geometryOnly),
        },
      }),
      tolerance: opt.tolerance,
      exclude: opt.exclude,
      changed,
      maxDelta,
      frames,
      png: grid?.png(),
    }
  } finally {
    dropImages(keep)
  }
}
