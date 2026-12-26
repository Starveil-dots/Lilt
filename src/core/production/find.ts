import { z } from 'zod'
import { type Project, type Layer } from '../model'
import { actions, layerBy } from '../clips'
import { book, name } from './data'
import type { CatalogItem } from './references'

export const tagsCommand = z.strictObject({
  op: z.literal('tags'),
  layers: z.array(name).min(1),
  values: z.array(name),
  append: z.boolean().optional(),
})
export function tagParts(p: Project, c: z.infer<typeof tagsCommand>) {
  const tags = (book(p).tags ??= {})
  for (const ref of c.layers) {
    const l = layerBy(p, ref)
    const list = [...new Set([...(c.append ? (tags[l.id] ?? []) : []), ...c.values])]
    if (!list.length) delete tags[l.id]
    else tags[l.id] = list
  }
}

export const kinds = {
  layer: '部件',
  tile: '图块',
  expression: '表情',
  action: '动作',
  bone: '骨骼',
  pin: '控制点',
  drawing: '矢量画稿',
  anchor: '接点',
  program: '程序层',
  module: '公用代码',
  text: '大字',
  subtitle: '字幕',
  pose: '姿势',
  strip: '动作片段',
  angle: '角度',
  asset: '资产库',
  instance: '引用',
  shot: '镜头',
  audio: '声音',
  note: '批注',
}
export type Hit = {
  kind: keyof typeof kinds
  id: string
  name: string
  action?: string
  layer?: string
  tile?: number
  version?: number
  tags?: string[]
  context?: string
  time?: number
  from?: number
  to?: number
}
export type SearchResult = Hit & { matches?: string[] }
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
const aliases = [
  '微笑 轻笑 笑脸 笑意 开怀 开心 笑 smile happy grin',
  '生气 恼火 愤怒 怒 angry rage',
  '哭 泪 悲伤 难过 伤心 sad cry tear',
  '瞪眼 惊讶 吃惊 惊愕 surprise shocked',
  '闭眼 眯眼 闭目 眼闭 眼睛闭 眼关 合眼 闭合 眨眼 blink closedeye eyesclosed',
  '眼 眼珠 瞳 目光 eye pupil',
  '睁眼 眼开 开眼 睁开 openeye',
  '眉 brow',
  '嘴 口型 嘴巴 唇 mouth lip',
  '对白 语音 人声 台词 对话 dialogue voice speech',
  '圆口 嘟嘴 round',
  '头部 面部 脸 头像 头 head face',
  '头发 头毛 发丝 发梢 刘海 辫 马尾 长发 hair bang braid ponytail',
  '衣服 服装 上衣 装扮 outfit costume dress',
  '披风 斗篷 cape cloak',
  '衣摆 裙摆 裙 skirt hem',
  '围巾 scarf',
  '躯干 身子 身体 身躯 body torso',
  '胳膊 手臂 臂 肘 arm elbow',
  '手 腕 掌 拳 hand wrist fist',
  '握拳 握紧 拳头 攥拳 拳 clench fist',
  '手指 指尖 finger',
  '腿 膝 leg knee',
  '脚 足 靴 鞋 foot feet shoe',
  '左 left',
  '右 right',
  '近 前景 foreground near',
  '远 后景 背景 background far bg',
  '影 阴影 暗部 shadow shade',
  '高光 亮部 highlight shine',
  '辉光 光晕 glow',
  '逆光 轮廓光 rimlight',
  '正面 正脸 正视 front',
  '四分之三 四三侧 三分之四 斜侧 斜面 34 threequarter',
  '侧面 侧身 正侧 侧脸 profile side',
  '背面 背影 背身 back rear',
  '走路 步行 行走 迈步 走 walk step',
  '奔跑 冲刺 跑步 跑 run sprint dash',
  '站立 待机 静止 呼吸 idle breath',
  '跳跃 起跳 跳 jump',
  '转身 转头 turn',
  '挥手 招手 摆手 wave',
  '鞠躬 行礼 bow curtsy',
  '攻击 出招 attack',
  '特效 光效 fx vfx',
  '镜头 摄影机 分镜 shot camera',
  '音乐 配乐 music bgm',
  '音效 效果音 sfx',
  '角色 人物 character actor',
  '部件 零件 part layer',
  '骨骼 骨架 关节 rig bone joint',
  '姿势 姿态 pose',
].map((g) => g.split(' ').map(norm))
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
function probes(query: string) {
  const text = norm(query).replace(/帮我找一下|帮我找|找一下|查找|搜索|那张|这个|那个|的|一下/g, '')
  const groups = aliases.filter((s) => s.some((w) => text.includes(w)))
  const partial = new Set(words(query).map(norm))
  if (/[\u3400-\u9fff]/.test(text)) for (let i = 0; i < text.length - 1; i++) partial.add(text.slice(i, i + 2))
  return { text, groups, partial: [...partial].filter((k) => k.length >= 2) }
}
export function searchIndex(items: Hit[], query: string, limit = 32): SearchResult[] {
  const { text, groups, partial } = probes(query.trim())
  if (!text) return items.slice(0, limit)
  const out: { entry: SearchResult; score: number }[] = []
  for (const item of items) {
    const display = norm(item.name)
    const direct = [display, ...(item.tags ?? []).map(norm)],
      context = norm(item.context ?? '')
    if (item.kind === 'asset' && context) direct.push(context)
    const type = norm(kinds[item.kind]),
      found = new Set<string>()
    const has = (s: string) => direct.some((d) => d.includes(s))
    let score =
      display === text || norm(item.id) === text ? 180 : display.includes(text) ? 120 : has(text) ? 90 : 0
    let own = score > 0
    if (own) found.add(text)
    if (display.length >= 2 && text.includes(display)) {
      score += 60
      own = true
      found.add(display)
    }
    for (const list of groups) {
      const a = list.find(has),
        b = list.find((w) => context.includes(w) || type.includes(w))
      if (a) {
        score += 26
        found.add(a)
        own = true
      } else if (b) {
        score += 13
        found.add(b)
      } else score -= 6
    }
    if (text.includes(type)) {
      score += 24
      own = true
    }
    if (context.includes(text)) score += 25
    for (const k of partial) {
      if (has(k)) {
        score += 7
        own = true
        found.add(k)
      } else if (context.includes(k)) score += 3
    }
    if ((own || context.includes(text)) && score > 0)
      out.push({
        entry: {
          ...item,
          context: item.kind === 'asset' ? undefined : item.context,
          matches: [...found].slice(0, 5),
        },
        score,
      })
  }
  return out
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.entry)
}
export function assetsIndex(rows: CatalogItem[]): Hit[] {
  const latest = new Map(rows.map((row) => [row.id, row]))
  return [...latest.values()].map((row) => ({
    kind: 'asset',
    id: row.id,
    name: row.name,
    version: row.version,
    context: [row.kind, ...row.layerNames, ...row.actions, ...row.expressions, ...(row.keywords ?? [])].join(
      ' · ',
    ),
    tags: row.tags,
  }))
}
export function partTags(p: Project, l: Layer) {
  return p.production?.tags?.[l.id] ?? []
}
export function projectIndex(p: Project, scope?: string) {
  const items: Hit[] = [],
    b = p.production
  const type = (kind: Hit['kind'], id: string, name: string, extra: Partial<Hit> = {}) =>
    items.push({ kind, id, name, ...extra })
  for (const a of actions(p)) {
    const action = a.action.id
    if (scope && action !== scope) continue
    const owner = (id: string) => b?.links?.find((link) => Object.values(link.layers).includes(id))?.name ?? ''
    const group = [p.name, a.action.name].join(' · ')
    type('action', action, a.action.name, { action, context: p.name })
    for (const l of a.layers) {
      const layer = l.id,
        tag = partTags(p, l)
      const parent = a.layers.find((m) => m.id === l.parent)
      const context = [...new Set([owner(layer), parent?.name, p.name, a.action.name].filter(Boolean))].join(
        ' · ',
      )
      const extra = { action, layer, context, tags: tag }
      type('layer', layer, l.name, extra)
      const live = l.live
      if (live?.program)
        type('program', layer, l.name, { ...extra, tags: tag.concat(Object.keys(live.program.parameters)) })
      if (live?.text) type('text', layer, live.text.text, { ...extra, time: live.text.onsets[0]?.t })
      for (const key of Object.keys(live?.points ?? {}))
        type('anchor', layer + '.' + key, key, { ...extra, context: l.name + ' · ' + group })
      for (const id of new Set(live?.cards?.map((k) => k.art))) {
        const art = b?.flat?.drawings.find((a) => a.id === id)
        if (!art) continue
        const time = live?.cards?.find((k) => k.art === id)?.t
        type('drawing', id, art.name, { ...extra, time, tags: tag.concat(Object.keys(art.parts ?? {})) })
        for (const name of Object.keys(art.points))
          type('anchor', id + '.' + name, name, { ...extra, time, context: art.name + ' · ' + group })
      }
      for (const pin of l.pins) type('pin', pin.id, pin.name, { ...extra, context: l.name + ' · ' + context })
      if (l.image) {
        const names = p.tileNames?.[l.image.asset] ?? []
        names.forEach((name, tile) => {
          if (name)
            type('tile', l.image!.asset + ':' + tile, name, {
              ...extra,
              tile,
              time: l.cells.find((c) => (c.tile ?? 0) === tile)?.t,
              context: l.name + ' · ' + context,
            })
        })
      }
    }
    for (const track of b?.flat?.subtitles.filter((s) => s.clip === action) ?? [])
      for (const [i, cue] of track.items.entries())
        type('subtitle', track.language + '-' + i, cue.text, { action, context: group, time: cue.from * a.fps })
    const rig = b?.rigs?.[action]
    for (const n of rig?.bones ?? [])
      type('bone', n.id, n.name, {
        action,
        context: group,
        layer: rig?.bindings.find((v) => v.bone === n.id)?.layer,
      })
    for (const x of p.expressions ?? []) {
      const affected = x.head ?? Object.keys(x.tiles)[0]
      if (!a.layers.some((l) => l.id === affected)) continue
      type('expression', x.name, x.name, { action, layer: affected, context: owner(affected) + ' · ' + group })
    }
  }
  for (const k of b?.flat?.modules ?? []) type('module', k.id, k.name)
  for (const a of b?.flat?.drawings ?? [])
    if (!items.some((v) => v.kind === 'drawing' && v.id === a.id))
      type('drawing', a.id, a.name, { tags: [...Object.keys(a.points), ...Object.keys(a.parts ?? {})] })
  for (const s of b?.shots ?? [])
    if (!scope || scope === s.clip)
      type('shot', s.id, s.name, { action: s.external ? undefined : s.clip, context: p.name })
  for (const s of b?.links ?? [])
    if (!scope || scope === s.target)
      type('instance', s.id, s.name, { action: s.target, layer: s.id, context: p.name, version: s.version })
  for (const a of b?.poses ?? [])
    if (!scope || a.clip === scope)
      type('pose', a.id, a.name, { action: a.clip, time: a.frame, context: p.name })
  for (const a of b?.angles ?? [])
    if (!scope || a.clip === scope) type('angle', a.id, a.name, { action: a.clip, context: a.group })
  for (const a of b?.strips ?? [])
    if (!scope || a.clip === scope) type('strip', a.id, a.name, { action: a.clip, time: a.at, context: a.lane })
  for (const a of b?.audio ?? [])
    if (!scope || a.clip === scope)
      type('audio', a.id, a.name, {
        action: a.clip === '@film' ? undefined : a.clip,
        time: a.start,
        context: a.lane,
      })
  for (const n of p.notes ?? [])
    if (!scope || n.clip === scope)
      type('note', n.id, n.text, {
        action: n.clip,
        layer: n.layer,
        time: n.time,
        from: n.from,
        to: n.to,
        context: n.layerName,
      })
  return items
}
