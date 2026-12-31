import { type Project, activeCell } from '../model'
import { point, transform, value } from '../motion'
import { layerBy } from '../clips'
import { paintResults, partFrames } from './stage'
import { wires } from './cord'
import { evaluate, requireFrame } from '../production/evaluate'
import { readyFrame, shotFrame } from '../production/cuts'
import { clipID } from '../production/data'
import { waitFrame } from '../png'
import { writeTrails } from '../production/trail-table'
import type { Query } from '../production/edit'
export const inkTopics = ['drawings', 'anchors', 'cords', 'programs', 'performance', 'modules']
function anchorsFor(l: Project['layers'][number], p: Project, t: number, full = false) {
  const act = partFrames.get(l),
    m = transform(l, p, t)
  return Object.fromEntries(
    [...(act?.points ?? [])].map(([name, n]) => [
      name,
      {
        local: n.local,
        world: n.world,
        screen: point(m, n.local.x, n.local.y),
        basis: act?.axes?.get(name),
        curve: full ? act?.guides?.get(name) : act?.guides?.get(name)?.map((a) => a.length),
      },
    ]),
  )
}
export async function anchorRange(
  view: Project,
  req: Query,
  aborted?: () => boolean,
  report?: (n: number, label: string, f: number, total: number) => void,
) {
  const range = req.from !== undefined || req.to !== undefined
  if (range && req.time !== undefined) throw Error('接点按单帧 time 或区间 from / to 查询，不能混用')
  const start = req.time ?? req.from ?? 0,
    end = req.to ?? (range ? view.frames : start + 1)
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > view.frames ||
    start >= end
  )
    throw Error('接点区间需在 0 到 ' + view.frames + ' 之间，使用整数帧，结束帧不含')
  const rows = []
  let tick = performance.now()
  for (let at = start; at < end; at++) {
    if (aborted?.()) throw Error('接点查询已取消')
    await readyFrame(view, at, true)
    const raw = shotFrame(view, at),
      f = requireFrame(view, at)
    const items = req.layers ? req.layers.map((id) => layerBy(f.p, id)) : f.p.layers
    const layers = items.flatMap((l) => {
      if (req.id && l.id !== req.id) return []
      const anchors = anchorsFor(l, f.p, f.t, !!req.full)
      return Object.keys(anchors).length
        ? [{ id: l.id, name: l.name, art: partFrames.get(l)?.art, anchors }]
        : []
    })
    rows.push({ frame: at, sourceFrame: raw.t, shot: raw.shot?.id, action: clipID(raw.p), layers })
    if (performance.now() - tick > 45 || at + 1 === end) {
      report?.((at + 1 - start) / (end - start), '导出接点', at + 1 - start, end - start)
      if (at + 1 < end) await waitFrame()
      tick = performance.now()
    }
  }
  return req.format === 'tsv' ? writeTrails(rows) : rows
}
export function readInk(p: Project, topic: string, req: Query, view = p, playhead = req.time ?? 0) {
  const all = p.production?.flat?.drawings ?? []
  if (topic === 'modules')
    return (p.production?.flat?.modules ?? [])
      .filter((m) => !req.id || m.id === req.id)
      .map(({ code, ...m }) => ({ ...m, chars: code.length, code: req.id && req.full ? code : undefined }))
  if (topic === 'drawings')
    return all
      .filter((a) => !req.id || a.id === req.id || a.name === req.id)
      .map((a) =>
        req.full && req.id
          ? a
          : {
              id: a.id,
              name: a.name,
              points: a.points,
              paths: a.paths.length,
              parts: Object.entries(a.parts ?? {}).map(([name, v]) => ({ name, paths: v.length })),
            },
      )
  const filter = req.layers?.map((ref) => layerBy(p, ref).id)
  const t = req.time ?? 0
  const { p: q, t: at } = evaluate(view, playhead)
  const selected = q.layers.filter(
    (l) => l.live && (!filter || filter.includes(l.id)) && (!req.id || l.id === req.id),
  )
  const list = selected.map((l) => {
    const live = l.live!,
      act = partFrames.get(l)
    const anchors = anchorsFor(l, q, at, req.full)
    const prog = live.program
    const wire = wires.get(l)
    const stats = req.full
      ? act?.stats
      : act?.stats &&
        Object.fromEntries(Object.entries(act.stats).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]))
    return {
      id: l.id,
      name: l.name,
      visible: l.visible,
      art: act?.art,
      anchors,
      dock: live.dock,
      cards: live.cards,
      part: live.part,
      stats,
      metrics: paintResults.get(l)?.metrics,
      cord: live.cord,
      wire: wire && {
        ...wire,
        points: req.full ? wire.points : wire.points.length,
        parts: req.full ? wire.parts : wire.parts?.map((v) => v.length),
      },
      program: prog && {
        enabled: prog.enabled,
        api: prog.api ?? 1,
        modules: prog.modules,
        seed: prog.seed,
        sequence: prog.sequence,
        static: prog.static,
        appearance: prog.appearance,
        override: prog.override,
        glyphs: prog.glyphs && (req.full ? prog.glyphs : { font: prog.glyphs.font, text: prog.glyphs.text }),
        images: prog.images,
        inputs: prog.inputs,
        cards: prog.cards,
        code: req.full ? prog.code : undefined,
        uses: prog.uses,
        parameters: Object.fromEntries(
          Object.entries(prog.parameters).map(([k, param]) => [
            k,
            { ...param, value: value(param.track, t, p) },
          ]),
        ),
      },
      paths: activeCell(l, at).paths.length,
      issue: act?.error ?? wire?.fault,
    }
  })
  if (topic === 'programs') return list.filter((v) => v.program)
  if (topic === 'cords') return list.filter((v) => v.cord)
  if (topic === 'anchors')
    return list
      .filter((v) => Object.keys(v.anchors).length)
      .map(({ id, name, art, anchors }) => ({ id, name, art, anchors }))
  return list
}
