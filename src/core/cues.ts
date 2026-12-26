import { type Project, type Marker, uid, near } from './model'
export type Language = 'ja' | 'zh' | 'both'
export function parseCues(p: Project, text: string, lang: Language = 'both') {
  const items: Marker[] = []
  let skipped = 0,
    total = 0
  const extend = (time: number, s: string, kind: Marker['kind'] = 'lyric') => {
    if (!Number.isFinite(time) || !s.trim()) return
    total++
    const frame = Math.round((time - (p.audio?.offset ?? 0)) * p.fps * 1e6) / 1e6
    if (frame < 0 || frame >= p.frames) {
      skipped++
      return
    }
    if ([...(p.markers ?? []), ...items].some((m) => m.kind === kind && m.text === s && near(m.time, frame)))
      return
    items.push({ id: uid(), time: frame, kind, text: s.trim() })
  }
  const body = text.replace(/^\uFEFF/, '').trim()
  if (body.startsWith('{') || /^\[\s*\{/.test(body)) {
    const json = JSON.parse(body)
    const lines = Array.isArray(json) ? json : (json.lines ?? json.markers ?? [])
    for (const line of lines) {
      const label = lang === 'both' ? [line.ja, line.zh].filter(Boolean).join(' · ') : line[lang]
      extend(
        Number(line.s ?? line.start ?? line.time),
        String(label || line.text || line.ja || line.zh || ''),
        line.kind === 'beat' ? 'beat' : 'lyric',
      )
    }
    for (const beat of json.beats ?? []) extend(Number(beat.time ?? beat), beat.text ?? '落点', 'beat')
    if (json.edit) {
      extend(json.edit.kon, '敲门', 'beat')
      extend(json.edit.hit, '齐击', 'beat')
    }
  } else if (body.includes('-->')) {
    for (const block of body.split(/\r?\n\s*\r?\n/)) {
      const match = block.match(/(\d+):([0-5]\d):([0-5]\d)[,.](\d+)\s*-->[^\n]*\n([\s\S]+)/)
      if (match)
        extend(+match[1] * 3600 + +match[2] * 60 + +match[3] + Number('0.' + match[4]), match[5].trim())
    }
  } else {
    for (const row of body.split(/\r?\n/)) {
      const str = row.replace(/\[[^\]]*\]/g, '').trim()
      for (const match of row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)) extend(+match[1] * 60 + +match[2], str)
    }
  }
  if (!total) throw Error('未找到可读时间标记。支持 LRC、SRT 和含 lines 的时间表 JSON。')
  return { items, skipped, total }
}
export function mergeCues(p: Project, items: Marker[]) {
  if (p.version === 1) p.version = 2
  p.markers = [...(p.markers ?? []), ...items].sort((a, b) => a.time - b.time)
}
