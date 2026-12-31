import { produce } from 'immer'
import { duplicateMotion, dropMotion } from './production/relations'
import {
  activeCell,
  allTracks,
  type Clip,
  type Layer,
  type Project,
  uid,
  pruneAssets,
  validParent,
  track,
  near,
  type Expression,
} from './model'
import { value } from './motion'
import { editCel } from './morph'
import { panelPose, panelReading } from './ink/panel-data'
import { sheets } from './ink/sprite'
import { materialIndex } from './ink/media-data'

export function current(p: Project): Clip {
  const { frames, fps, loop, layers, audio, markers, range } = p
  return {
    action: p.action ?? { id: 'main', name: '动作 1', order: 0 },
    frames,
    fps,
    loop,
    layers,
    audio,
    markers,
    range,
  }
}
export const actions = (p: Project) =>
  [current(p), ...(p.clips ?? [])].sort((a, b) => a.action.order - b.action.order)
export function clipProject(p: Project, id?: string): Project {
  if (!id || current(p).action.id === id || current(p).action.name === id) return p
  const target = p.clips?.find((c) => c.action.id === id || c.action.name === id)
  if (!target) throw Error('找不到动作：' + id)
  return {
    ...p,
    ...target,
    markers: target.markers,
    audio: target.audio,
    range: target.range,
    clips: [current(p), ...(p.clips ?? []).filter((c) => c !== target)],
  }
}
export function uniqueAction(p: Project, name: string) {
  name = name.trim()
  if (!name) throw Error('请输入动作名')
  if (actions(p).some((a) => a.action.name === name)) throw Error('已有同名动作')
  return name
}
export function duplicateClip(p: Project, name: string, t: number, still: boolean) {
  const c = structuredClone(current(p))
  for (const [i, l] of c.layers.entries()) {
    const media = l.live?.media
    if (media) {
      media.source = p.layers[i].live!.media!.source
      if (still) {
        const frame = materialIndex(media, t, p.fps)
        if (frame === undefined) l.visible = false
        media.freeze = frame ?? 0
        media.start = 0
        delete media.to
        delete media.timeKeys
      }
    }
    const pane = l.live?.panel
    if (!pane) continue
    const original = p.layers[i].live!.panel!
    // Share the immutable, already decoded source; only controls belong to
    // the new action. A held take also freezes the current local camera.
    pane.source = original.source
    pane.back = original.back
    if (!still) continue
    const pose = panelPose(original, t, p.fps)
    if (!pose) l.visible = false
    const { f, camera, turn, curl, quad } = panelReading(original, t, p.fps)
    pane.from = 0
    delete pane.to
    pane.clock = 'action'
    pane.timeKeys = [{ frame: 0, source: Math.min(original.source.frames - 1, f) }]
    pane.camera = [{ frame: 0, ...camera }]
    if (pane.paper) pane.paper.keys = [{ frame: 0, turn, curl }]
    if (quad) pane.quad = [{ frame: 0, points: quad }]
  }
  c.action = {
    id: uid(),
    name: uniqueAction(p, name),
    order: Math.max(...actions(p).map((a) => a.action.order)) + 1,
  }
  if (still) {
    for (const l of c.layers) {
      const cel = editCel(l, p, t)
      l.cells = [{ ...cel, t: 0 }]
      for (const tr of allTracks(l)) {
        tr.base = value(tr, t, p)
        tr.keys = []
      }
    }
    c.range = undefined
    c.markers = []
    c.audio = undefined
  }
  const production = p.production
    ? duplicateMotion(p.production, {
        old: current(p).action.id,
        next: c.action.id,
        uid,
        still: still ? t : undefined,
        frames: c.frames,
        sample: (tr, t) => value(tr, t, p),
      })
    : undefined
  return {
    ...p,
    ...c,
    production,
    version: p.version === 1 ? (2 as const) : p.version,
    clips: [current(p), ...(p.clips ?? [])],
  }
}
export function removeClip(p: Project) {
  const other = p.clips?.[0]
  if (!other) throw Error('至少保留一个动作')
  const old = current(p).action.id
  return produce(clipProject(p, other.action.id), (d) => {
    dropMotion(d, old)
    d.clips = d.clips?.filter((c) => c.action.id !== old)
    d.notes = d.notes?.filter((n) => n.clip !== old)
    pruneAssets(d)
  })
}
export function layerBy(p: Pick<Project, 'layers'>, ref: string) {
  const exact = p.layers.find((l) => l.id === ref)
  if (exact) return exact
  const named = p.layers.filter((l) => l.name === ref)
  if (named.length > 1) throw Error('图层「' + ref + '」重名，请指定 ID：' + named.map((l) => l.id).join('、'))
  if (!named.length) throw Error('图层未找到：' + ref)
  return named[0]
}
export function bindGroup(p: Project, targets: string[], ref: string | null, clearShared = true) {
  const removed: { layer: string; track: string; keys: number; base: number }[] = []
  const parent = ref ? layerBy(p, ref) : undefined
  const list = targets.map((id) => layerBy(p, id))
  for (const l of list) {
    if (l.locked) throw Error(l.name + ' 已锁定')
    if (!validParent(p, l.id, parent?.id)) throw Error('父层不能指向自身或子层')
  }
  for (const l of list) {
    if (l.parent === parent?.id) continue
    // Sprite importers often bake the same head translation into every facial
    // slot. Only remove a curve if it is literally the same animation.
    if (parent && clearShared && !l.parent) {
      for (const k of ['x', 'y'] as const) {
        const a = parent[k],
          b = l[k]
        if (
          a.base === b.base &&
          a.keys.length === b.keys.length &&
          a.keys.every((key, i) => {
            const m = b.keys[i]
            return (
              m.t === key.t &&
              m.v === key.v &&
              key.ease === m.ease &&
              String(m.curve) === String(key.curve) &&
              JSON.stringify(m.when) === JSON.stringify(key.when)
            )
          })
        ) {
          if (b.keys.length || b.base !== 0)
            removed.push({ layer: l.id, track: k, keys: b.keys.length, base: b.base })
          l[k] = track(0)
        }
      }
    }
    l.parent = parent?.id
  }
  return removed
}
export function tileName(p: Project, l: Layer, tile: number) {
  const name = l.image && p.tileNames?.[l.image.asset]?.[tile]
  return name || '图块 ' + (tile + 1)
}
export function renameTile(p: Project, l: Layer, tile: number, name: string) {
  if (!l.image || tile < 0 || tile >= l.image.rows * l.image.cols || !Number.isInteger(tile))
    throw Error('无效的图块')
  if (p.version === 1) p.version = 2
  p.tileNames ??= {}
  const labels = (p.tileNames[l.image.asset] ??= Array.from({ length: l.image.rows * l.image.cols }, () => ''))
  const alias = name.trim()
  if (alias && labels.some((v, i) => v === alias && i !== tile)) throw Error('同一图层中已有同名图块')
  while (labels.length <= tile) labels.push('')
  labels[tile] = alias
}
export function setTile(p: Project, l: Layer, time: number, tile: number | string) {
  if (l.locked) throw Error(l.name + ' 已锁定')
  if (!l.image) throw Error(l.name + ' 不是位图层')
  const n = typeof tile === 'string' ? p.tileNames?.[l.image.asset]?.indexOf(tile) : tile
  if (n === undefined || !Number.isInteger(n) || n < 0 || n >= l.image.cols * l.image.rows)
    throw Error('图块不存在：' + tile)
  if (!Number.isFinite(time) || time < 0 || time >= p.frames) throw Error('帧号超出动作时长')
  const cell = l.cells.find((c) => near(time, c.t)) ?? editCel(l, p, time, true)
  cell.tile = n
}
export function putFace(p: Project, name: string, ids: string[], time: number) {
  const tiles: Record<string, number> = {}
  for (const id of ids) {
    const l = layerBy(p, id)
    if (l.image) tiles[l.id] = activeCell(l, time).tile ?? 0
  }
  if (!name.trim() || !Object.keys(tiles).length) throw Error('请命名并选择表情部件')
  if (p.expressions?.some((e) => e.name === name.trim())) throw Error('已有同名表情')
  if (p.version === 1) p.version = 2
  ;(p.expressions ??= []).push({ name: name.trim(), tiles })
}
export function applyFace(p: Project, exp: Expression, time: number) {
  const head = p.layers.find((l) => l.id === exp.head)
  const key = head ? String(activeCell(head, time).tile ?? 0) : ''
  const pairs = Object.entries(exp.byHead?.[key] ?? exp.tiles)
  let count = 0
  for (const [id, n] of pairs) {
    let l = p.layers.find((l) => l.id === id)
    if (!l) {
      const donor = p.clips?.flatMap((c) => c.layers).find((l) => l.id === id && l.image)
      const names = donor?.image && p.tileNames?.[donor.image.asset]
      const empty = names?.indexOf('空白') ?? -1
      if (donor?.image && empty >= 0 && n !== empty) {
        l = {
          ...donor,
          image: { ...donor.image },
          x: track(),
          y: track(),
          parent: head?.id,
          cells: [{ t: 0, tile: empty, paths: [] }],
        }
        p.layers.push(l)
      }
    }
    if (l) {
      setTile(p, l, time, n)
      count++
    }
  }
  if (!count) throw Error('当前动作没有对应的表情部件')
}
export function linkedLayers(p: Project, asset: string) {
  return [p, ...(p.clips ?? [])].flatMap((c) => c.layers.filter((l) => l.image?.asset === asset))
}
export function replaceSheet(p: Project, old: string, id: string, src: string) {
  const list = linkedLayers(p, old)
  if (!list.length) throw Error('图块已更换，请重新选择')
  if (list.some((l) => l.locked)) throw Error('该图块还有被锁定的引用，请先解锁')
  p.assets[id] = src
  for (const l of list) l.image!.asset = id
  for (const c of [p, ...(p.clips ?? [])])
    for (const l of c.layers)
      for (const ref of sheets(l))
        if (ref.asset === old) {
          if (l.locked) throw Error('贴图被锁定的程序层引用：' + l.name)
          ref.asset = id
        }
  if (p.tileNames?.[old]) p.tileNames[id] = p.tileNames[old]
  pruneAssets(p)
}
export function describeActions(p: Project) {
  return actions(p).map(({ action, frames, fps, loop, audio, range }) => ({
    ...action,
    frames,
    fps,
    loop,
    range,
    audio: audio?.name,
  }))
}
