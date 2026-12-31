import { transferInk } from '../ink/exchange'
import { uid, type Project, type Clip, type ImageRef } from '../model'
import { actions } from '../clips'
import { book } from './data'
import { prepare } from '../images'

// The classic “import action” command is an independent copy. Preserve v3
// motion and only the dependent takes of that action, without importing a
// film timeline, a library link, or all the user's other shots.
export async function importMotion(
  dst: Project,
  src: Project,
  old: string,
  main: Clip,
  layers: Map<string, string>,
  tiles: Map<string, number[]>,
  sourceAssets: Record<string, string>,
  names: Project['tileNames'],
  sheets: Map<string, string>,
) {
  const a = src.production
  if (!a) return
  const b = book(dst)
  const clips = new Map([[old, main.action.id]])
  for (const [id] of clips)
    for (const s of [...(a.strips ?? []), ...(a.angles ?? [])])
      if (s.clip === id && !clips.has(s.source)) clips.set(s.source, uid())
  const local = (id: string) => {
    if (!layers.has(id)) layers.set(id, uid())
    return layers.get(id)!
  }
  const mapRefs = <T>(table: Record<string, T>) =>
    Object.fromEntries(Object.entries(table).map(([id, v]) => [local(id), v]))
  const copySheet = (im: ImageRef) => {
    const existing = sheets.get(im.asset)
    if (existing && dst.assets[existing]) return { ...im, asset: existing }
    const key = uid()
    sheets.set(im.asset, key)
    dst.assets[key] = sourceAssets[im.asset]
    if (names?.[im.asset]) (dst.tileNames ??= {})[key] = names[im.asset]
    return { ...im, asset: key }
  }
  const sounds = new Map<string, string>()
  const sound = (id: string) => {
    if (!sounds.has(id)) {
      const key = uid()
      sounds.set(id, key)
      ;(dst.sounds ??= {})[key] = src.sounds![id]
    }
    return sounds.get(id)!
  }
  const angleIDs = new Map(a.angles?.map((v) => [v.id, uid()]))
  for (const [id, clip] of clips) {
    if (id !== old) {
      const source = src.clips!.find((c) => c.action.id === id)!
      const c: Clip = {
        ...source,
        action: {
          id: clip,
          name: main.action.name + ' · ' + source.action.name,
          order: Math.max(...actions(dst).map((c) => c.action.order)) + 1,
        },
        layers: source.layers.map((l) => ({
          ...l,
          id: local(l.id),
          parent: l.parent ? local(l.parent) : undefined,
          image: l.image ? copySheet(l.image) : undefined,
        })),
        audio: source.audio ? { ...source.audio, id: sound(source.audio.id) } : undefined,
      }
      dst.clips!.push(c)
    }
    const r = a.rigs?.[id],
      cam = a.cameras[id]
    if (r)
      (b.rigs ??= {})[clip] = {
        bones: r.bones,
        bindings: r.bindings.map((v) => ({
          ...v,
          layer: local(v.layer),
          root: v.root ? local(v.root) : undefined,
        })),
        meshes: r.meshes.map((v) => ({ ...v, layer: local(v.layer) })),
        seams: r.seams.map((v) => ({ ...v, layers: v.layers.map(local) })),
      }
    if (cam)
      b.cameras[clip] = {
        ...cam,
        depth: mapRefs(cam.depth),
        follow: cam.follow ? local(cam.follow) : undefined,
      }
    const group = (name: string) => layers.get(name) ?? name
    for (const s of a.strips ?? [])
      if (s.clip === id)
        (b.strips ??= []).push({
          ...s,
          id: uid(),
          clip,
          source: clips.get(s.source)!,
          map: mapRefs(Object.fromEntries(Object.entries(s.map).map(([k, v]) => [k, local(v)]))),
        })
    for (const e of a.exposures)
      if (e.clip === id) b.exposures.push({ ...e, clip, layers: e.layers.map(local) })
    for (const e of a.effects ?? [])
      if (e.clip === id)
        (b.effects ??= []).push({
          ...e,
          id: uid(),
          clip,
          layers: e.layers.map(local),
          relative: e.relative ? local(e.relative) : undefined,
          source: e.source ? local(e.source) : undefined,
        })
    const audioIds = new Map<string, string>()
    for (const s of a.audio ?? [])
      if (s.clip === id) {
        const next = uid()
        audioIds.set(s.id, next)
        ;(b.audio ??= []).push({ ...s, id: next, clip, sound: sound(s.sound) })
      }
    for (const v of a.voices ?? [])
      if (v.clip === id)
        (b.voices ??= []).push({
          ...v,
          id: uid(),
          clip,
          source: v.source && audioIds.get(v.source),
          recording: v.recording && {
            ...v.recording,
            sound: sounds.get(v.recording.sound) ?? v.recording.sound,
          },
        })
    for (const v of a.angles ?? [])
      if (v.clip === id)
        (b.angles ??= []).push({
          ...v,
          id: angleIDs.get(v.id)!,
          clip,
          group: group(v.group),
          source: clips.get(v.source)!,
          layers: mapRefs(Object.fromEntries(Object.entries(v.layers).map(([k, v]) => [k, local(v)]))),
        })
    for (const v of a.turns ?? [])
      if (v.clip === id)
        (b.turns ??= []).push({
          ...v,
          clip,
          group: group(v.group),
          angle: v.angle ? angleIDs.get(v.angle) : undefined,
        })
    for (const v of a.mouths ?? [])
      if (v.clip === id) {
        const cells = id === old ? tiles.get(v.layer) : undefined
        ;(b.mouths ??= []).push({
          ...v,
          source: v.source && audioIds.get(v.source),
          recording: v.recording && {
            ...v.recording,
            sound: sounds.get(v.recording.sound) ?? v.recording.sound,
          },
          clip,
          layer: local(v.layer),
          forms: v.forms.map((n) => (typeof n === 'number' && cells ? (cells[n] ?? n) : n)) as typeof v.forms,
        })
      }
    for (const pose of a.poses ?? [])
      if (pose.clip === id)
        (b.poses ??= []).push({
          ...pose,
          id: uid(),
          clip,
          name: main.action.name + ' · ' + pose.name,
          layers: pose.layers.map((l) => ({
            ...l,
            id: local(l.id),
            tile: id === old && l.tile !== undefined ? (tiles.get(l.id)?.[l.tile] ?? l.tile) : l.tile,
          })),
        })
  }
  for (const [id, tags] of Object.entries(a.tags ?? {})) {
    const key = layers.get(id)
    if (key) (b.tags ??= {})[key] = [...new Set([...(b.tags?.[key] ?? []), ...tags])]
  }
  transferInk(dst, src, main.action.name, clips, layers, (key) => {
    const id = sheets.get(key) ?? uid()
    sheets.set(key, id)
    dst.assets[id] = sourceAssets[key]
    if (names?.[key]) (dst.tileNames ??= {})[id] = names[key]
    return id
  })
  const needed = new Set([...sheets.values()])
  await prepare({
    ...dst,
    assets: Object.fromEntries(Object.entries(dst.assets).filter(([key]) => needed.has(key))),
  })
}
