import { z } from 'zod'
import { idSpec, type Project } from '../model'
import { book, clipID, silentRanges, voiceSpec, type Voice, type SoundClip } from './data'
import { audioGroup, clipBuffer, dialogueSamples } from './audio'

export const voiceCommand = z.strictObject({
  op: z.literal('voice'),
  id: idSpec,
  speaker: voiceSpec.shape.speaker.optional(),
  source: idSpec.nullable().optional(),
  from: voiceSpec.shape.from.optional(),
  values: voiceSpec.shape.values.optional(),
  closed: silentRanges.optional(),
  analyze: z.boolean().optional(),
  remove: z.boolean().optional(),
})
export function stale(p: Project, row: Pick<Voice, 'source' | 'recording'> & { clip?: string }) {
  if (!row.source) return false
  const a = p.production?.audio?.find((q) => q.id === row.source)
  const r = row.recording
  return (
    !a ||
    !r ||
    a.clip !== (row.clip ?? clipID(p)) ||
    r.sound !== a.sound ||
    r.start !== a.start ||
    r.offset !== a.offset ||
    r.duration !== a.duration ||
    (r.fps !== undefined &&
      r.fps !==
        (row.clip && row.clip !== clipID(p) ? p.clips?.find((c) => c.action.id === row.clip)?.fps : p.fps))
  )
}
export function voiceRows(p: Project, full = false) {
  return (p.production?.voices ?? [])
    .filter((v) => v.clip === clipID(p))
    .map(({ values, recording, ...v }) => ({
      ...v,
      to: v.from + values.length,
      stale: stale(p, { ...v, recording }),
      ...(full && { values }),
    }))
}
export function voiceWarnings(p: Project) {
  const ranges = voiceRows(p)
    .filter((r) => r.stale)
    .map((r) => ({ speaker: r.speaker, id: r.id, source: r.source, from: r.from, to: r.to }))
  return ranges
}
export function editVoice(p: Project, c: z.infer<typeof voiceCommand>) {
  const b = book(p)
  const list = (b.voices ??= [])
  const prev = list.find((row) => row.id === c.id)
  if (prev && prev.clip !== clipID(p)) throw Error('口型曲线属于另一个动作')
  if (c.remove) {
    if (!prev) throw Error('找不到口型曲线')
    list.splice(list.indexOf(prev), 1)
    return { removed: c.id }
  }
  if (c.analyze) throw Error('请用异步制作指令从音频分析开度')
  const speaker = c.speaker ?? prev?.speaker,
    values = c.values ?? prev?.values
  if (!speaker || !values) throw Error('新口型需要 speaker 和逐帧 values，或指定对白 source 并开启 analyze')
  const source = c.source === null ? undefined : (c.source ?? prev?.source)
  const audio = audioGroup(p).find((q) => q.id === source)
  if (c.source && c.source !== prev?.source && !c.values)
    throw Error('换口型来源时请提交新开度或按对白重新分析')
  const refresh = c.values !== undefined || c.source === null
  if (source && refresh && (!audio || audio.lane !== 'dialogue'))
    throw Error('口型来源必须是当前动作的对白片段')
  const from = c.from ?? prev?.from ?? Math.round(audio?.start ?? 0)
  const closed = (c.closed ?? prev?.closed ?? []).map(({ from, to }) => ({ from, to }))
  if (from + values.length > p.frames || closed.some((r) => r.to > p.frames))
    throw Error('口型或闭口窗超出动作长度')
  const recording = refresh
    ? audio && {
        sound: audio.sound,
        start: audio.start,
        offset: audio.offset,
        duration: audio.duration,
        fps: p.fps,
      }
    : prev?.recording
  const row = { id: c.id, clip: clipID(p), speaker, from, values, closed, source, recording }
  if (prev) list[list.indexOf(prev)] = row
  else list.push(row)
  return { id: c.id, speaker, from, to: from + values.length, closed, stale: stale(p, row) }
}

// Sample each frame against the same offset, start time and clock as the
// production mixer. An artist can replace the resulting [0,1] values.
async function levels(p: Project, s: SoundClip) {
  const buf = await clipBuffer(p, s)
  const data = dialogueSamples(buf, s.offset, s.duration)
  const from = Math.floor(s.start)
  const to = Math.min(p.frames, Math.ceil(s.start + s.duration * p.fps - 1e-8))
  if (to <= from) throw Error('对白不在当前动作内')
  let peak = 0.008
  const values = []
  for (let i = from; i < to; i++) {
    const first = Math.max(0, Math.round((s.offset + Math.max(0, (i - s.start) / p.fps)) * buf.sampleRate))
    const last = Math.min(
      data.length,
      Math.round((s.offset + Math.min(s.duration, (i + 1 - s.start) / p.fps)) * buf.sampleRate),
    )
    let sum = 0
    for (let j = first; j < last; j++) sum += data[j] * data[j]
    const rms = Math.sqrt(sum / Math.max(1, last - first))
    peak = Math.max(peak, rms)
    values.push(rms)
  }
  return { from, values: values.map((v) => (v < 0.002 ? 0 : Number((v / peak).toFixed(5)))) }
}
export async function analyzeVoice(p: Project, cmd: unknown) {
  const c = voiceCommand.parse(cmd)
  if (!c.analyze || c.remove || c.values) throw Error('声音分析不能与手填开度或移除同时使用')
  const old = p.production?.voices?.find((r) => r.id === c.id)
  const a = audioGroup(p).find((q) => q.id === (c.source ?? old?.source))
  if (!a || a.lane !== 'dialogue') throw Error('请先指定当前动作的对白片段 ID')
  const { from, values } = await levels(p, a)
  return { ...c, analyze: false, source: a.id, from: c.from ?? from, values }
}
