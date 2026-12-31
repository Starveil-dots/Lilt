import { reserveInk, mapInk, mappedInk } from '../ink/exchange'
import { flat } from '../ink/score'
import { forStorage } from '../file-version'
import { shareWindows } from '../ink/panel-archive'
import { embedMaterials } from './media-state'
import { z } from 'zod'
import { type Project, type Cel, type Layer, projectSpec, layer, uid, pruneAssets } from '../model'
import { actions, clipProject } from '../clips'
import { masters, sourceClip } from './relations'
import { appendColors } from '../pixel'
import { prepare } from '../images'
import { book, clipID, instanceSpec, type Rig, type Instance, type AssetKind, type External } from './data'
export type CatalogItem = {
  id: string
  version: number
  name: string
  kind: AssetKind
  tags: string[]
  width: number
  height: number
  frames: number
  fps: number
  active: string
  preview?: string
  bytes: number
  created: string
  audible: boolean
  usesFilmFrames?: boolean
  layerNames: string[]
  actions: string[]
  expressions: string[]
  keywords?: string[]
}
export const refKey = (id: string, version: number) => id + '@' + version
export const catalog = async <T>(op: string, options?: unknown, text?: string) => {
  if (!window.lilt) throw Error('请在绘动桌面版打开本机资产库')
  return (await window.lilt.catalog(op, options, text)) as T
}
export const listAssets = (preview = false) => catalog<CatalogItem[]>('list', { preview })
export async function metadata(id: string, version?: number) {
  const rows = await catalog<CatalogItem[]>('list', { id })
  const entry = rows.findLast((v) => version === undefined || version === v.version)
  if (!entry) throw Error('找不到资产版本：' + id)
  return entry
}
export async function readAsset(id: string, version: number) {
  const f = await catalog<{ text: string }>('read', { id, version })
  return projectSpec.parse(JSON.parse(f.text))
}
export function standaloneProject(p: Project): Project {
  if (!p.production) return p
  return { ...p, production: { ...p.production, links: undefined } }
}

// Explicit “另存内嵌副本” gathers each immutable shot only once. Normal
// saves and autosave always retain links and never materialise the film.
export async function portable(p: Project, progress?: (n: number, total: number) => void) {
  const q = await embedMaterials(standaloneProject(p), progress),
    b = q.production
  if (!b?.shots.some((s) => s.external)) return q
  const packed: Record<string, string> = {}
  const included = new Map<string, string>()
  const shots = []
  for (const shot of b.shots) {
    const ref = shot.external
    if (!ref) {
      shots.push(shot)
      continue
    }
    const key = ref.embedded ?? refKey(ref.asset, ref.version)
    let id = included.get(key)
    if (!id) {
      id = ref.embedded ?? uid()
      packed[id] = ref.embedded
        ? b.packed![id]
        : (await catalog<{ text: string }>('archive', { id: ref.asset, version: ref.version })).text
      included.set(key, id)
    }
    shots.push({ ...shot, external: { ...ref, embedded: id, locked: true } })
  }
  return { ...q, production: { ...b, packed, shots } }
}

const origins = new Map<string, Project>()
async function sourceFor(link: Instance) {
  const k = refKey(link.asset, link.version)
  let source = origins.get(k)
  if (!source) {
    source = await readAsset(link.asset, link.version)
    origins.set(k, source)
  }
  return source
}
export function releaseOrigins(p: Project) {
  const keys = new Set(p.production?.links?.map((l) => refKey(l.asset, l.version)))
  for (const key of origins.keys()) if (!keys.has(key)) origins.delete(key)
}
const baseFor = (link: Instance) => {
  const source = origins.get(refKey(link.asset, link.version))
  if (!source) throw Error('没有加载源资产：' + link.name)
  return source
}
export function mapArt(l: Layer, link: Instance): Layer {
  const local = link.layers[l.id]
  if (!local) throw Error('资产部件映射缺失：' + l.name)
  return {
    ...l,
    ...mapInk(
      l,
      (id) => link.layers[id] ?? id,
      link.ink,
      (key) => link.keys[key],
    ),
    id: local,
    parent: l.parent ? link.layers[l.parent] : link.id,
    image: l.image ? { ...l.image, asset: link.keys[l.image.asset] } : undefined,
  }
}

