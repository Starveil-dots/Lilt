import { forStorage } from '../file-version'
import { z } from 'zod'
import { type Project, type Layer } from '../model'
import { actions, clipProject, layerBy } from '../clips'
import { dest, targetLayer, live, requireFree } from '../ink/edit'
import {
  panelEdits,
  panelInput,
  frozenPanel,
  verifyPanel,
  type PanelInput,
  type PanelSource,
  type Quad,
  type Panel,
} from '../ink/panel-data'
import { metadata, readAsset, readStored } from './references'
import { clipID, book, type Camera, type Shot } from './data'
import { productionView, timeline } from './cuts'
import { flat } from '../ink/score'
import { readScene } from './external'
import { subset } from './subset'
import { materialSources } from './media-state'

export const panelCommand = z.strictObject({
  op: z.literal('panel'),
  ...dest,
  ...panelEdits,
  source: panelInput.optional(),
  back: panelInput.nullable().optional(),
  // Filled by the asset resolver before the atomic transaction.
  frozen: frozenPanel.optional(),
  reverseFace: frozenPanel.nullable().optional(),
  remove: z.boolean().optional(),
})

async function freezeSource(
  p: Project,
  spec: PanelInput,
  version?: number,
  shared?: Map<string, PanelSource>,
  material?: string,
): Promise<PanelSource> {
  const input = panelInput.parse(spec)
  if (input.file) {
    if (input.text || !material) throw Error('source.file 或 back.file 需要用 --source 指定一个 .lilt 文件')
    input.text = material
  }
  if ([input.panel, input.text, input.asset].filter(Boolean).length > 1) throw Error('分窗只选一种来源')
  if (input.panel) {
    if (Object.values(input).filter((v) => v !== undefined).length > 1) throw Error('共用源版时只能指定 panel')
    const src = shared?.get(input.panel) ?? layerBy(p, input.panel).live?.panel?.source
    if (!src) throw Error('找不到要共用的窗口来源')
    return src
  }
  let root = p
  let pinned = version
  if (input.asset) {
    const meta = await metadata(input.asset, input.version)
    if (meta.kind !== 'shot' && meta.kind !== 'action' && meta.kind !== 'character')
      throw Error('请选择镜头、动作或角色资产')
    root = await readAsset(meta.id, meta.version)
    pinned = meta.version
  } else if (input.text) {
    root = await readStored(input.text)
    pinned = undefined
  } else if (input.version !== undefined) throw Error('指定版本时请同时填写资产 ID')
  if ([input.film, input.shot, input.action].filter(Boolean).length > 1)
    throw Error('分窗只选一种范围：整片、单镜或动作')
  let shots: Shot[] = []
  const master = root
  let offset = 0,
    duration = 0
  if (input.shot) {
    const row = timeline(root).find((q) => q.shot.id === input.shot || q.shot.name === input.shot)
    if (!row) throw Error('源镜头不存在')
    const { shot } = row
    offset = row.start / row.fps
    duration = row.frames / row.fps
    if (shot.external) {
      const ref = shot.external
      root = await readScene(root, ref)
      pinned = ref.version
      shots = [{ ...shot, external: undefined, clip: clipID(root) }]
    } else shots = [shot]
  } else if (input.film) {
    shots = root.production?.shots ?? []
    if (!shots.length) throw Error('源工程没有镜头')
    if (shots.some((s) => s.external)) throw Error('外部镜头请指定单镜冻结，或直接选择对应版本的镜头资产')
  }
  const source = clipProject(root, shots[0]?.clip ?? input.action)
  const motion = source.production
  const take = new Set([clipID(source), ...shots.map((s) => s.clip)])
  for (const clip of take)
    for (const link of [...(motion?.angles ?? []), ...(motion?.strips ?? [])])
      if (link.clip === clip) take.add(link.source)
  const clips = actions(source).filter((c) => take.has(c.action.id))
  const shown = input.layers?.map((ref) => layerBy(source, ref).id)
  const selected = shown ?? source.layers.filter((l) => !l.live?.panel).map((l) => l.id)
  if (!selected.length) throw Error('请至少选择一层源画面')
  const basis: Project = {
    ...source,
    notes: undefined,
    markers: undefined,
    range: undefined,
    audio: undefined,
    sounds: undefined,
    clips: clips
      .filter((c) => c.action.id !== clipID(source))
      .map((c) => ({ ...c, audio: undefined, markers: undefined })),
    production: motion
      ? {
          ...motion,
          audio: undefined,
          links: undefined,
          packed: undefined,
          shots: [],
          music: 'none',
          poses: undefined,
        }
      : undefined,
  }
  const chosen = new Set(selected)
  if (!shown) for (const c of clips) for (const l of c.layers) if (!l.live?.panel) chosen.add(l.id)
  for (const id of [...chosen])
    for (const c of clips) {
      const l = c.layers.find((l) => l.id === id)
      if (l?.live?.panel) throw Error('请直接共用现有分窗的源版，或选择原始图层，不要套叠分窗')
    }
  for (const s of shots) if (s.camera?.follow) chosen.add(s.camera.follow)
  for (const id of take) {
    const cam = motion?.cameras[id]
    if (cam?.follow) chosen.add(cam.follow)
  }
  // Include layer, parent, rig, mask and program dependencies. Only the
  // selected layers paint; the rest remain available during evaluation.
  const local = [...chosen].filter((id) => basis.layers.some((l) => l.id === id))
  const q = subset(basis, local, false, true, chosen)
  if (materialSources(q).some((s) => s.file)) throw Error('分窗冻结外链素材前，请先用 save --embed 另存原稿')
  if ([q, ...(q.clips ?? [])].some((s) => s.layers.some((l) => l.live?.panel)))
    throw Error('分窗的依赖不可包含另一个窗口')
  if (q.production || shots.length) {
    const b = book(q)
    const layers = new Map(actions(q).map((c) => [c.action.id, new Set(c.layers.map((l) => l.id))]))
    const kept = (clip: string, id: string) => layers.get(clip)?.has(id)
    const within = <T>(clip: string, entries: Record<string, T>) =>
      Object.fromEntries(Object.entries(entries).filter(([id]) => kept(clip, id)))
    const camera = (clip: string, cam: Camera) => ({
      ...cam,
      depth: within(clip, cam.depth),
    })
    if (shots.length) b.filmFps = master.production?.filmFps ?? master.fps
    b.shots = shots.map((s) => {
      if (!layers.has(s.clip)) throw Error('所选图层在镜头「' + s.name + '」中不存在，请缩小范围或保留全部图层')
      return {
        ...s,
        songStart: s.songStart ?? (input.shot ? offset : undefined),
        muted: true,
        hidden: s.hidden?.filter((id) => kept(s.clip, id)),
        overrides: s.overrides && within(s.clip, s.overrides),
        camera: s.camera && camera(s.clip, s.camera),
      }
    })
    b.cameras = Object.fromEntries(
      Object.entries(motion?.cameras ?? {})
        .filter(([id]) => layers.has(id))
        .map(([id, cam]) => [id, camera(id, cam)]),
    )
    b.music = 'none'
    b.voices = b.voices?.map((v) => ({ ...v, source: undefined, recording: undefined }))
    b.mouths = undefined
    b.poses = undefined
    b.tags = undefined
    b.audio = undefined
    const common = master.production?.flat
    if (b.flat || common) {
      const f = flat(q)
      f.style = ''
      f.ignores = undefined
      f.language = input.language ?? 'none'
      f.subtitles = (motion?.flat?.subtitles ?? []).filter(
        (v) => v.language === input.language && take.has(v.clip),
      )
      if (shots.length && common) {
        f.film = common.film
        for (const sub of common.subtitles)
          if (sub.clip === '@film' && sub.language === input.language) {
            const items = input.shot
              ? sub.items
                  .filter((item) => item.to > offset && item.from < offset + duration)
                  .map((item) => ({
                    ...item,
                    from: Math.max(0, item.from - offset),
                    to: Math.min(duration, item.to - offset),
                  }))
              : sub.items
            f.subtitles.push({ ...sub, items })
          }
      }
      for (const g of common?.grades ?? [])
        if (g.shot && shots.some((s) => s.id === g.shot)) {
          const clip = root === master ? g.clip : clipID(q)
          const ids = g.layers.filter((id) => kept(clip, id))
          if (!g.layers.length || ids.length)
            f.grades.push({
              ...g,
              clip,
              layers: ids,
              rim: g.rim && {
                ...g.rim,
                protect: g.rim.protect?.filter((a) => !a.layer || kept(clip, a.layer)),
              },
            })
        }
    }
  }
  const view = productionView(q, { film: !!shots.length, language: input.language ?? 'none' })
  return {
    name: input.shot ? shots[0].name : source.name,
    data: JSON.stringify(forStorage(q)),
    width: view.width,
    height: view.height,
    frames: view.frames,
    fps: view.fps,
    film: !!shots.length,
    shot: input.shot,
    language: input.language ?? 'none',
    layers: shown,
    asset: input.asset,
    version: pinned,
  }
}
export async function preparePanel(
  p: Project,
  raw: unknown,
  version?: number,
  shared?: Map<string, PanelSource>,
  material?: string,
) {
  const c = panelCommand.parse(raw)
  if (c.frozen || c.reverseFace) throw Error('请通过 source 或 back 选择原稿')
  const frozen = c.source ? await freezeSource(p, c.source, version, shared, material) : undefined
  const reverseFace =
    c.back === null ? null : c.back ? await freezeSource(p, c.back, version, shared, material) : undefined
  if (frozen) shared?.set(c.layer, frozen)
  if (c.remove) shared?.delete(c.layer)
  return { ...c, source: undefined, back: undefined, frozen, reverseFace }
}
export function editPanel(p: Project, c: z.infer<typeof panelCommand>) {
  const l: Layer = targetLayer(p, c.remove ? { layer: c.layer } : c)
  const info = live(l)
  if (c.remove) {
    delete info.panel
    return l.id
  }
  requireFree(l, 'panel')
  if (l.image || l.cells.some((a) => a.paths.length)) throw Error('请新建分窗或选择空图层，以免覆盖原画')
  const old = info.panel,
    source = c.frozen ?? old?.source
  if (!source) throw Error('新窗口需要 source 设定，请用异步制作指令')
  const panel: Panel = {
    source,
    back: c.reverseFace === null ? undefined : (c.reverseFace ?? old?.back),
    rect: c.rect ?? old?.rect ?? { x: 0, y: 0, w: p.width, h: p.height },
    clock: c.clock ?? old?.clock ?? 'film',
    fit: c.fit ?? old?.fit ?? 'cover',
    timeKeys: c.timeKeys ?? old?.timeKeys ?? [],
    camera: c.camera ?? old?.camera ?? [],
    clip: c.clip === null ? undefined : (c.clip ?? old?.clip),
    from: c.from ?? old?.from ?? 0,
    to: c.to === null ? undefined : (c.to ?? old?.to),
    paper: c.paper === null ? undefined : (c.paper ?? old?.paper),
    quad:
      c.quad === null
        ? undefined
        : c.quad
          ? Array.isArray(c.quad[0])
            ? [{ frame: 0, points: c.quad as Quad }]
            : (c.quad as Panel['quad'])
          : old?.quad,
    background: c.background ?? old?.background ?? !source.layers?.length,
  }
  verifyPanel(panel)
  info.panel = panel
  return { layer: l.id, source: source.name, version: source.version, frames: source.frames, embedded: true }
}
