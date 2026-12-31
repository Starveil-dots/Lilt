import { type Project, type Layer, type Clip, uid } from '../model'
import type { Instance } from '../production/data'
import type { Contact, Flat, Live } from './schema'
import { layerSeed } from './program'
import { score, flat } from './score'
import { clipProject } from '../clips'

type Bank = NonNullable<Instance['ink']>
const remap = <T, U>(items: Record<string, T> | undefined, map: (item: T) => U) =>
  items ? Object.fromEntries(Object.entries(items).map(([name, item]) => [name, map(item)])) : undefined

export function reserveInk(src: Project, old?: Bank): Bank | undefined {
  const f = src.production?.flat
  if (!f) return old
  const ids: Bank = { drawings: { ...old?.drawings }, modules: { ...old?.modules }, grades: { ...old?.grades } }
  for (const k of ['drawings', 'modules', 'grades'] as const)
    for (const item of f[k] ?? []) ids[k][item.id] ??= uid()
  return ids
}
export function mapInk(
  l: Layer,
  local: (id: string) => string,
  bank?: Bank,
  asset: (id: string) => string = (id) => id,
) {
  const a = l.live
  if (!bank) return {}
  const art = (id: string) => bank.drawings[id] ?? id
  const contact = (u: Contact) => ({ ...u, layer: local(u.layer) })
  const live: Live | undefined = a
    ? {
        ...a,
        cards: a.cards?.map((k) => ({ ...k, art: art(k.art) })),
        dock: a.dock ? { ...a.dock, source: contact(a.dock.source) } : undefined,
        cord: a.cord
          ? {
              ...a.cord,
              start: contact(a.cord.start),
              end: a.cord.end ? contact(a.cord.end) : undefined,
              groundLayer: a.cord.groundLayer && local(a.cord.groundLayer),
              wrap: a.cord.wrap && { ...a.cord.wrap, layer: local(a.cord.wrap.layer) },
            }
          : undefined,
        part: a.part ? { ...a.part, owner: local(a.part.owner) } : undefined,
        text: a.text ? { ...a.text, cord: a.text.cord ? local(a.text.cord) : undefined } : undefined,
        program: a.program
          ? {
              ...a.program,
              images: remap(a.program.images, (ref) => ({ ...ref, asset: asset(ref.asset) })),
              seed: a.program.seed ?? layerSeed(l.id),
              uses: remap(a.program.uses, art),
              cards: remap(a.program.cards, local),
              modules: a.program.modules?.map((id) => bank.modules[id] ?? id),
              inputs: remap(a.program.inputs, contact),
            }
          : undefined,
      }
    : undefined
  return {
    live,
    pins: l.pins.map((pin) => ({
      ...pin,
      closed: pin.closed ? art(pin.closed) : undefined,
      half: pin.half ? art(pin.half) : undefined,
    })),
  }
}
export function dependencies(l: Layer) {
  const a = l.live
  return [
    a?.dock?.source.layer,
    a?.part?.owner,
    a?.cord?.start.layer,
    a?.cord?.end?.layer,
    a?.cord?.groundLayer,
    a?.cord?.wrap?.layer,
    a?.text?.cord,
    ...Object.values(a?.program?.cards ?? {}),
    ...Object.values(a?.program?.inputs ?? {}).map((v) => v.layer),
  ].filter((id): id is string => !!id)
}
export function neededInk(f: Flat, clips: Clip[], keep: Set<string>): Flat {
  const assets = new Set<string>(),
    code = new Set<string>()
  for (const l of clips.flatMap((c) => c.layers)) {
    const a = l.live
    for (const id of [
      ...(a?.cards?.map((k) => k.art) ?? []),
      ...Object.values(a?.program?.uses ?? {}),
      ...l.pins.flatMap((pin) => [pin.half, pin.closed]),
    ])
      if (id) assets.add(id)
    for (const id of a?.program?.modules ?? []) code.add(id)
  }
  const include = (id: string) => clips.some((c) => c.action.id === id)
  return {
    ...f,
    ignores: f.ignores?.filter((r) => include(r.clip) && r.layers.every((id) => keep.has(id))),
    drawings: f.drawings.filter((v) => assets.has(v.id)),
    modules: f.modules?.filter((v) => code.has(v.id)),
    grades: f.grades
      .filter((g) => !g.shot && include(g.clip) && (!g.layers.length || g.layers.some((id) => keep.has(id))))
      .map((g) => ({
        ...g,
        layers: g.layers.filter((id) => keep.has(id)),
        rim: g.rim && { ...g.rim, protect: g.rim.protect?.filter((a) => !a.layer || keep.has(a.layer)) },
      })),
    beats: Object.fromEntries(Object.entries(f.beats).filter(([id]) => include(id))),
    songStarts: Object.fromEntries(Object.entries(f.songStarts ?? {}).filter(([id]) => include(id))),
    subtitles: [],
    language: 'none',
  }
}
export function mappedInk(
  src: Project,
  name: string,
  clips: Record<string, string>,
  layers: Record<string, string>,
  bank?: Bank,
  group = true,
) {
  const f = src.production?.flat
  if (!f || !bank) return
  const label = (s: string) => name.slice(0, 64) + ' · ' + s.slice(0, 92)
  const drawings = f.drawings.map((v) => ({ ...v, name: label(v.name), id: bank.drawings[v.id] }))
  const modules = (f.modules ?? []).map((v) => ({ ...v, name: label(v.name), id: bank.modules[v.id] }))
  const grades = f.grades
    .filter((g) => !g.shot && !!clips[g.clip])
    .map((g) => ({
      ...g,
      id: bank.grades[g.id],
      clip: clips[g.clip],
      rim: g.rim && {
        ...g.rim,
        protect: g.rim.protect?.map((a) => (a.layer ? { ...a, layer: layers[a.layer] } : a)),
      },
      layers: (g.layers.length || !group ? g.layers : clipProject(src, g.clip).layers.map((l) => l.id)).map(
        (id) => layers[id],
      ),
    }))
  const beats = Object.entries(clips).flatMap(([a, b]) => {
    const grid = score(clipProject(src, a))
    return grid ? [[b, grid] as const] : []
  })
  return { drawings, modules, grades, beats }
}
export function transferInk(
  dst: Project,
  source: Project,
  title: string,
  clips: Map<string, string>,
  layers: Map<string, string>,
  asset?: (id: string) => string,
) {
  const f = source.production?.flat
  if (!f) return
  const b = flat(dst)
  const all = [dst, ...(dst.clips ?? [])]
  const bank = reserveInk(source)!
  for (const clip of clips.values()) {
    const owner = all.find((c) => (c.action?.id ?? 'main') === clip)!
    owner.layers = owner.layers.map((l) => ({ ...l, ...mapInk(l, (k) => layers.get(k) ?? k, bank, asset) }))
  }
  const ink = mappedInk(source, title, Object.fromEntries(clips), Object.fromEntries(layers), bank, false)!
  b.drawings.push(...ink.drawings)
  ;(b.modules ??= []).push(...ink.modules)
  b.grades.push(...ink.grades)
  for (const rule of f.ignores ?? []) {
    const clip = clips.get(rule.clip)
    if (!clip || rule.layers.some((k) => !layers.has(k))) continue
    ;(b.ignores ??= []).push({ ...rule, id: uid(), clip, layers: rule.layers.map((id) => layers.get(id)!) })
  }
  for (const [clip, map] of ink.beats) b.beats[clip] = map
  for (const s of f.subtitles) if (clips.has(s.clip)) b.subtitles.push({ ...s, clip: clips.get(s.clip)! })
  if (!b.style) b.style = f.style
  if (!b.colors.length) b.colors = f.colors.slice()
  if (b.subtitles.length === f.subtitles.length) b.language = f.language
}
