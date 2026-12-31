import { initPrograms } from './core/ink/program'
import { z } from 'zod'
import { produce } from 'immer'
import { type Project, uid, projectSpec } from './core/model'
import { get, notify, replace, install, isDirty, type Studio, update } from './studio'
import { working } from './core/swarm'
import { clipProject, actions } from './core/clips'
import { assetKind, book, clipID, name, must, type Instance } from './core/production/data'
import {
  catalog,
  readAsset,
  metadata,
  listAssets,
  readStored,
  instantiate,
  updateLink,
  externalRecord,
  standaloneProject,
  type CatalogItem,
} from './core/production/references'
import { prepare, dropImages } from './core/images'
import { validateProduction } from './core/production/edit'
import { materialSources, embedMaterials, needMedia } from './core/production/media-state'
import { forStorage } from './core/file-version'
import { snapshot } from './core/render'
import { localClips } from './core/production/relations'
import { soundAvailable } from './core/production/audio'
import { prepareEditing } from './core/production/external'
import { timeline } from './core/production/cuts'
import { prepareClocks, beatWarnings, warningText } from './core/production/shot-clock'

type RecordRef = {
  id: string
  version: number
  instance: string
  label: string
  actions: string[]
  shots: string[]
  locked: boolean
}
export type Usage = { key: string; name: string; at: string; refs: RecordRef[] }
const options = z.object({
  id: name.optional(),
  version: z.int().positive().optional(),
  instance: name.optional(),
  name: name.optional(),
  kind: assetKind.optional(),
  tags: z.array(name).optional(),
  expected: z.int().nonnegative().optional(),
  source: name.optional(),
  layers: z.array(name).min(1).optional(),
  children: z.boolean().optional(),
  all: z.boolean().optional(),
  separate: z.boolean().optional(),
  fit: z.boolean().optional(),
  locked: z.boolean().optional(),
  embed: z.boolean().optional(),
})
type Options = z.infer<typeof options>
export function dependencies(p: Project) {
  const b = p.production
  const refs: RecordRef[] = []
  for (const l of b?.links ?? []) {
    const clips = localClips(l)
    refs.push({
      id: l.asset,
      version: l.version,
      instance: l.id,
      label: l.name,
      locked: l.locked,
      actions: actions(p)
        .filter((a) => clips.includes(a.action.id))
        .map((a) => a.action.name),
      shots: b!.shots.filter((s) => !s.external && clips.includes(s.clip)).map((s) => s.name),
    })
  }
  for (const s of b?.shots ?? [])
    if (s.external && !s.external.embedded)
      refs.push({
        id: s.external.asset,
        version: s.external.version,
        instance: s.id,
        label: s.name,
        locked: s.external.locked,
        actions: [],
        shots: [s.name],
      })
  return refs
}
export async function assetUse(id?: string) {
  const uses = await catalog<Usage[]>('usage', { id })
  return uses.map((v) => ({ ...v, refs: v.refs.filter((ref) => !id || ref.id === id) }))
}
export async function register(p: Project, path?: string) {
  if (!window.lilt || (!p.production && !path)) return
  const refs = dependencies(p)
  const key = path || p.production?.id
  if (!key) return
  try {
    await catalog('register', { project: { key, name: p.name, refs } })
  } catch {
    notify('工程已保存，但资产使用索引没有更新', true)
  }
}
function guard(s: Studio, remote = false) {
  if (get().revision !== s.revision || get().documentId !== s.documentId || (remote && !get().linked))
    throw Error('工程或连接已变化')
  if (s.busy || s.preview || s.aiRunning || get().team.some(working)) throw Error('请先结束绘制、导出或预览')
}
async function publish(source: Project, o: Options, external = false) {
  let q = standaloneProject(clipProject(source, o.source))
  if (o.layers?.length) {
    if (o.kind === 'shot') throw Error('镜头工程需保留完整画面')
    const { subset } = await import('./core/production/subset')
    q = subset(q, o.layers, o.children ?? true, o.all !== false)
  } else if (o.all === false) {
    const { subset } = await import('./core/production/subset')
    q = subset(
      q,
      q.layers.map((l) => l.id),
      false,
      false,
    )
    if (source.production?.cameras[clipID(q)] && q.production)
      q.production.cameras[clipID(q)] = source.production.cameras[clipID(q)]
  }
  if (materialSources(q).some((s) => s.file)) {
    if (!o.embed) throw Error('素材片段发布为固定资产前请加 --embed 内嵌，或提前另存内嵌工程')
    q = await embedMaterials(q)
  }
  await needMedia(q, 0)
  const data: Project = {
    ...q,
    notes: undefined,
    production: q.production ? { ...q.production, shots: [], packed: undefined, music: undefined } : undefined,
  }
  if (data.production?.flat) {
    const f = data.production.flat
    data.production.flat = {
      ...f,
      grades: f.grades.filter((g) => !g.shot),
      subtitles: o.kind === 'shot' ? f.subtitles.filter((t) => t.clip !== '@film') : [],
    }
  }
  // Library entries are immutable flat masters. No chain of external files
  // or private review notes is embedded in a published role.
  if (o.kind !== 'shot') {
    data.audio = undefined
    data.sounds = undefined
    if (data.production) data.production.audio = undefined
    data.clips = data.clips?.map((c) => ({ ...c, audio: undefined }))
  } else if (data.production) data.production.audio = data.production.audio?.filter((a) => a.clip !== '@film')
  let preview: string
  if (!external) preview = snapshot(q, 0, 260).toDataURL('image/png')
  else {
    // Namespace the preview only. Asset IDs in immutable versions must
    // remain stable so local labels and edits can follow a sheet update.
    const prefix = uid() + '-'
    const map = <T>(a: Record<string, T>) =>
      Object.fromEntries(Object.entries(a).map(([k, v]) => [prefix + k, v]))
    const { mapSheets } = await import('./core/ink/sprite')
    const layers = (list: Project['layers']) =>
      list.map((l) =>
        mapSheets(
          l.image ? { ...l, image: { ...l.image, asset: prefix + l.image.asset } } : l,
          (id) => prefix + id,
        ),
      )
    const view = {
      ...q,
      layers: layers(q.layers),
      clips: q.clips?.map((c) => ({ ...c, layers: layers(c.layers) })),
      assets: map(q.assets),
      tileNames: q.tileNames && map(q.tileNames),
    }
    try {
      await prepare(view)
      preview = snapshot(view, 0, 260).toDataURL('image/png')
    } finally {
      dropImages(Object.keys(view.assets))
    }
  }
  const info = {
    id: o.id,
    expected: o.expected,
    kind: o.kind ?? 'character',
    name: o.name ?? source.name,
    tags: o.tags ?? [],
    width: q.width,
    height: q.height,
    frames: q.frames,
    fps: q.fps,
    active: clipID(q),
    audible: soundAvailable(data),
    usesFilmFrames: q.layers.some((l) => l.live?.panel?.clock === 'film') || undefined,
    keywords: [
      ...new Set(
        [
          ...Object.values(q.production?.tags ?? {}).flat(),
          ...(q.production?.flat?.drawings ?? []).flatMap((a) => [a.name, ...Object.keys(a.points)]),
          ...Object.values(q.tileNames ?? {}).flat(),
          ...(q.production?.angles?.map((a) => a.name) ?? []),
          ...(q.production?.poses?.map((a) => a.name) ?? []),
          ...Object.values(q.production?.rigs ?? {}).flatMap((r) => r.bones.map((b) => b.name)),
        ].filter(Boolean),
      ),
    ],
    layerNames: q.layers.map((l) => l.name),
    actions: actions(q).map((a) => a.action.name),
    expressions: q.expressions?.map((e) => e.name) ?? [],
    preview,
  }
  return catalog<CatalogItem>('publish', info, JSON.stringify(forStorage(data)))
}
function find(p: Project, id: string) {
  return must(
    [
      ...(p.production?.links ?? []),
      ...(p.production?.shots ?? []).filter((s) => s.external && !s.external.embedded),
    ].find((l) => l.id === id),
    '工程里找不到这项引用',
  )
}
function pinOrDetach(p: Project, id: string, locked?: boolean) {
  return produce(p, (d) => {
    const item = find(d, id)
    if ('external' in item && item.external) {
      if (locked === undefined) throw Error('镜头请使用分镜面板移除，不会删除源资产')
      item.external.locked = locked
    } else {
      if (locked === undefined) d.production!.links = d.production!.links!.filter((l) => l.id !== id)
      else (item as Instance).locked = locked
    }
  })
}
async function updateOne(p: Project, id: string, version?: number) {
  const item = find(p, id)
  if ('external' in item && item.external) {
    if (item.external.locked) throw Error('该镜头已锁版，请先解锁')
    const data = await metadata(item.external.asset, version)
    if (data.width !== p.width || data.height !== p.height) throw Error('新版镜头分辨率已改变，请单独检查')
    if (data.version === item.external.version) return p
    const ref = externalRecord(data, false)
    return produce(p, (d) => {
      const shot = d.production!.shots.find((s) => s.id === id)!
      if (shot.to === shot.external?.frames) shot.to = data.frames
      shot.external = ref
      shot.clip = data.active
    })
  }
  return updateLink(p, id, await metadata((item as Instance).asset, version))
}
export async function library(op: string, raw: unknown = {}, text?: string, remote = false) {
  const s = get(),
    p = s.p,
    o = options.parse(raw),
    instance = o.instance ?? ''
  if (op === 'list') return listAssets(false)
  if (op === 'usage') return assetUse(o.id)
  if (op === 'refs') return dependencies(p)
  guard(s, remote)
  if (op === 'publish') {
    if (!text) return publish(p, o)
    const other = await readStored(text)
    return publish(other, o, true)
  }
  if (op === 'open') {
    if (isDirty()) throw Error('请先保存当前工程')
    const meta = await metadata(o.id ?? '', o.version)
    guard(s, remote)
    update({ busy: true })
    try {
      const project = await readAsset(meta.id, meta.version)
      await prepare(project)
      install(project)
      return meta
    } finally {
      update({ busy: false })
    }
  }
  let q = p,
    label = '修改资产引用',
    created: string | undefined
  if (op === 'link' || op === 'shot') {
    const row = await metadata(o.id ?? '', o.version)
    if (op === 'shot') {
      if (row.kind !== 'shot') throw Error('请选择镜头工程资产')
      if (row.width !== p.width || row.height !== p.height)
        throw Error('分镜尺寸应与总工程相同：' + p.width + ' × ' + p.height)
      const ref = externalRecord(row, !!o.locked)
      created = uid()
      q = produce(p, (d) => {
        const b = book(d)
        b.filmFps ??= p.fps
        b.shots.push({
          id: created!,
          name: o.name || row.name,
          clip: row.active,
          from: 0,
          to: row.frames,
          speed: 1,
          reverse: false,
          muted: false,
          external: ref,
        })
      })
      label = '引用镜头 · ' + row.name
    } else {
      if (row.kind === 'shot') throw Error('整镜头请用 shot 追加，或 open 打开源工程')
      const result = await instantiate(p, row, o)
      q = result.p
      created = result.link.id
      label = '加入资产 · ' + row.name
    }
  } else if (op === 'lock' || op === 'unlock' || op === 'detach') {
    q = pinOrDetach(p, instance, op === 'detach' ? undefined : op === 'lock')
  } else if (op === 'update' || op === 'sync') {
    const list =
      op === 'sync'
        ? dependencies(p)
            .filter((x) => !x.locked && (!o.id || x.id === o.id))
            .map((x) => x.instance)
        : [instance]
    for (const id of list) q = await updateOne(q, id, o.version)
    label = '同步资产版本'
  } else throw Error('不支持的资产操作')
  const timingChanged = q !== p && !!q.production?.flat?.film && ['shot', 'update', 'sync'].includes(op)
  if (timingChanged) await prepareClocks(q)
  const warnings = timingChanged ? beatWarnings(q, timeline(q)) : []
  guard(s, remote)
  if (q !== p) {
    projectSpec.parse(q)
    validateProduction(q)
    if (
      !replace(label, q, {
        selected: created && op === 'link' && q.layers.some((l) => l.id === created) ? created : s.selected,
        shape: -1,
        pinId: undefined,
        channel: 'x',
        selection: undefined,
      })
    )
      throw Error('资产操作未提交')
  }
  if (warnings.length) notify(warningText(warnings[0]))
  return { instance: created, revision: get().revision, changed: q !== p, refs: dependencies(q), warnings }
}
export async function preloadOperation(p: Project, input: unknown) {
  const batch = Array.isArray(input) ? input : [input]
  if (
    batch.some(
      (c) =>
        (c?.op === 'beats' && c.film) ||
        (p.production?.flat?.film && ['beats', 'shot', 'film'].includes(c?.op)),
    )
  )
    await prepareClocks(p)
  if ((Array.isArray(input) ? input : [input]).some((c) => c?.op === 'program')) await initPrograms()
  for (const cmd of Array.isArray(input) ? input : [input]) {
    const id = cmd?.op === 'shot' ? cmd.id : cmd?.shot
    const e = id ? p.production?.shots.find((r) => r.id === id)?.external : undefined
    if (e && (cmd.op === 'camera' || cmd.op === 'grade' || cmd.hidden || cmd.overrides))
      await prepareEditing(e, p)
  }
}
