import type { Project } from '../model'
import { uid, projectSpec, layer } from '../model'
import { dropSounds } from '../audio'
import { prepare, dropImages } from '../images'
import { refKey, readAsset } from './references'
import type { External, Shot } from './data'
import { clipProject } from '../clips'
import { clockFacts } from '../ink/score'

const ready = new Map<string, Project>()
const editing = new Map<string, Project>()
const clocks = new Map<string, ReturnType<typeof clockFacts>>()
export function sourceClock(p: Project, s: Shot) {
  if (!s.external) return clockFacts(clipProject(p, s.clip))
  const id = key(s.external)
  const cached = clocks.get(id)
  if (cached) return cached
  const q = embedded.get(p)?.get(id) ?? ready.get(id)
  if (q) return clockFacts(q)
}
const pending = new Map<string, Promise<Project>>()
export const sceneKey = (e: External) => e.embedded ?? refKey(e.asset, e.version)
const key = sceneKey
const embedded = new WeakMap<Project, Map<string, Project>>()
export function embedSources(root: Project, sources: Map<string, Project>) {
  embedded.set(root, sources)
}
function dispose(scene: Project) {
  dropImages(Object.keys(scene.assets))
  dropSounds(Object.keys(scene.sounds ?? {}))
}
let fixed: string | undefined,
  epoch = 0
// Keep the currently displayed shot intact while a background render,
// an AI preview, or the audio mix requests another shot.
export function display(e?: External) {
  const id = e ? key(e) : undefined
  fixed = id
  return () => {
    if (fixed === id) fixed = undefined
  }
}
export function externalKeys() {
  return [...ready.keys()]
}
export function clearSources() {
  epoch++
  for (const scene of ready.values()) dispose(scene)
  ready.clear()
  pending.clear()
  editing.clear()
  clocks.clear()
  fixed = undefined
}
export function loaded(e: External) {
  return ready.has(key(e))
}
export function sourceScene(root: Project, shot: Shot) {
  if (!shot.external) return clipProject(root, shot.clip)
  const result = embedded.get(root)?.get(key(shot.external)) ?? ready.get(key(shot.external))
  if (!result) throw Error('请先载入镜头：' + shot.name)
  return result
}
function retain(id: string, scene: Project) {
  ready.delete(id)
  ready.set(id, scene)
  while (ready.size > 2) {
    const [old, p] = [...ready.entries()].find(([k]) => k !== fixed && k !== id)!
    dispose(p)
    ready.delete(old)
  }
  return scene
}
export function namespace(p: Project, prefix = uid() + '-') {
  for (const c of [p, ...(p.clips ?? [])]) {
    for (const l of c.layers) if (l.image) l.image.asset = prefix + l.image.asset
    for (const l of c.layers)
      for (const ref of Object.values(l.live?.program?.images ?? {})) ref.asset = prefix + ref.asset
    if (c.audio) c.audio.id = prefix + c.audio.id
  }
  for (const sound of p.production?.audio ?? []) sound.sound = prefix + sound.sound
  for (const voice of [...(p.production?.voices ?? []), ...(p.production?.mouths ?? [])])
    if (voice.recording) voice.recording.sound = prefix + voice.recording.sound
  const rename = <V>(m: Record<string, V>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [prefix + k, v]))
  p.assets = rename(p.assets)
  if (p.tileNames) p.tileNames = rename(p.tileNames)
  if (p.sounds) p.sounds = rename(p.sounds)
  return p
}
export async function readScene(root: Project, e: External) {
  if (!e.embedded) return readAsset(e.asset, e.version)
  const data = root.production?.packed?.[e.embedded]
  if (!data) throw Error('缺少内嵌镜头：' + e.asset)
  const raw = await fetch('data:application/gzip;base64,' + data)
  const stream = raw.body!.pipeThrough(new DecompressionStream('gzip'))
  const json = await new Response(stream).json()
  return projectSpec.parse(json)
}
// Batch camera edits may touch many external takes. Retain only the
// layer directory and lens tracks needed by the commands, not the art.
export async function prepareEditing(e: External, root: Project) {
  const id = key(e)
  if (editing.has(id)) return
  const src = ready.get(id) ?? (await readScene(root, e))
  const { name, action, version, width, height, loop, fps, frames, production: b } = src
  clocks.set(id, clockFacts(src))
  editing.set(id, {
    version,
    name,
    action,
    width,
    height,
    loop,
    fps,
    frames,
    assets: {},
    layers: src.layers.map((l) => layer(l.name, width, height, { id: l.id, image: l.image })),
    production: b ? { id: b.id, exposures: [], shots: [], cameras: b.cameras } : undefined,
  })
}
export function editingScene(p: Project, shot: Shot) {
  return (shot.external && editing.get(key(shot.external))) || sourceScene(p, shot)
}
export async function loadExternal(e: External, root: Project) {
  const id = key(e)
  const standalone = embedded.get(root)?.get(id)
  if (standalone) return standalone
  if (ready.has(id)) return retain(id, ready.get(id)!)
  if (pending.has(id)) return pending.get(id)!
  const issued = epoch
  const fetch = async () => {
    const scene = namespace(await readScene(root, e))
    if (
      scene.frames !== e.frames ||
      scene.fps !== e.fps ||
      scene.width !== e.width ||
      scene.height !== e.height
    )
      throw Error('外部镜头与登记的尺寸或时长不符')
    await prepare(scene)
    if (issued !== epoch) {
      dispose(scene)
      throw Error('载入镜头时已切换工程')
    }
    return retain(id, scene)
  }
  const promise = fetch()
  pending.set(id, promise)
  try {
    return await promise
  } finally {
    if (pending.get(id) === promise) pending.delete(id)
  }
}