type RefCell = {
  t: number
  tile?: number
  paths?: Cel['paths']
  source?: number
  sourceTime?: number
  points?: Cel['points']
  when?: Cel['when']
  patches?: { index: number; props: Record<string, unknown> }[]
  splice?: { at: number; remove: number; insert: Cel['paths'] }
}
type StoredLayer = {
  id: string
  $link: string
  source: string
  fields: Record<string, unknown>
  cells?: RefCell[]
}
type RawProject = Project & { unsaved?: boolean }
const same = (a: unknown, b: unknown) =>
  a === b ||
  (a != null &&
    b != null &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    JSON.stringify(a) === JSON.stringify(b))
function delta(now: Record<string, unknown>, prior: Record<string, unknown>) {
  const patch: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(now), ...Object.keys(prior)]))
    if (!same(now[k], prior[k])) patch[k] = now[k] ?? null
  return patch
}
function applyDelta<T extends object>(prior: T, patch: Record<string, unknown>): T {
  const copy = { ...prior } as Record<string, unknown>
  for (const [key, val] of Object.entries(patch)) {
    if (key in Object.prototype) throw Error('非法属性名')
    if (val === null) delete copy[key]
    else copy[key] = val
  }
  return copy as T
}
// For a touched vector cel, save sparse field changes (including colour
// overrides) rather than silently embedding the other thousands of curves.
function localCell(c: Cel, prev: Cel[], i: number): RefCell {
  const exact = prev.findIndex((a) => a.paths === c.paths)
  const at = prev.findIndex((a) => a.t === c.t)
  const n = exact >= 0 ? exact : at >= 0 ? at : Math.min(i, prev.length - 1)
  const origin = prev[n]
  if (!origin) return c
  const a = origin.paths,
    b = c.paths
  const item: RefCell = {
    t: c.t,
    tile: c.tile,
    points: c.points,
    when: c.when,
    source: n,
    sourceTime: origin.t,
  }
  if (same(a, b)) return item
  let start = 0
  while (start < a.length && start < b.length && same(a[start], b[start])) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && same(a.at(-end - 1), b.at(-end - 1))) end++
  // When the path count changed, keep common prefix/suffix as references.
  if (a.length !== b.length) {
    item.splice = { at: start, remove: a.length - start - end, insert: b.slice(start, b.length - end) }
  } else {
    const patches = []
    for (let i = start; i < a.length - end; i++) {
      const props = delta(b[i], a[i])
      if (Object.keys(props).length) patches.push({ index: i, props })
    }
    item.patches = patches
  }
  return item
}
function expandCell(item: RefCell, src: Layer): Cel {
  const cell =
    item.sourceTime !== undefined
      ? src.cells.find((c) => c.t === item.sourceTime)
      : item.source === undefined
        ? undefined
        : src.cells[item.source]
  let paths = item.paths ?? cell?.paths
  const missing = '源动作画格有变化，请先固定旧版本或解除引用'
  if (!paths) throw Error(missing)
  if (item.patches || item.splice) {
    paths = paths.slice()
    for (const { index, props } of item.patches ?? []) {
      if (!Number.isSafeInteger(index) || !paths[index]) throw Error(missing)
      paths[index] = applyDelta(paths[index], props)
    }
    if (item.splice) {
      const { at, remove, insert } = item.splice
      if (at < 0 || remove < 0 || at + remove > paths.length) throw Error(missing)
      paths = paths.slice(0, at).concat(insert, paths.slice(at + remove))
    }
  }
  return { t: item.t, tile: item.tile, paths, points: item.points, when: item.when }
}
function compress(l: Layer, src: Layer, link: Instance): StoredLayer {
  const { cells, image, ...props } = l
  const { cells: prev, image: im, ...rest } = mapArt(src, link)
  const fields = delta(props, rest)
  if (!same(image, im)) fields.image = image ? delta(image, im ?? {}) : null
  let local: RefCell[] | undefined
  if (!same(cells, prev)) {
    local = cells.map((c, i) => localCell(c, prev, i))
  }
  return { id: l.id, $link: link.id, source: src.id, fields, cells: local }
}
function inflate(c: StoredLayer, l: Layer, link: Instance): Layer {
  const base = mapArt(l, link)
  const { image, ...other } = c.fields
  const q = applyDelta(base, other)
  if (image !== undefined)
    q.image = image
      ? applyDelta(base.image ?? ({} as NonNullable<Layer['image']>), image as Record<string, unknown>)
      : undefined
  if (c.cells) q.cells = c.cells.map((v) => expandCell(v, base))
  return q
}
const compressed = new WeakMap<Layer, { origin: Layer; link: Instance; item: StoredLayer }>()
export function savedScene(p: Project) {
  const links = p.production?.links
  if (!links?.length) return p
  const q = { ...p, assets: { ...p.assets }, tileNames: { ...p.tileNames } }
  const map = (layers: Layer[], clip: string) =>
    layers.map((l) => {
      const link = links.find((v) => sourceClip(v, clip) && Object.values(v.layers).includes(l.id))
      if (!link) return l
      const src = baseFor(link),
        a = sourceClip(link, clip)
      const donor = clipProject(src, a).layers.find((v) => link.layers[v.id] === l.id)
      if (!donor) return l
      let entry = compressed.get(l)
      if (!entry || entry.link !== link || entry.origin !== donor) {
        entry = { item: compress(l, donor, link), origin: donor, link }
        compressed.set(l, entry)
      }
      return entry.item as unknown as Layer
    })
  if (p.production?.flat) {
    // Identical drawing banks and modules live in the linked source only.
    const originalArt = new Map<string, unknown>(),
      originalModules = new Map<string, unknown>()
    for (const link of links)
      if (link.ink) {
        const original = mappedInk(baseFor(link), link.name, link.clips, link.layers, link.ink)
        for (const item of original?.drawings ?? []) originalArt.set(item.id, item)
        for (const item of original?.modules ?? []) originalModules.set(item.id, item)
      }
    const bank = p.production.flat
    q.production = {
      ...p.production,
      flat: {
        ...bank,
        drawings: bank.drawings.filter((d) => !same(d, originalArt.get(d.id))),
        modules: bank.modules?.filter((m) => !same(m, originalModules.get(m.id))),
      },
    }
  }
  q.layers = map(p.layers, clipID(p))
  q.clips = p.clips?.map((a) => ({ ...a, layers: map(a.layers, a.action.id) }))
  for (const link of links) {
    const source = baseFor(link)
    for (const [from, to] of Object.entries(link.keys)) {
      if (q.assets[to] === source.assets[from]) delete q.assets[to]
      if (same(q.tileNames[to], source.tileNames?.[from])) delete q.tileNames[to]
    }
  }
  return q
}
export function serializeProject(p: Project, unsaved?: boolean) {
  const data = forStorage(p, shareWindows(savedScene(p)))
  return JSON.stringify(unsaved === undefined ? data : { ...data, unsaved })
}
function graftAssets(p: Project, link: Instance, source: Project) {
  for (const [from, to] of Object.entries(link.keys)) {
    if (!source.assets[from]) throw Error('源图块缺失：' + from)
    p.assets[to] ??= source.assets[from]
    if (source.tileNames?.[from]) (p.tileNames ??= {})[to] ??= source.tileNames[from]
  }
}
async function hydrate(raw: RawProject) {
  const refs = z.array(instanceSpec).parse(raw.production?.links ?? [])
  for (const link of refs) {
    const source = await sourceFor(link)
    graftAssets(raw, link, source)
    const ink = mappedInk(source, link.name, link.clips, link.layers, link.ink)
    if (ink) {
      const bank = flat(raw)
      for (const item of ink.drawings)
        if (!bank.drawings.some((v) => v.id === item.id)) bank.drawings.push(item)
      for (const item of ink.modules)
        if (!bank.modules?.some((v) => v.id === item.id)) (bank.modules ??= []).push(item)
    }
    for (const clip of [raw, ...(raw.clips ?? [])]) {
      const key = sourceClip(link, clip.action?.id ?? 'main')
      if (!key) continue
      const original = clipProject(source, key)
      clip.layers = clip.layers.map((l) => {
        const v = l as unknown as StoredLayer
        if (v.$link !== link.id) return l
        const donor = original.layers.find((x) => x.id === v.source)
        if (!donor || link.layers[v.source] !== v.id)
          throw Error('引用的部件已移除：' + v.source + '，请保留原版或解除引用')
        return inflate(v, donor, link)
      })
    }
  }
  return raw
}
export async function readStored(input: string | unknown) {
  const raw = typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) : (input as RawProject)
  return projectSpec.parse(raw?.production?.links?.length ? await hydrate(raw) : raw)
}

