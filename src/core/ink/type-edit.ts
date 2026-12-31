import { z } from 'zod'
import { type Project, type Moment, moment, pathData, colorSpec, easing, track } from '../model'
import { clipID, must } from '../production/data'
import { layerBy } from '../clips'
import { tag, glyphSpec, typeSpec, type Glyph, type Lettering, type SubTrack, subCueSpec } from './schema'
import { flat, saveKnot, stamp } from './score'
import { live, requireFree, targetLayer, dest } from './edit'
import { analyzeVoice } from '../production/voice'
import { duckKeys } from '../production/duck'
import { preparePanel } from '../production/panel-edit'
import { resolveMaterial } from '../production/media-edit'
import type { PanelSource } from './panel-data'
const look = {
  font: tag.optional(),
  size: z.number().positive().optional(),
  color: colorSpec.optional(),
  edge: colorSpec.optional(),
  glyphs: z.array(glyphSpec).optional(),
}
export const textCommand = z.strictObject({
  op: z.literal('text'),
  ...dest,
  ...look,
  span: typeSpec.shape.span.nullable(),
  weight: typeSpec.shape.weight.nullable(),
  fallback: tag.nullable().optional(),
  text: z.string().min(1).max(4096).optional(),
  frame: moment.optional(),
  step: z.number().nonnegative().optional(),
  onsets: z.array(moment).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  vertical: z.boolean().optional(),
  tracking: z.number().optional(),
  width: z.number().nonnegative().optional(),
  align: z.enum(['start', 'center', 'end']).optional(),
  pop: z.number().nonnegative().optional(),
  jitter: z.number().nonnegative().optional(),
  guide: pathData.nullable().optional(),
  cord: tag.nullable().optional(),
  tangent: z.boolean().optional(),
  end: z.number().positive().nullable().optional(),
  remove: z.boolean().optional(),
})
export const glyphCommand = z.strictObject({
  op: z.literal('glyph'),
  channel: z.enum(['dx', 'dy', 'angle', 'scale']).optional(),
  drop: z.boolean().optional(),
  layer: tag,
  index: z.int().nonnegative(),
  onset: moment.optional(),
  frame: moment.optional(),
  ease: easing.optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  size: z.number().positive().optional(),
  rotation: z.number().optional().describe('静态角度，单位 °'),
  color: colorSpec.optional(),
  dx: z.number().optional().describe('横移，单位 px，正值向右'),
  dy: z.number().optional().describe('纵移，单位 px，正值向下'),
  angle: z.number().optional().describe('附加旋转，单位 °，正值顺时针'),
  scale: z.number().positive().optional().describe('缩放百分比，100 为原大，200 为两倍'),
  remove: z.boolean().optional(),
})
export const subtitleCommand = z.strictObject({
  op: z.literal('subtitle'),
  weight: z.number().nonnegative().optional(),
  language: z.enum(['zh', 'en']),
  film: z.boolean().optional(),
  ...look,
  outline: z.number().nonnegative().optional(),
  bottom: z.number().optional(),
  items: z.array(subCueSpec).optional(),
  index: z.int().nonnegative().optional(),
  change: subCueSpec.partial().optional(),
  remove: z.boolean().optional(),
})
export const langCommand = z.strictObject({ op: z.literal('language'), language: z.enum(['zh', 'en', 'none']) })
export const typeCommands = [textCommand, glyphCommand, subtitleCommand, langCommand] as const
type TypeEdit = z.infer<(typeof typeCommands)[number]>
export function parseSRT(s: string) {
  const cues = s
    .replace(/^\uFEFF/, '')
    .trim()
    .replaceAll('\r', '')
    .split(/\n\s*\n/)
  const seconds = (value: string) => {
    const parts = value.replace(',', '.').split(':').map(Number)
    if (parts.length !== 3 || !parts.every(Number.isFinite)) throw Error('字幕时间应为 时:分:秒,毫秒')
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  return cues.map((block, i) => {
    const rows = block.split('\n')
    if (/^\d+$/.test(rows[0].trim())) rows.shift()
    const [a, b] = rows.shift()!.split(/\s*-->\s*/)
    if (!a || !b || !rows.length) throw Error('无法读取第 ' + (i + 1) + ' 句字幕')
    return { from: seconds(a.trim()), to: seconds(b.split(/\s/)[0]), text: rows.join('\n') }
  })
}
const getTime = (t: number) => {
  const ms = Math.round(t * 1000)
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return (
    pad(Math.floor(ms / 3600000)) +
    ':' +
    pad(Math.floor(ms / 60000) % 60) +
    ':' +
    pad(Math.floor(ms / 1000) % 60) +
    ',' +
    pad(ms % 1000, 3)
  )
}
export function srt(items: SubTrack['items']) {
  return items
    .filter((v) => !v.hide)
    .map((v, i) => [String(i + 1), getTime(v.from) + ' --> ' + getTime(v.to), v.text, ''].join('\r\n'))
    .join('\r\n')
}
const fontID = 'msyhbd.ttc'
type FontSpec = { font: string; weight?: number; fallback?: string }
// Reuse the contours saved with the artwork even when the local font has been
// updated. A fallback change affects substituted glyphs, not the main face.
export async function extendOutlines(
  spec: FontSpec,
  text: string,
  lettering: boolean,
  old?: FontSpec & { glyphs: Glyph[] },
) {
  const chars = [...new Set(text)].filter((c) => !/[\r\n]/.test(c))
  const same = old && old.font === spec.font && old.weight === spec.weight
  const table = new Map(
    (same ? old.glyphs : [])
      .filter((g) => !g.fallback || old?.fallback === spec.fallback)
      .map((g) => [g.char, g]),
  )
  const need = chars.filter((c) => !table.has(c))
  if (need.length) {
    if (!window.lilt) throw Error('请在桌面版生成缺少的字形轮廓')
    const result = await window.lilt.fonts(
      'outline',
      spec.font,
      need.join(''),
      lettering,
      spec.weight,
      spec.fallback,
    )
    for (const glyph of z.array(glyphSpec).parse(JSON.parse(result.text)))
      if (!table.has(glyph.char)) table.set(glyph.char, glyph)
  }
  return chars.map((c) => must(table.get(c), '缺字「' + c + '」，请选择补字字体'))
}
function words(s: string, bank: Glyph[]) {
  const map = new Map(bank.map((g) => [g.char, g]))
  return [...s].map((ch) => must(map.get(ch), '缺字「' + ch + '」，请重新选择字体'))
}
// Resolve outlines before the synchronous transaction. Only the contours
// used in this project travel with the file, never the source font.
export async function prepareText(p: Project, input: unknown, revision?: number, material?: string) {
  const batch = Array.isArray(input) ? input : [input]
  const out = []
  const banks = new Map<string, FontSpec & { text: string; outlines: Glyph[] }>()
  const shared = new Map<string, PanelSource>()
  for (const item of batch) {
    if (item?.op === 'media') {
      out.push(await resolveMaterial(p, item))
      continue
    }
    if (item?.op === 'duck') {
      if (batch.length !== 1) throw Error('请在音轨调整后单独提交 duck')
      out.push(await duckKeys(p, item))
      continue
    }
    if (item?.op === 'panel') {
      out.push(await preparePanel(p, item, revision, shared, material))
      continue
    }
    if (item?.op === 'voice' && item.analyze) {
      out.push(await analyzeVoice(p, item))
      continue
    }
    if (item?.op === 'program' && item.glyphs && !item.remove && !item.glyphs.outlines) {
      const prior =
        banks.get(item.layer) ??
        p.layers.find((l) => l.id === item.layer || l.name === item.layer)?.live?.program?.glyphs
      const spec =
        prior && item.appendGlyphs
          ? { font: prior.font, weight: prior.weight, fallback: prior.fallback, ...item.glyphs }
          : item.glyphs
      if (typeof spec.text !== 'string' || !spec.text || !spec.font) throw Error('字库需要字体和补充文字')
      const text =
        item.appendGlyphs && prior ? [...new Set(prior.text + item.glyphs.text)].join('') : item.glyphs.text
      const outlines = await extendOutlines(spec, text, false, prior && { ...prior, glyphs: prior.outlines })
      const glyphs = { ...spec, text, outlines }
      banks.set(item.layer, glyphs)
      out.push({ ...item, glyphs })
      continue
    }
    if (!item || !['text', 'subtitle'].includes(item.op) || item.remove || item.glyphs) {
      out.push(item)
      continue
    }
    const subs = item.op === 'subtitle'
    const key = item.film ? '@film' : clipID(p)
    const old = p.production?.flat?.subtitles.find((v) => v.clip === key && v.language === item.language)
    const prior = p.layers.find((l) => l.id === item.layer || l.name === item.layer)?.live?.text
    const prev = subs ? old : prior
    const text = subs
      ? (item.items ?? old?.items ?? [])
          .map((q: SubTrack['items'][number], i: number) =>
            i === item.index ? (item.change?.text ?? q.text) : q.text,
          )
          .join('')
      : (item.text ?? prior?.text)
    const font = item.font ?? prev?.font ?? fontID
    const weight = subs || item.weight === null ? undefined : (item.weight ?? prior?.weight)
    const fallback = subs || item.fallback === null ? undefined : (item.fallback ?? prior?.fallback)
    if (!text) {
      out.push(item)
      continue
    }
    const glyphs = await extendOutlines(
      { font, weight, fallback },
      String(text),
      !subs,
      subs && old ? { font: old.font, glyphs: old.glyphs } : prior,
    )
    out.push({ ...item, font, glyphs })
  }
  return out
}
export function typeEdit(p: Project, c: TypeEdit) {
  const b = flat(p)
  if (c.op === 'language') {
    b.language = c.language
    return b.language
  }
  if (c.op === 'subtitle') {
    const clip = c.film ? '@film' : clipID(p)
    const index = b.subtitles.findIndex((v) => v.clip === clip && v.language === c.language)
    const old = b.subtitles[index]
    if (c.remove && c.index === undefined) {
      if (index >= 0) b.subtitles.splice(index, 1)
      return
    }
    const items = [...(c.items ?? old?.items ?? [])]
    if (c.index !== undefined) {
      if (!items[c.index]) throw Error('没有这句字幕')
      if (c.remove) items.splice(c.index, 1)
      else items[c.index] = { ...items[c.index], ...c.change }
    }
    if (!items.length && !old) throw Error('请先导入字幕')
    const glyphs = c.glyphs ?? old?.glyphs ?? []
    for (const cue of items) {
      if (cue.to <= cue.from) throw Error('字幕结束时间应晚于开始时间')
      words(cue.text.replace(/[\r\n]/g, ''), glyphs)
    }
    const track: SubTrack = {
      clip,
      weight: c.weight ?? old?.weight,
      language: c.language,
      items,
      glyphs,
      font: c.font ?? old?.font ?? fontID,
      size: c.size ?? old?.size ?? Math.round(p.height / 21),
      color: c.color ?? old?.color ?? b.colors[1] ?? '#ffffff',
      edge: c.edge ?? old?.edge ?? b.colors[0] ?? '#181625',
      outline: c.outline ?? old?.outline ?? p.height / 250,
      bottom: c.bottom ?? old?.bottom ?? Math.round(p.height * 0.067),
    }
    if (index >= 0) b.subtitles[index] = track
    else b.subtitles.push(track)
    if (!old) b.language = c.language
    return { clip, language: c.language, lines: items.length }
  }
  // A glyph's index addresses a character, never a layer slot.
  const l = targetLayer(p, c.op === 'glyph' || c.remove ? { layer: c.layer } : c),
    info = live(l)
  const old = info.text
  if (c.op === 'glyph') {
    if (!old || !old.glyphs[c.index]) throw Error('请按从零开始的编号选择文字')
    if (c.remove) {
      delete old.chars[c.index]
      return
    }
    const g = (old.chars[c.index] ??= { dx: track(), dy: track(), angle: track(), scale: track(100) })
    if (c.drop) {
      const tr = g[must(c.channel, '请指定单字动作通道')]
      const at = stamp(p, must(c.frame, '请指定单字动作的帧号'))
      tr.keys = tr.keys.filter((k) => Math.abs(at.t - k.t) > 1e-8)
      return c.index
    }
    if (c.onset !== undefined) old.onsets[c.index] = stamp(p, c.onset)
    if (c.x !== undefined) g.x = c.x
    if (c.y !== undefined) g.y = c.y
    if (c.size !== undefined) g.size = c.size
    if (c.rotation !== undefined) g.rotation = c.rotation
    if (c.color !== undefined) g.color = c.color
    for (const k of ['dx', 'dy', 'angle', 'scale'] as const) {
      if (c[k] === undefined) continue
      if (c.frame === undefined) {
        g[k].base = c[k]
        continue
      }
      const at = stamp(p, c.frame)
      if (!g[k].keys.length && at.t > 0) saveKnot(g[k], { t: 0 }, g[k].base, 'hold')
      saveKnot(g[k], at, c[k], c.ease ?? 'hold')
    }
    const char = old.glyphs[c.index].char
    if (c.scale !== undefined && c.scale < 10) {
      return {
        index: c.index,
        char,
        warning:
          '第 ' + (c.index + 1) + ' 字的缩放值为 ' + c.scale + '%。scale 以 100 为原大，放大两倍请填 200。',
      }
    }
    return { index: c.index, char }
  }
  if (c.remove) {
    delete info.text
    return
  }
  requireFree(l, 'text')
  const text = must(c.text ?? old?.text, '请输入文字')
  if (/[\r\n]/.test(text)) throw Error('歌词大字一层一行，多行请分层')
  const glyphs = words(text, c.glyphs ?? old?.glyphs ?? [])
  if (c.onsets && c.onsets.length !== glyphs.length) throw Error('逐字落点数量应为 ' + glyphs.length)
  const seed: Moment = c.frame ?? 0
  const onsets = glyphs.map((_, i) => {
    if (c.onsets) return stamp(p, c.onsets[i])
    if (c.frame === undefined && c.step === undefined && old?.onsets[i]) return old.onsets[i]
    const off = (c.step ?? 0) * i
    return stamp(p, typeof seed === 'number' ? seed + off : { ...seed, offset: (seed.offset ?? 0) + off })
  })
  const label: Lettering = {
    text,
    font: c.font ?? old?.font ?? fontID,
    weight: c.weight === null ? undefined : (c.weight ?? old?.weight),
    fallback: c.fallback === null ? undefined : (c.fallback ?? old?.fallback),
    // Absence on a saved layer is the old equal-spacing contract.
    span: c.span === null ? undefined : (c.span ?? (old ? old.span : [0, 1])),
    glyphs,
    onsets,
    x: c.x ?? old?.x ?? p.width / 2,
    y: c.y ?? old?.y ?? p.height / 2,
    size: c.size ?? old?.size ?? Math.round(p.height * 0.13),
    tracking: c.tracking ?? old?.tracking ?? 2,
    width: c.width ?? old?.width ?? 0,
    edge: c.edge ?? old?.edge ?? b.colors[1] ?? '#ffffff',
    color: c.color ?? old?.color ?? b.colors[0] ?? '#191726',
    align: c.align ?? old?.align ?? 'center',
    pop: c.pop ?? old?.pop ?? Math.max(1, Math.round(p.fps * 0.15)),
    jitter: c.jitter ?? old?.jitter ?? 0,
    guide: c.guide === null ? undefined : (c.guide ?? old?.guide),
    cord: c.cord === null ? undefined : c.cord ? layerBy(p, c.cord).id : old?.cord,
    tangent: c.tangent ?? old?.tangent ?? true,
    vertical: c.vertical ?? old?.vertical ?? false,
    chars: old?.chars ?? {},
    end: c.end === null ? undefined : (c.end ?? old?.end),
  }
  info.text = label
  const fallbacks = glyphs.flatMap((g, index) =>
    g.fallback ? [{ index, char: g.char, font: g.fallback }] : [],
  )
  const weight = glyphs.find((g) => !g.fallback && g.varWeight !== undefined)?.varWeight
  const notes: string[] = []
  if (label.weight !== undefined && weight !== label.weight)
    notes.push(weight === undefined ? '主字体没有 wght 字重轴，保留原字重' : '已按字体范围使用字重 ' + weight)
  if (fallbacks.length)
    notes.push(
      '补字 ' +
        fallbacks.length +
        ' 处：' +
        fallbacks
          .slice(0, 10)
          .map((v) => (v.char === ' ' ? '空格' : v.char))
          .join('、'),
    )
  return {
    layer: l.id,
    count: glyphs.length,
    frames: onsets.map((v) => v.t),
    weight,
    fallbacks,
    warning: notes.join('；') || undefined,
  }
}
