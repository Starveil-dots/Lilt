import type { Layer, Project } from '../model'
import type { Contact } from './schema'
import { verifyPanel } from './panel-data'
import { checkSprites } from './sprite'
import { checkMaterial } from './media-data'
export function verifyInk(p: Project) {
  const b = p.production?.flat
  if (!b) {
    if ([p, ...(p.clips ?? [])].some((c) => c.layers.some((l) => l.live))) throw Error('动态图层缺少画稿库')
    return
  }
  const assets = new Map(b.drawings.map((v) => [v.id, v]))
  if (assets.size !== b.drawings.length || new Set(b.drawings.map((v) => v.name)).size !== b.drawings.length)
    throw Error('画稿 ID 和名称不能重复')
  for (const c of [p, ...(p.clips ?? [])]) {
    const clip = c.action?.id ?? 'main'
    const layers = new Map(c.layers.map((l) => [l.id, l]))
    const done = new Set<string>(),
      current = new Set<string>()
    const point = (l: Layer, key: string) => {
      const cord = l.live?.cord
      if (
        cord &&
        (['起点', '尾端', '终点', '中点'].includes(key) ||
          (cord.break && ['断口A', '断口B'].includes(key)) ||
          (cord.wrap && ['入线', '出线', '出线点'].includes(key)))
      )
        return
      if (
        l.live?.program?.enabled ||
        l.cells.some((c) => Object.hasOwn(c.points ?? {}, key)) ||
        Object.hasOwn(l.live?.points ?? {}, key)
      )
        return
      if (!l.live?.cards?.length) throw Error('找不到接点：' + l.name + ' · ' + key)
      for (const card of l.live.cards) {
        const item = assets.get(card.art)
        if (!Object.hasOwn(item?.points ?? {}, key))
          throw Error('画稿「' + (item?.name ?? card.art) + '」缺少接点：' + key)
      }
    }
    function walk(l: Layer) {
      if (done.has(l.id)) return
      if (current.has(l.id)) throw Error('接点或父层成环：' + l.name)
      current.add(l.id)
      const info = l.live
      if (l.parent && layers.has(l.parent)) walk(layers.get(l.parent)!)
      const ref = (link: Contact) => {
        const owner = layers.get(link.layer)
        if (!owner) throw Error('接点引用的图层已移除：' + link.layer)
        walk(owner)
        point(owner, link.point)
      }
      for (const pin of l.pins)
        for (const a of [pin.half, pin.closed])
          if (a && !assets.has(a)) throw Error('眨眼控制点仍引用画稿：' + a)
      if (info) {
        if (info.panel) verifyPanel(info.panel)
        if (info.media) checkMaterial(info.media)
        if (info.program?.images) checkSprites(p, l)
        if (
          [info.cards?.length, info.cord, info.text, info.program, info.part, info.panel, info.media].filter(
            Boolean,
          ).length > 1
        )
          throw Error('同一图层只能有一种动态内容：' + l.name)
        if (info.part) {
          const a = layers.get(info.part.owner)
          if (!a) throw Error('找不到分件主图层：' + info.part.owner)
          walk(a)
          if (!a.live?.program && !a.live?.cards?.some((k) => assets.get(k.art)?.parts?.[info.part!.name]))
            throw Error('主图层没有分件：' + info.part.name)
        }
        for (const input of Object.values(info.program?.inputs ?? {})) ref(input)
        for (const key of info.program?.modules ?? [])
          if (!b!.modules?.some((v) => v.id === key)) throw Error('公用代码仍被引用：' + key)
        for (const key of Object.values(info.program?.cards ?? {}))
          if (!layers.has(key)) throw Error('程序引用的表演层已移除：' + key)
        if (info.dock) {
          ref(info.dock.source)
          if (info.dock.own) point(l, info.dock.own)
        }
        if (info.cord) {
          ref(info.cord.start)
          if (info.cord.end) ref(info.cord.end)
          const wire = info.cord
          if (wire.break && (!wire.end || wire.break.t <= wire.from || wire.break.t >= (wire.to ?? c.frames)))
            throw Error('断弦需要两个端点，断开帧应在起止帧之间：' + l.name)
          if (wire.wrap) {
            const { layer, from, to } = wire.wrap
            ref({ layer, point: from })
            ref({ layer, point: to })
            if (from === to) throw Error('绕线需要两个不同的接点')
          }
          if (wire.groundLayer) {
            const owner = layers.get(wire.groundLayer)
            if (!owner || !wire.ground) throw Error('跟随台阶需要地面折线和有效的地面图层')
            walk(owner)
          }
          if (info.cord.ground?.some(([x], i, list) => i && x < list[i - 1][0]))
            throw Error('台阶折线的 X 坐标请从左向右排列')
          if (info.cord.tracks?.length?.keys.some((k) => k.v <= 0)) throw Error('线长需要大于零')
          if (info.cord.preRoll > c.fps * 60) throw Error('预跑超过一分钟：' + l.name)
        }
        for (const [i, card] of (info.cards ?? []).entries()) {
          if (i && card.t <= info.cards![i - 1].t + 1e-8) throw Error('画稿换件键重复或未排序')
          const art = assets.get(card.art)
          if (!art) throw Error('「' + l.name + '」仍在引用画稿：' + card.art)
          if (
            card.align &&
            !Object.hasOwn(art.points, card.align) &&
            !Object.hasOwn(info.points ?? {}, card.align)
          )
            throw Error('画稿「' + art.name + '」缺少对齐接点：' + card.align)
        }
        if (info.text?.cord && !layers.get(info.text.cord)?.live?.cord) throw Error('文字所沿的连线不存在')
        if (info.text && info.text.glyphs.length !== info.text.onsets.length)
          throw Error('每个文字都需要一个落点：' + l.name)
        for (const id of Object.values(info.program?.uses ?? {}))
          if (!assets.has(id)) throw Error('程序层需要的画稿不存在：' + id)
      }
      current.delete(l.id)
      done.add(l.id)
    }
    for (const l of c.layers) walk(l)
    for (const g of b.grades.filter((a) => a.clip === clip && !a.shot))
      for (const id of g.layers) if (!layers.has(id)) throw Error('外观效果仍引用图层：' + id)
  }
}
