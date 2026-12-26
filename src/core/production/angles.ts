import { z } from 'zod'
import { type Project, type Layer, idSpec, at, uid, activeCell } from '../model'
import { clipProject, layerBy } from '../clips'
import { type Matrix, mul, inverse, transform } from '../motion'
import { name, book, clipID } from './data'
export const angleCommand = z.strictObject({
  op: z.literal('angle'),
  id: idSpec.optional(),
  name: name.optional(),
  source: z.string().optional(),
  group: name.optional(),
  map: z.record(idSpec, idSpec).optional(),
  remove: z.boolean().optional(),
})
export const turnCommand = z.strictObject({
  op: z.literal('turn'),
  frame: at,
  angle: idSpec.nullable().optional(),
  group: name.optional(),
  mirror: z.boolean().optional(),
  axis: z.number().optional(),
  remove: z.boolean().optional(),
})
export function editAngle(p: Project, c: z.infer<typeof angleCommand> | z.infer<typeof turnCommand>) {
  const b = book(p),
    clip = clipID(p)
  if (c.op === 'angle') {
    const all = (b.angles ??= []),
      old = all.find((a) => a.id === c.id)
    if (c.remove) {
      if (!old) throw Error('角度不存在')
      b.angles = all.filter((a) => a !== old)
      b.turns = b.turns?.filter((t) => t.angle !== c.id)
      return
    }
    const donor = clipProject(p, c.source ?? old?.source)
    if (clipID(donor) === clip) throw Error('请先准备另一动作中的角度原画')
    const map: Record<string, string> = {}
    const group = c.group ?? old?.group ?? '角色'
    const owner = b.links?.find((l) => l.id === group)
    if (c.map)
      for (const [dest, ref] of Object.entries(c.map)) map[layerBy(p, dest).id] = layerBy(donor, ref).id
    else
      for (const l of p.layers) {
        if (owner && !Object.values(owner.layers).includes(l.id)) continue
        const other = donor.layers.find((s) => s.id === l.id) ?? donor.layers.find((s) => s.name === l.name)
        if (other) map[l.id] = other.id
      }
    if (!Object.keys(map).length) throw Error('没有同名部件，请指定对应关系')
    const set = {
      id: c.id ?? uid(),
      source: clipID(donor),
      clip,
      layers: map,
      group,
      name: c.name ?? old?.name ?? donor.action?.name ?? '动作 1',
    }
    if (old) all[all.indexOf(old)] = set
    else all.push(set)
    return set.id
  }
  if (c.frame >= p.frames) throw Error('转身帧超出动作')
  const angle = b.angles?.find((a) => a.id === c.angle && a.clip === clip)
  if (c.angle && !angle) throw Error('当前动作没有此角度')
  const group = angle?.group ?? c.group ?? '角色'
  const list = (b.turns ??= []),
    old = list.find((t) => t.clip === clip && t.group === group && t.at === c.frame)
  if (old) list.splice(list.indexOf(old), 1)
  if (!c.remove)
    list.push({ clip, group, at: c.frame, angle: angle?.id, mirror: !!c.mirror, axis: c.axis ?? p.width / 2 })
  list.sort((a, b) => a.at - b.at)
}
export function applyViews(p: Project, layers: Layer[], time: number) {
  const mirrors = new Map<string, Matrix>()
  const b = p.production!,
    clip = clipID(p)
  const turns = b.turns?.filter((k) => k.clip === clip && k.at <= time) ?? []
  for (const group of new Set(turns.map((t) => t.group))) {
    const k = turns.findLast((t) => t.group === group)!
    const available = b.angles?.filter((a) => a.clip === clip && a.group === group) ?? []
    const view = available.find((a) => a.id === k.angle)
    const actor = b.links?.find((l) => l.id === group)
    const root = p.layers.find((l) => l.id === group)
    const affected = new Set(available.flatMap((a) => Object.keys(a.layers)))
    if (actor) for (const id of Object.values(actor.layers)) affected.add(id)
    if (root) {
      affected.add(root.id)
      for (const l of p.layers) {
        let a = l
        while (a.parent) {
          if (a.parent === root.id) {
            affected.add(l.id)
            break
          }
          a = layerBy(p, a.parent)
        }
      }
    }
    const flip: Matrix = [-1, 0, 0, 1, 2 * k.axis, 0]
    const base = root ? transform(root, p, time) : undefined
    const reflection = base ? mul(base, mul(flip, inverse(base))) : flip
    const source = view ? clipProject(p, view.source) : undefined
    for (const l of layers) {
      if (affected.size && !affected.has(l.id)) continue
      if (k.mirror) mirrors.set(l.id, reflection)
      if (view && source && view.layers[l.id]) {
        const donor = layerBy(source, view.layers[l.id])
        const cel = activeCell(donor, Math.min(time, source.frames - 1))
        const old = l.cells[0],
          r = donor.image
        const tile = old.tile ?? 0
        const label = l.image && p.tileNames?.[l.image.asset]?.[tile]
        const match = r && label ? p.tileNames?.[r.asset]?.indexOf(label) : undefined
        const n = match !== undefined && match >= 0 ? match : r && tile < r.rows * r.cols ? tile : cel.tile
        l.image = r
        l.cells = [{ t: 0, tile: n, paths: cel.paths }]
      }
    }
  }
  return (id: string, m: Matrix): Matrix => (mirrors.has(id) ? mul(mirrors.get(id)!, m) : m)
}
