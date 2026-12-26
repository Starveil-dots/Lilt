import type { Project } from '../model'
import { clipID } from '../production/data'
import { readyFrame, shotFrame, viewOf, timeline } from '../production/cuts'
import type { SubTrack } from './schema'
import { srt } from './type-edit'
export const languages = ['zh', 'en', 'none'] as const
export const versionNames = { zh: '中文', en: '英文', none: '无字幕' }
type Cue = SubTrack['items'][number]
function slice(items: Cue[], from: number, to: number, start: number, speed = 1, reverse = false): Cue[] {
  const out: Cue[] = []
  for (const m of items) {
    if (m.hide) continue
    const a = Math.max(from, m.from),
      b = Math.min(to, m.to)
    if (a >= b) continue
    const begin = start + (reverse ? to - b : a - from) / speed
    const end = start + (reverse ? to - a : b - from) / speed
    out.push({ ...m, from: begin, to: end })
  }
  return out
}
export async function transcript(p: Project, lang: 'zh' | 'en', from = 0, to = p.frames, collect?: SubTrack[]) {
  const v = viewOf(p),
    root = v?.root ?? p
  const track = root.production?.flat?.subtitles.find(
    (s) => s.language === lang && s.clip === (v ? '@film' : clipID(p)),
  )
  const offset = v?.scope.shot
    ? timeline(root).find((q) => q.shot.id === v.segments[0].shot.id)!.start / p.fps
    : 0
  let lines: Cue[] = []
  if (track) lines = slice(track.items, offset, offset + p.frames / p.fps, 0)
  else if (v) {
    for (const row of v.segments) {
      if (row.end <= from || row.start >= to) continue
      await readyFrame(p, row.start)
      const { p: src } = shotFrame(p, row.start)
      const local = src.production?.flat?.subtitles.find((s) => s.clip === clipID(src) && s.language === lang)
      if (!local) continue
      const s = row.shot
      const items = slice(local.items, s.from / src.fps, s.to / src.fps, row.start / p.fps, s.speed, s.reverse)
      if (items.length && collect) {
        collect.push(local)
        for (const item of items) {
          item.size ??= local.size
          item.y ??= src.height - local.bottom
          item.outline ??= local.outline
        }
      }
      lines.push(...items)
    }
  }
  const cues = slice(lines, from / p.fps, to / p.fps, 0).sort((a, b) => a.from - b.from)
  return { language: lang, cues, srt: srt(cues) }
}
export async function inheritedTrack(view: Project, language: 'zh' | 'en') {
  const layers: SubTrack[] = []
  const { cues } = await transcript(view, language, 0, view.frames, layers)
  if (!cues.length || !layers.length) return
  const style = layers[0],
    same = layers.every((t) => t.font === style.font)
  const all = new Map(layers.flatMap((q) => q.glyphs.map((g) => [g.char, g] as const)))
  return {
    ...style,
    clip: '@film',
    items: cues,
    font: same ? style.font : 'msyhbd.ttc',
    glyphs: same ? [...all.values()] : [],
  }
}
export async function transcripts(p: Project, from?: number, to?: number) {
  const zh = await transcript(p, 'zh', from, to),
    en = await transcript(p, 'en', from, to)
  if (!zh.cues.length || !en.cues.length)
    throw Error('多版输出需要当前范围内同时有中文、英文字幕。请先在「演出 → 字幕」导入。')
  return { zh: zh.srt, en: en.srt }
}