function fillMapping(source: Project, link: Instance) {
  for (const clip of actions(source)) {
    if (!link.includeActions && clip.action.id !== link.source) continue
    link.clips[clip.action.id] ??= clip.action.id === link.source ? link.target : uid()
    for (const l of clip.layers) link.layers[l.id] ??= uid()
  }
  for (const id of Object.keys(source.assets)) link.keys[id] ??= uid()
  link.ink = reserveInk(source, link.ink)
  reserveData(source, link)
}
// Only the controls live on a linked instance; artwork remains in its master.
// Stable, per-instance namespaces keep a second copy independently animatable.
function reserveData(src: Project, link: Instance) {
  const bones = (link.bones ??= {})
  const refs = (link.refs ??= {})
  const b = src.production
  for (const [id, rig] of Object.entries(b?.rigs ?? {}))
    if (link.clips[id]) {
      for (const bone of rig.bones) bones[bone.id] ??= uid()
      for (const joint of rig.seams) refs[joint.id] ??= uid()
    }
  for (const entry of [...(b?.effects ?? []), ...(b?.poses ?? []), ...(b?.strips ?? []), ...(b?.angles ?? [])])
    refs[entry.id] ??= uid()
}
const localNames = (link: Instance, label: string) => link.name + ' · ' + label
function mappedRig(r: Rig, link: Instance): Rig {
  const ids = link.bones!,
    idsL = link.layers
  return {
    bones: r.bones.map((b) => ({
      ...b,
      id: ids[b.id],
      name: localNames(link, b.name),
      follow: b.follow ? { ...b.follow, root: ids[b.follow.root] } : undefined,
      parent: b.parent ? ids[b.parent] : undefined,
    })),
    bindings: r.bindings.map((v) => ({
      ...v,
      bone: ids[v.bone],
      layer: idsL[v.layer],
      root: v.root ? idsL[v.root] : link.id,
    })),
    meshes: r.meshes.map((m) => ({
      ...m,
      layer: idsL[m.layer],
      vertices: m.vertices.map((v) => ({
        ...v,
        weights: Object.fromEntries(Object.entries(v.weights).map(([k, n]) => [ids[k], n])),
      })),
    })),
    seams: r.seams.map((s) => ({
      ...s,
      id: link.refs![s.id],
      bone: ids[s.bone],
      layers: s.layers.map((k) => idsL[k]),
    })),
  }
}
function syncRows<T extends object>(out: T[], old: T[], incoming: T[], key: (v: T) => string) {
  for (const item of incoming) {
    const prev = old.find((v) => key(v) === key(item)),
      i = out.findIndex((v) => key(v) === key(item))
    if (!prev && i < 0) out.push(item)
    else if (prev && i >= 0) {
      const patch = delta(out[i] as Record<string, unknown>, prev as Record<string, unknown>)
      out[i] = applyDelta(item, patch)
    }
  }
  for (const item of old)
    if (!incoming.some((v) => key(v) === key(item))) {
      const pos = out.findIndex((v) => key(v) === key(item))
      if (pos >= 0 && same(out[pos], item)) out.splice(pos, 1)
    }
}
function toolsFor(src: Project, link: Instance) {
  const b = src.production,
    layer = link.layers,
    clip = link.clips,
    bone = link.bones ?? {},
    other = link.refs ?? {}
  const id = (v: string) => other[v] ?? v
  const mapped = (table: Record<string, string>, aliases: Record<string, string>) =>
    Object.fromEntries(Object.entries(table).map(([d, s]) => [aliases[d], aliases[s]]))
  const inScope = (a: { clip: string }) => !!clip[a.clip]
  const poses = (b?.poses ?? []).filter(inScope).map((a) => ({
    ...a,
    id: id(a.id),
    name: localNames(link, a.name),
    clip: clip[a.clip],
    layers: a.layers.map((l) => ({ ...l, id: layer[l.id] ?? l.id })),
    bones: a.bones.map((n) => ({ ...n, id: bone[n.id] ?? n.id, name: localNames(link, n.name) })),
  }))
  const strips = (b?.strips ?? [])
    .filter((s) => inScope(s) && clip[s.source])
    .map((s) => ({
      ...s,
      id: id(s.id),
      clip: clip[s.clip],
      source: clip[s.source],
      map: mapped(s.map, layer),
      bones: mapped(s.bones, bone),
      name: localNames(link, s.name),
    }))
  const effects = (b?.effects ?? []).filter(inScope).map((e) => ({
    ...e,
    id: id(e.id),
    clip: clip[e.clip],
    layers: e.layers.map((k) => layer[k]),
    source: e.source ? layer[e.source] : undefined,
    relative: e.relative ? layer[e.relative] : undefined,
  }))
  const angles = (b?.angles ?? [])
    .filter((a) => inScope(a) && clip[a.source])
    .map((a) => ({
      ...a,
      id: id(a.id),
      clip: clip[a.clip],
      source: clip[a.source],
      group: link.id,
      layers: mapped(a.layers, layer),
    }))
  const turns = (b?.turns ?? [])
    .filter(inScope)
    .map((t) => ({ ...t, clip: clip[t.clip], group: link.id, angle: t.angle ? id(t.angle) : undefined }))
  const mouths = (b?.mouths ?? []).filter(inScope).map((v) => ({
    ...v,
    clip: clip[v.clip],
    layer: layer[v.layer],
    forms: v.forms.map((item) =>
      typeof item === 'string' && src.expressions?.some((e) => item === e.name || item === 'face:' + e.name)
        ? 'face:' + localNames(link, item.replace(/^face:/, ''))
        : item,
    ) as typeof v.forms,
  }))
  return { poses, strips, effects, angles, turns, mouths }
}
function syncTools(dst: Project, src: Project, link: Instance, prior?: { source: Project; link: Instance }) {
  const b = book(dst)
  const items = (source: Project, owner: Instance) =>
    mappedInk(source, owner.name, owner.clips, owner.layers, owner.ink)
  const nextInk = items(src, link),
    oldInk = prior && items(prior.source, prior.link)
  if (nextInk || oldInk) {
    const bank = flat(dst)
    syncRows(bank.drawings, oldInk?.drawings ?? [], nextInk?.drawings ?? [], (d) => d.id)
    syncRows((bank.modules ??= []), oldInk?.modules ?? [], nextInk?.modules ?? [], (m) => m.id)
    syncRows(bank.grades, oldInk?.grades ?? [], nextInk?.grades ?? [], (g) => g.id)
    for (const [id, beats] of nextInk?.beats ?? []) {
      if (!bank.beats[id] || same(bank.beats[id], oldInk?.beats.find(([k]) => k === id)?.[1]))
        bank.beats[id] = beats
    }
    if (!bank.colors.length && src.production?.flat?.colors.length)
      bank.colors = src.production.flat.colors.slice()
  }
  for (const [srcClip, dest] of masters(link)) {
    const r = src.production?.rigs?.[srcClip],
      before = prior?.source.production?.rigs?.[srcClip]
    if (!r) continue
    const mapped = mappedRig(r, link),
      old = before ? mappedRig(before, prior!.link) : undefined
    const rig = ((b.rigs ??= {})[dest] ??= { bones: [], bindings: [], meshes: [], seams: [] })
    syncRows(rig.bones, old?.bones ?? [], mapped.bones, (v) => v.id)
    syncRows(rig.bindings, old?.bindings ?? [], mapped.bindings, (v) => v.layer)
    syncRows(rig.meshes, old?.meshes ?? [], mapped.meshes, (v) => v.layer)
    syncRows(rig.seams, old?.seams ?? [], mapped.seams, (v) => v.id)
  }
  const next = toolsFor(src, link),
    old = prior ? toolsFor(prior.source, prior.link) : undefined
  syncRows((b.mouths ??= []), old?.mouths ?? [], next.mouths, (v) => v.clip + '/' + v.layer)
  syncRows((b.poses ??= []), old?.poses ?? [], next.poses, (v) => v.id)
  syncRows((b.strips ??= []), old?.strips ?? [], next.strips, (v) => v.id)
  syncRows((b.effects ??= []), old?.effects ?? [], next.effects, (v) => v.id)
  syncRows((b.angles ??= []), old?.angles ?? [], next.angles, (v) => v.id)
  syncRows((b.turns ??= []), old?.turns ?? [], next.turns, (v) => v.clip + '/' + v.group + '/' + v.at)
}

