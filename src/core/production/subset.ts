import { dependencies, neededInk } from '../ink/exchange'
import { type Project, pruneAssets } from '../model'
import { actions, layerBy } from '../clips'
import { clipID } from './data'
import { checkRelations } from './relations'

// Keep unselected ancestors as transform-only nodes. Never accidentally
// publish their artwork when the maker selects just a costume or a prop.
export function subset(
  p: Project,
  parts: string[],
  children: boolean,
  all: boolean,
  dependenciesAcrossClips?: Set<string>,
): Project {
  const selected = new Set(parts.map((ref) => layerBy(p, ref).id))
  for (const id of dependenciesAcrossClips ?? []) selected.add(id)
  const clips = all ? actions(p) : [actions(p).find((c) => c.action.id === clipID(p))!]
  const b = p.production
    ? { ...p.production, shots: [], music: undefined, packed: undefined, links: undefined }
    : undefined
  const ids = new Set(clips.map((c) => c.action.id))
  const images = new Set(selected)
  if (children)
    for (const id of images)
      for (const c of clips) for (const l of c.layers) if (l.parent === id) images.add(l.id)
  // A seam or an alpha matte cannot be exported half-connected.
  for (const id of images)
    for (const c of clips) {
      const current = c.layers.find((l) => l.id === id)
      if (current) {
        for (const ref of dependencies(current)) images.add(ref)
        if (current.live?.cards || current.live?.program)
          for (const l of c.layers) if (l.live?.part?.owner === id) images.add(l.id)
      }
      for (const e of b?.effects ?? [])
        if (e.clip === c.action.id && e.layers.includes(id)) {
          if (e.source) images.add(e.source)
          if (dependenciesAcrossClips && e.relative) images.add(e.relative)
        }
      if (dependenciesAcrossClips) {
        for (const view of b?.angles ?? [])
          if (view.clip === c.action.id && view.layers[id]) images.add(view.layers[id])
        for (const strip of b?.strips ?? [])
          if (strip.clip === c.action.id && strip.map[id]) images.add(strip.map[id])
      }
      for (const j of b?.rigs?.[c.action.id]?.seams ?? [])
        if (j.layers.includes(id)) j.layers.forEach((l) => images.add(l))
    }
  const keep = new Set(images)
  for (const id of keep)
    for (const c of clips) {
      const parent = c.layers.find((l) => l.id === id)?.parent
      if (parent) keep.add(parent)
      const root = b?.rigs?.[c.action.id]?.bindings.find((a) => a.layer === id)?.root
      if (root) keep.add(root)
    }
  const take = clips
    .map((clip) => ({
      ...clip,
      layers: clip.layers
        .filter((l) => keep.has(l.id))
        .map((l) =>
          images.has(l.id)
            ? l
            : { ...l, live: undefined, pins: [], image: undefined, cells: [{ t: 0, paths: [] }] },
        ),
    }))
    .filter((c) => c.layers.length)
  const primary = take.find((c) => c.action.id === clipID(p))!
  for (const id of ids) if (!take.some((c) => c.action.id === id)) ids.delete(id)
  const table = <T>(m: Record<string, T>) =>
    Object.fromEntries(Object.entries(m).filter(([id]) => keep.has(id)))
  const q: Project = {
    ...p,
    layers: primary.layers,
    clips: take.filter((c) => c !== primary),
    assets: { ...p.assets },
    tileNames: { ...p.tileNames },
    sounds: { ...p.sounds },
    production: b,
    expressions: p.expressions
      ?.map((f) => ({
        ...f,
        tiles: table(f.tiles),
        head: f.head && keep.has(f.head) ? f.head : undefined,
        byHead: f.byHead
          ? Object.fromEntries(Object.entries(f.byHead).map(([n, v]) => [n, table(v)]))
          : undefined,
      }))
      .filter((f) => Object.keys(f.tiles).length),
  }
  if (b) {
    const inScope = (a: { clip: string }) => ids.has(a.clip)
    b.tags = table(b.tags ?? {})
    if (b.flat) b.flat = neededInk(b.flat, take, keep)
    b.exposures = b.exposures
      .filter(inScope)
      .map((e) => ({ ...e, layers: e.layers.filter((id) => keep.has(id)) }))
      .filter((e) => e.layers.length)
    b.effects = b.effects
      ?.filter(inScope)
      .map((e) => ({
        ...e,
        layers: e.layers.filter((id) => keep.has(id)),
        relative: e.relative && keep.has(e.relative) ? e.relative : undefined,
      }))
      .filter((e) => e.target === 'frame' || e.layers.length)
    b.angles = b.angles
      ?.filter((a) => inScope(a) && ids.has(a.source))
      .map((a) => ({
        ...a,
        layers: Object.fromEntries(Object.entries(a.layers).filter(([k, n]) => keep.has(k) && keep.has(n))),
      }))
      .filter((a) => Object.keys(a.layers).length)
    b.turns = b.turns?.filter((t) => inScope(t) && (!t.angle || b.angles?.some((a) => a.id === t.angle)))
    b.mouths = b.mouths?.filter((v) => inScope(v) && images.has(v.layer))
    b.audio = b.audio?.filter(inScope)
    b.voices = b.voices?.filter(inScope)
    b.cameras = {}
    b.rigs = Object.fromEntries(
      Object.entries(b.rigs ?? {})
        .filter(([id]) => ids.has(id))
        .map(([id, r]) => [
          id,
          {
            ...r,
            seams: r.seams.filter((j) => j.layers.every((k) => images.has(k))),
            bindings: r.bindings.filter((a) => keep.has(a.layer)),
            meshes: r.meshes.filter((m) => images.has(m.layer)),
          },
        ]),
    )
    b.poses = b.poses?.filter(inScope).map((v) => ({ ...v, layers: v.layers.filter((l) => keep.has(l.id)) }))
    b.strips = b.strips
      ?.filter((s) => inScope(s) && ids.has(s.source))
      .map((s) => ({
        ...s,
        map: Object.fromEntries(Object.entries(s.map).filter(([k, n]) => keep.has(k) && keep.has(n))),
      }))
      .filter((s) => Object.keys(s.map).length || Object.keys(s.bones).length)
  }
  pruneAssets(q)
  checkRelations(q)
  return q
}
