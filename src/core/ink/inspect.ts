import { type Project, activeCell } from '../model'
import { point, transform, value } from '../motion'
import { layerBy } from '../clips'
import { paintResults, partFrames } from './stage'
import { wires } from './cord'
import { evaluate } from '../production/evaluate'
import type { Query } from '../production/edit'
export const inkTopics = ['drawings', 'anchors', 'cords', 'programs', 'performance', 'modules']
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
      act = partFrames.get(l),
      m = transform(l, q, at)
    const anchors = Object.fromEntries(
      [...(act?.points ?? [])].map(([k, n]) => [
        k,
        {
          local: n.local,
          world: n.world,
          screen: point(m, n.local.x, n.local.y),
          basis: act?.axes?.get(k),
          curve: req.full ? act?.guides?.get(k) : act?.guides?.get(k)?.map((a) => a.length),
        },
      ]),
    )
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
