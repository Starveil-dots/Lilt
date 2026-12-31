import { type Layer, type Project, projectSpec } from '../model'
import { type PanelSource, type Panel, panelPose } from '../ink/panel-data'
import { productionView } from './cuts'
import { preparePrograms } from '../ink/program'
import type { Bitmap } from '../images'
import type { Matrix } from '../motion'
import { requireFrame } from './evaluate'
import { offlineMedia } from './media-state'

type Prepared = { project: Project; bitmaps: Map<string, Bitmap>; ready?: Promise<void> }
const prepared = new WeakMap<PanelSource, Prepared>()
export type PanelFrame = {
  definition: Panel
  view: Project
  t: number
  matrix: Matrix
  turn: number
  curl: number
  quad?: import('../ink/panel-data').Quad
  bitmaps: Map<string, Bitmap>
  shown?: Set<string>
}
export const panelFrames = new WeakMap<Layer, PanelFrame>()
const scenes = new WeakMap<PanelFrame, { p: Project; t: number; shown?: Set<string> }>()
export function panelScene(pane: PanelFrame) {
  const old = scenes.get(pane)
  if (old) return old
  const { p, t } = requireFrame(pane.view, pane.t)
  const scene = { p, t, shown: pane.shown }
  scenes.set(pane, scene)
  return scene
}
export function includedLayer(l: Layer, shown?: Set<string>) {
  return !shown || shown.has(l.id) || (l.id.startsWith('@wrap:') && shown.has(l.id.slice(6)))
}
function read(source: PanelSource) {
  let entry = prepared.get(source)
  if (entry) return entry
  const root = projectSpec.parse(JSON.parse(source.data))
  if (
    [root, ...(root.clips ?? [])].some((c) => c.layers.some((l) => l.live?.panel)) ||
    root.production?.shots.some((s) => s.external)
  )
    throw Error('分窗只接受已冻结的独立原画，不可递归引用分窗或外部工程')
  const project = productionView(root, { film: source.film, language: source.language })
  if (
    project.frames !== source.frames ||
    project.fps !== source.fps ||
    project.width !== source.width ||
    project.height !== source.height
  )
    throw Error('分窗的尺寸、时长与源版不符')
  entry = { project, bitmaps: new Map() }
  prepared.set(source, entry)
  return entry
}
export async function preparePanels(p: Project, decode: (id: string, src: string) => Promise<Bitmap>) {
  const sources = new Map<string, PanelSource>()
  const load = (source: PanelSource) => {
    const existing = prepared.get(source)
    if (existing?.ready) {
      sources.set(source.data, source)
      return existing.ready
    }
    const old = sources.get(source.data)
    if (
      old &&
      old.film === source.film &&
      old.language === source.language &&
      old.width === source.width &&
      old.height === source.height &&
      old.fps === source.fps &&
      old.frames === source.frames
    )
      prepared.set(source, read(old))
    else sources.set(source.data, source)
    const item = read(source)
    return (item.ready ??= (async () => {
      await preparePrograms(item.project)
      await offlineMedia(item.project)
      for (const [id, src] of Object.entries(item.project.assets)) {
        item.bitmaps.set(id, await decode(id, src))
      }
    })().catch((e) => {
      prepared.delete(source)
      throw e
    }))
  }
  for (const clip of [p, ...(p.clips ?? [])])
    for (const l of clip.layers) {
      const panel = l.live?.panel
      if (!panel) continue
      await load(panel.source)
      if (panel.back) await load(panel.back)
    }
}
export function attachPanel(
  l: Layer,
  panel: Panel,
  frame: number,
  fps: number,
  filmFrame: number,
  filmFps: number,
) {
  const pose = panelPose(
    panel,
    panel.clock === 'film' ? filmFrame : frame,
    panel.clock === 'film' ? filmFps : fps,
  )
  if (!pose) {
    l.visible = false
    return
  }
  const { source, at, matrix, turn, curl } = pose
  const { project, bitmaps } = read(source)
  panelFrames.set(l, {
    definition: panel,
    view: project,
    t: at,
    matrix,
    turn,
    curl,
    quad: pose.quad,
    bitmaps,
    shown: source.layers ? new Set([...source.layers, '__lilt_captions']) : undefined,
  })
}