function mappedExpressions(src: Project, link: Instance) {
  const remap = (tiles: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(tiles).flatMap(([ref, n]) => (link.layers[ref] ? [[link.layers[ref], n]] : [])),
    )
  return (src.expressions ?? [])
    .map((exp) => ({
      name: localNames(link, exp.name),
      tiles: remap(exp.tiles),
      head: exp.head ? link.layers[exp.head] : undefined,
      byHead: exp.byHead
        ? Object.fromEntries(Object.entries(exp.byHead).map(([k, v]) => [k, remap(v)]))
        : undefined,
    }))
    .filter((exp) => Object.keys(exp.tiles).length || exp.head)
}
function extras(dst: Project, src: Project, link: Instance, prior?: { source: Project; link: Instance }) {
  const b = book(dst)
  syncRows(
    (dst.expressions ??= []),
    prior ? mappedExpressions(prior.source, prior.link) : [],
    mappedExpressions(src, link),
    (e) => e.name,
  )
  for (const [id, local] of Object.entries(link.layers)) {
    const tags = src.production?.tags?.[id],
      old = prior?.source.production?.tags?.[id]
    if (!prior || same(b.tags?.[local], old)) {
      if (tags) (b.tags ??= {})[local] = tags.slice()
      else if (b.tags) delete b.tags[local]
    }
  }
  if (dst.pixel && src.pixel) {
    const table = dst.pixel
    appendColors(table, src.pixel.colors)
    const map = src.pixel.colors.map((col) =>
      table.colors.findIndex((n) => n.toLowerCase() === col.toLowerCase()),
    )
    if (map.every((i) => i >= 0))
      for (const variant of src.pixel.variants) {
        const name = localNames(link, variant.name)
        if (table.variants.some((v) => v.name === name)) continue
        const colors = table.colors.slice()
        map.forEach((index, i) => (colors[index] = variant.colors[i]))
        if (!table.variants.some((v) => same(v.colors, colors))) table.variants.push({ name, colors })
      }
  }
  syncTools(dst, src, link, prior)
}
export async function instantiate(
  p: Project,
  entry: CatalogItem,
  opts: {
    name?: string
    locked?: boolean
    all?: boolean
    source?: string
    fit?: boolean
    embed?: boolean
    separate?: boolean
  } = {},
) {
  const link: Instance = {
    id: uid(),
    name: opts.name || entry.name,
    asset: entry.id,
    kind: entry.kind,
    version: entry.version,
    locked: !!opts.locked,
    target: (opts.separate ?? entry.kind === 'action') ? uid() : clipID(p),
    source: entry.active,
    layers: {},
    keys: {},
    clips: {},
    includeActions: opts.all ?? ['character', 'action', 'costume'].includes(entry.kind),
  }
  const src = await sourceFor(link)
  if (opts.source) link.source = clipID(clipProject(src, opts.source))
  fillMapping(src, link)
  const q: Project = {
    ...p,
    layers: p.layers.slice(),
    clips: p.clips?.slice() ?? [],
    assets: { ...p.assets },
    tileNames: { ...p.tileNames },
    expressions: p.expressions?.slice(),
    pixel: p.pixel ? structuredClone(p.pixel) : undefined,
    production: p.production ? structuredClone(p.production) : undefined,
  }
  const used = new Set(p.production?.links?.map((l) => l.name))
  let n = 2
  while (used.has(link.name)) link.name = (opts.name || entry.name) + ' ' + n++
  const b = book(q)
  if (!opts.embed) (b.links ??= []).push(link)
  graftAssets(q, link, src)
  const group = () => {
    const l = layer(link.name, src.width, src.height, { id: link.id })
    if (opts.fit) {
      l.scaleX.base = l.scaleY.base = 100 * Math.min(p.width / src.width, p.height / src.height)
      l.x.base = (p.width - src.width) / 2
      l.y.base = (p.height - src.height) / 2
    }
    return l
  }
  for (const a of actions(src)) {
    const id = link.clips[a.action.id]
    if (!id) continue
    const mapped = [group(), ...a.layers.map((l) => mapArt(l, link))]
    if (id === clipID(p)) q.layers.push(...mapped)
    else
      q.clips!.push({
        action: {
          id,
          name: link.name + ' · ' + a.action.name,
          order: 1 + Math.max(...actions(q).map((c) => c.action.order)),
        },
        layers: mapped,
        frames: a.frames,
        fps: a.fps,
        loop: a.loop,
      })
  }
  extras(q, src, link)
  await prepare(q)
  return { p: q, link }
}
export async function updateLink(p: Project, id: string, meta: CatalogItem) {
  const raw = savedScene(p)
  const prev = p.production?.links?.find((l) => l.id === id)
  if (!prev || prev.asset !== meta.id) throw Error('找不到工程引用')
  if (prev.locked) throw Error('该引用已锁版，先解锁才能更新')
  if (prev.version === meta.version) return p
  const link: Instance = {
    ...prev,
    bones: { ...prev.bones },
    refs: { ...prev.refs },
    version: meta.version,
    keys: {},
    layers: { ...prev.layers },
    clips: { ...prev.clips },
  }
  const src = await sourceFor(link)
  fillMapping(src, link)
  const q: RawProject = {
    ...raw,
    assets: { ...raw.assets },
    tileNames: { ...raw.tileNames },
    layers: raw.layers.slice(),
    expressions: raw.expressions?.slice(),
    pixel: raw.pixel ? structuredClone(raw.pixel) : undefined,
    clips: raw.clips?.map((c) => ({ ...c, layers: c.layers.slice() })),
    production: {
      ...structuredClone(p.production!),
      links: p.production!.links!.map((l) => (l.id === id ? link : l)),
    },
  }
  const old = baseFor(prev)
  for (const [origin, dest] of masters(link)) {
    const c = actions(src).find((a) => a.action.id === origin)
    if (!c) throw Error('新版本缺少正在使用的动作，请保留旧版或断开引用：' + origin)
    const target = actions(q).find((a) => a.action.id === dest)
    if (!target) {
      q.clips ??= []
      q.clips.push({
        ...c,
        action: { id: dest, name: link.name + ' · ' + c.action.name, order: actions(q).length },
        layers: [
          layer(link.name, src.width, src.height, { id: link.id }),
          ...c.layers.map((l) => mapArt(l, link)),
        ],
        audio: undefined,
      })
      continue
    }
    const had = actions(old).find((a) => a.action.id === c.action.id)
    for (const l of c.layers) if (!had?.layers.some((v) => v.id === l.id)) target.layers.push(mapArt(l, link))
  }
  // A second independent copy may still use a previously linked sheet.
  graftAssets(q, prev, old)
  // Keep renamed local tiles, but let untouched names follow the new master.
  for (const [key, oldKey] of Object.entries(prev.keys)) {
    const local = p.tileNames?.[oldKey],
      base = old.tileNames?.[key],
      newKey = link.keys[key]
    if (!local || !newKey || same(local, base)) continue
    const labels = src.tileNames?.[key]?.slice() ?? []
    for (let i = 0; i < local.length; i++) if (local[i] !== base?.[i]) labels[i] = local[i]
    ;(q.tileNames ??= {})[newKey] = Array.from({ length: labels.length }, (_, i) => labels[i] ?? '')
  }
  extras(q, src, link, { source: old, link: prev })
  const expanded = await hydrate(q)
  pruneAssets(expanded)
  const result = projectSpec.parse(expanded)
  await prepare(result)
  return result
}
export function externalRecord(row: CatalogItem, locked: boolean): External {
  return {
    asset: row.id,
    version: row.version,
    locked,
    frames: row.frames,
    fps: row.fps,
    width: row.width,
    height: row.height,
    audible: row.audible,
    usesFilmFrames: row.usesFilmFrames,
  }
}
