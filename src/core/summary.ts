import { type Project, type Track, type Layer, activeCell, poseChannels, pinChannels } from './model'
import type { Target } from './plan'
import { current, describeActions, layerBy } from './clips'
import { value } from './motion'

type Filter = { full?: boolean; detail?: boolean; layers?: string[]; time?: number; from?: number; to?: number }
function reduced(tr: Track, t: number, p: Project, neutral = 0) {
  if (!tr.keys.length && tr.base === neutral) return
  if (tr.keys.length <= 6) return tr
  return { base: tr.base, value: value(tr, t, p), keyCount: tr.keys.length }
}
function summary(p: Project, l: Layer, t: number) {
  const live = l.live
  return {
    id: l.id,
    name: l.name,
    visible: l.visible ? undefined : false,
    locked: l.locked || undefined,
    parent: l.parent,
    image: l.image && { asset: l.image.asset, rows: l.image.rows, cols: l.image.cols },
    tile: l.image ? (activeCell(l, t).tile ?? 0) : undefined,
    cellCount: l.cells.length > 1 ? l.cells.length : undefined,
    pins: l.pins.length
      ? l.pins.map((a) => ({
          id: a.id,
          name: a.name,
          kind: a.kind,
          ...Object.fromEntries(pinChannels.map((k) => [k, reduced(a[k], t, p)])),
        }))
      : undefined,
    ...Object.fromEntries(
      poseChannels.map((k) => [k, reduced(l[k], t, p, ['scaleX', 'scaleY', 'opacity'].includes(k) ? 100 : 0)]),
    ),
    live: live
      ? {
          kind: live.media
            ? 'media'
            : live.panel
              ? 'panel'
              : live.program
                ? 'program'
                : live.text
                  ? 'text'
                  : live.cards
                    ? 'cards'
                    : live.cord
                      ? 'cord'
                      : live.part
                        ? 'part'
                        : 'anchor',
          art: live.cards?.findLast((a) => a.t <= t)?.art,
        }
      : undefined,
  }
}
export function brief(p: Project, focus: Target, opts: Filter = {}) {
  const detailed = !!opts.full
  const filter = opts.layers?.length ? new Set(opts.layers.map((k) => layerBy(p, k).id)) : null
  if (detailed && (!filter || (opts.time === undefined && (opts.from === undefined || opts.to === undefined))))
    throw Error(
      '读取完整路径需同时指定图层与帧范围，例如 state --full --layers hand --time 12，或 --from 0 --to 24',
    )
  const from = opts.from ?? opts.time ?? 0,
    to = opts.to ?? (opts.time !== undefined ? Math.min(p.frames, from + 1) : p.frames)
  if (from < 0 || from >= p.frames || to <= from || to > p.frames) throw Error('状态查询区间超出动作范围')
  const t = opts.time ?? focus.time
  const selected = opts.time === undefined ? focus : { ...focus, time: opts.time }
  const data = p.layers.filter((l) => !filter || filter.has(l.id))
  const action = current(p).action,
    b = p.production
  const header = {
    name: p.name,
    width: p.width,
    height: p.height,
    frames: p.frames,
    fps: p.fps,
    loop: p.loop,
    background: p.background ?? null,
    action,
    actions: describeActions(p),
    style: b?.flat?.style ? b.flat.style : undefined,
    colors: b?.flat?.colors?.length ? b.flat.colors : undefined,
    origin: p.origin,
    pixel: p.pixel && { locked: p.pixel.locked, colorCount: p.pixel.colors.length, active: p.pixel.active },
    expressions: p.expressions?.map((e) => e.name),
    range: p.range,
    markers: p.markers?.length && p.markers.length > 24 && !filter ? undefined : p.markers,
    markerCount: p.markers?.length,
    audio: p.audio,
    shotCount: b?.shots.length,
    notes: p.notes
      ?.filter((n) => !filter || (n.clip === action.id && filter.has(n.layer)))
      .map(({ id, clip, layer, time, from, to, text, status, rect }) => ({
        id,
        clip,
        layer,
        time,
        from,
        to,
        text,
        status,
        rect,
      })),
    ...selected,
  }
  if (!detailed && !filter && !opts.detail) return { ...header, layers: data.map((l) => summary(p, l, t)) }
  const range = opts.time !== undefined || opts.from !== undefined || opts.to !== undefined
  function crop(tr: Track) {
    return range ? { ...tr, keys: tr.keys.filter((k) => k.t >= from && k.t < to), at: value(tr, from, p) } : tr
  }
  return {
    ...header,
    pixel: p.pixel && {
      ...header.pixel,
      colors: p.pixel.active ? p.pixel.variants[p.pixel.active - 1].colors : p.pixel.colors,
    },
    layers: data.map((l) => {
      const first = activeCell(l, from)
      return {
        ...summary(p, l, t),
        image: l.image,
        pivotX: l.pivotX,
        pivotY: l.pivotY,
        blend: l.blend,
        visible: l.visible,
        locked: l.locked,
        tileNames: l.image ? p.tileNames?.[l.image.asset] : undefined,
        pixel: l.pixel,
        morph: l.morph,
        ...Object.fromEntries(poseChannels.map((k) => [k, crop(l[k])])),
        pins: l.pins.map(({ mask, retouch, ...pin }) => ({
          ...pin,
          ...Object.fromEntries(pinChannels.map((k) => [k, crop(pin[k])])),
          ...(detailed ? { mask, retouch } : {}),
        })),
        cells: l.cells
          .filter((c) => c === first || (c.t >= from && c.t < to))
          .map((c) => ({
            t: c.t,
            tile: c.tile,
            when: c.when,
            count: c.paths.length,
            paths: detailed ? c.paths : undefined,
          })),
      }
    }),
  }
}
