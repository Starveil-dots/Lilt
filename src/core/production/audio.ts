import { z } from 'zod'
import { type Project, type Sound, uid, clamp, idSpec, at, pruneAssets, type Layer, activeCell } from '../model'
import { resolveSound, prepareSound } from '../audio'
import { dataURL } from '../images'
import { clipProject, layerBy, setTile } from '../clips'
import { viewOf, timeline } from './cuts'
import { namespace, readScene } from './external'
import { dropSounds } from '../audio'
import {
  book,
  clipID,
  laneSpec,
  name,
  pos,
  type SoundClip,
  formsSpec,
  type MouthSet,
  silentRanges,
} from './data'
import { produce } from 'immer'
import { gainInput, changeGain, volumeSampler } from './gain'
import { soundClipSpec } from './data'
import { filmScored } from '../ink/score'

export const lanes = { dialogue: '对白', sfx: '音效', music: '音乐' }
const spec = {
  id: idSpec.optional(),
  name: name.optional(),
  lane: laneSpec.optional(),
  start: at.optional(),
  offset: at.optional(),
  duration: pos.optional(),
  gain: at.max(16).optional(),
  fadeIn: at.optional(),
  fadeOut: at.optional(),
  muted: z.boolean().optional(),
  film: z.boolean().optional(),
  extend: z.boolean().optional(),
}
export const soundCommand = z.strictObject({
  op: z.literal('sound'),
  ...spec,
  ...gainInput,
  gainKeys: soundClipSpec.shape.gainKeys,
  duplicate: z.boolean().optional(),
  replace: z.boolean().optional(),
  remove: z.boolean().optional(),
})
export const lipCommand = z.strictObject({
  op: z.literal('lip'),
  layer: z.string().min(1),
  source: idSpec.optional(),
  forms: formsSpec.optional(),
  refresh: z.boolean().optional(),
  step: z.int().positive().optional(),
  sensitivity: pos.optional(),
  at: at.optional(),
  shape: z.int().min(0).max(3).optional(),
  closed: silentRanges.optional(),
})
export type SoundEdit = z.infer<typeof soundCommand>
export function audioGroup(p: Project, film = false) {
  return p.production?.audio?.filter((s) => s.clip === (film ? '@film' : clipID(p))) ?? []
}
export function editSound(p: Project, c: SoundEdit, src?: Sound) {
  const b = book(p)
  const list = (b.audio ??= [])
  const prev = list.find((s) => s.id === c.id)
  if (src && prev && !c.replace) throw Error('声音片段 ID 已存在')
  if (c.replace && (!src || !prev || c.duplicate || c.remove || prev.clip !== (c.film ? '@film' : clipID(p))))
    throw Error('换录请用当前音轨的已有 ID')
  if (!src && !prev) throw Error('声音片段不存在')
  if (c.remove && prev) {
    if (c.frame !== undefined || c.removeKey || c.clearKeys || c.gainKeys)
      throw Error('移除声音片段不同时调整音量键')
    list.splice(list.indexOf(prev), 1)
    pruneAssets(p)
    return
  }
  const total = (src?.duration ?? prev?.total)!
  const offset = c.offset ?? prev?.offset ?? src?.offset ?? 0
  const untrimmed = c.replace && prev && prev.offset + prev.duration >= prev.total - 1e-6
  const duration = c.duration ?? Math.min(untrimmed ? total : (prev?.duration ?? total), total - offset)
  if (offset + duration > total + 0.0001 || duration <= 0) throw Error('音频范围超出源文件')
  const item: SoundClip = {
    id: c.duplicate ? uid() : (c.id ?? uid()),
    clip: c.film ? '@film' : c.film === false ? clipID(p) : (prev?.clip ?? clipID(p)),
    lane: c.lane ?? prev?.lane ?? 'dialogue',
    name: c.name ?? src?.name ?? prev!.name,
    sound: src?.id ?? prev!.sound,
    start: c.start ?? prev?.start ?? 0,
    offset,
    duration,
    total,
    gain: c.gain ?? prev?.gain ?? 1,
    fadeIn: c.fadeIn ?? prev?.fadeIn ?? 0,
    fadeOut: c.fadeOut ?? prev?.fadeOut ?? 0,
    muted: c.muted ?? prev?.muted ?? false,
  }
  changeGain(p, item, c, prev)
  if (prev && !c.duplicate) list[list.indexOf(prev)] = item
  else list.push(item)
  if (c.extend && item.clip === clipID(p))
    p.frames = Math.max(p.frames, Math.ceil(item.start + duration * p.fps))
  return item.id
}
export async function addSound(p: Project, src: string, label: string, options: unknown) {
  const c = soundCommand.parse({ ...z.record(z.string(), z.unknown()).parse(options), op: 'sound' })
  const sound = await prepareSound(src, label, c.offset ?? 0)
  let id: string | undefined
  const next = produce(p, (d) => {
    d.sounds ??= {}
    const old = Object.keys(d.sounds).find((k) => d.sounds![k] === src)
    if (old) {
      dropSounds([sound.ref.id])
      sound.ref.id = old
    } else d.sounds[sound.ref.id] = src
    if (c.film) book(d).filmFps ??= p.fps
    id = editSound(d, c, sound.ref)
    if (c.replace) pruneAssets(d)
  })
  return { p: next, id }
}
export function clipBuffer(p: Project, a: SoundClip) {
  return resolveSound({
    ...p,
    audio: { id: a.sound, name: a.name, offset: a.offset, duration: a.total, muted: false },
  })!
}
export function soundAvailable(p: Project): boolean {
  const v = viewOf(p)
  if (!v) return (!!p.audio && !p.audio.muted) || audioGroup(p).some((s) => !s.muted)
  const music = v.root.production?.music
  if (music === 'none') return false
  return (
    audioGroup(p, true).some((s) => !s.muted) ||
    (!!p.audio && !p.audio.muted) ||
    v.segments.some(
      ({ shot }) =>
        !shot.muted && (shot.external ? shot.external.audible : soundAvailable(clipProject(v.root, shot.clip))),
    )
  )
}
const mixes = new WeakMap<Project, Promise<Project>>()
const voices = new WeakMap<Project, Promise<Project>>()
const levels = new WeakMap<Project, { peak: number; gain: number }>()
export async function mixLevels(p: Project) {
  const result = levels.get(p)
  if (result) return result
  const buffer = await resolveSound(p)
  if (!buffer) return
  let peak = 0
  const start = Math.floor((p.audio?.offset ?? 0) * buffer.sampleRate)
  const end = Math.min(buffer.length, start + Math.ceil((p.frames / p.fps) * buffer.sampleRate))
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]))
  }
  const measured = { peak, gain: 1 }
  levels.set(p, measured)
  return measured
}
export function soundView(p: Project, dialogue = false): Promise<Project> {
  if (!dialogue && !viewOf(p) && !audioGroup(p).length) return Promise.resolve(p)
  const cache = dialogue ? voices : mixes
  let result = cache.get(p)
  if (!result) {
    result = mix(p, dialogue).catch((e) => {
      cache.delete(p)
      throw e
    })
    cache.set(p, result)
  }
  return result
}
type Segment = { from: number; to: number; start: number; end: number; speed: number; reverse: boolean }
async function mix(p: Project, dialogue: boolean): Promise<Project> {
  const v = viewOf(p)
  if (!soundAvailable(p)) return { ...p, audio: undefined }
  const rate = 48000,
    count = Math.ceil((p.frames * rate) / p.fps),
    bytes = count * 4
  if (bytes + 44 >= 2 ** 32) throw Error('音轨太长，请分镜头导出')
  const samples = new Float32Array(count * 2)
  let peak = 0
  let audible = false
  async function add(
    buf: AudioBuffer,
    seg: Segment,
    start: number,
    offset: number,
    duration: number,
    gain = 1,
    fadeIn = 0,
    fadeOut = 0,
    controls?: SoundClip,
    clock = 0,
  ) {
    const a = buf.getChannelData(0),
      b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a
    const left = Math.max(seg.from, start),
      right = Math.min(seg.to, start + duration)
    const envelope = controls?.gainKeys?.length ? volumeSampler(controls.gainKeys) : undefined
    if (left >= right || (!gain && !envelope)) return
    audible = true
    const first = Math.max(
      0,
      Math.round((seg.start + (seg.reverse ? seg.to - right : left - seg.from) / seg.speed) * rate),
    )
    const last = Math.min(
      count,
      Math.round(
        Math.min(seg.end, seg.start + (seg.reverse ? seg.to - left : right - seg.from) / seg.speed) * rate,
      ),
    )
    for (let i = first; i < last; i++) {
      const u = (i / rate - seg.start) * seg.speed
      const d = (seg.reverse ? seg.to - u - 1 / rate : seg.from + u) - start
      const q = (offset + d) * buf.sampleRate,
        j = Math.floor(q),
        f = q - j
      if (j < 0 || j >= a.length) continue
      const env =
        (envelope ? envelope((start + d) * clock) : gain) *
        Math.max(0, Math.min(1, fadeIn ? d / fadeIn : 1, fadeOut ? (duration - d) / fadeOut : 1))
      samples[2 * i] += (a[j] * (1 - f) + (a[j + 1] ?? a[j]) * f) * env
      samples[2 * i + 1] += (b[j] * (1 - f) + (b[j + 1] ?? b[j]) * f) * env
    }
  }
  async function addScene(scene: Project, seg: Segment, base = true, film = false, skipMusic = false) {
    const fps = film ? p.fps : scene.fps
    if (!dialogue && base && scene.audio && !scene.audio.muted)
      await add(
        await resolveSound(scene)!,
        seg,
        0,
        scene.audio.offset,
        scene.audio.duration - scene.audio.offset,
      )
    for (const a of audioGroup(scene, film)) {
      if (dialogue && a.lane !== 'dialogue') continue
      if (a.muted || (skipMusic && a.lane === 'music')) continue
      await add(
        await clipBuffer(scene, a),
        seg,
        a.start / fps,
        a.offset,
        a.duration,
        a.gain,
        a.fadeIn / fps,
        a.fadeOut / fps,
        a,
        fps,
      )
    }
  }
  const whole = { from: 0, to: p.frames / p.fps, start: 0, end: p.frames / p.fps, speed: 1, reverse: false }
  if (v) {
    const { root, segments, scope } = v
    const music = root.production?.music ?? 'shots'
    const offset = scope.shot ? timeline(root).find((s) => s.shot.id === segments[0].shot.id)!.start / p.fps : 0
    const full = { ...whole, from: offset, to: offset + whole.to }
    if (!dialogue && music !== 'shots' && music !== 'none') {
      const master = clipProject(root, music)
      if (master.audio && !master.audio.muted)
        await add(await resolveSound(master)!, full, 0, master.audio.offset, master.audio.duration)
    }
    await addScene(root, full, false, true)
    for (const row of segments) {
      const { shot } = row
      if (shot.muted || (shot.external && !shot.external.audible)) continue
      // Decode the source sound but never the image sheets of an offscreen
      // shot. Release each shot's AudioBuffers after it is mixed.
      const scene = shot.external
        ? namespace(await readScene(root, shot.external))
        : clipProject(root, shot.clip)
      try {
        await addScene(
          scene.production?.audio?.some((a) => a.gainKeys?.some((k) => k.when))
            ? filmScored(root, scene, shot, row.start / p.fps)
            : scene,
          {
            from: shot.from / scene.fps,
            to: shot.to / scene.fps,
            start: row.start / p.fps,
            end: row.end / p.fps,
            speed: shot.speed,
            reverse: shot.reverse,
          },
          music === 'shots',
          false,
          music !== 'shots',
        )
      } finally {
        if (shot.external) dropSounds(Object.keys(scene.sounds ?? {}))
      }
    }
  } else await addScene(p, whole)
  if (dialogue && !audible) throw Error('当前范围没有启用的对白轨，无法独听人声')
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
  const limiter = peak > 0.89 ? 0.89 / peak : 1
  const raw = new ArrayBuffer(44 + bytes),
    d = new DataView(raw)
  const put = (index: number, t: string) => [...t].forEach((c, i) => d.setUint8(index + i, c.charCodeAt(0)))
  put(0, 'RIFF')
  d.setUint32(4, bytes + 36, true)
  put(8, 'WAVEfmt ')
  d.setUint32(16, 16, true)
  d.setUint16(20, 1, true)
  d.setUint16(22, 2, true)
  d.setUint32(24, rate, true)
  d.setUint32(28, rate * 4, true)
  d.setUint16(32, 4, true)
  d.setUint16(34, 16, true)
  put(36, 'data')
  d.setUint32(40, bytes, true)
  const pcm = new Int16Array(raw, 44)
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(clamp(samples[i] * limiter, -1, 1) * 32767)
  const id = 'mix-' + uid(),
    src = await dataURL(new Blob([raw], { type: 'audio/wav' }))
  const output: Project = {
    ...p,
    audio: { id, offset: 0, duration: p.frames / p.fps, muted: false, name: '对白 · 音效 · 音乐' },
    sounds: { [id]: src },
  }
  levels.set(output, { peak, gain: limiter })
  return output
}

// Pick the stronger channel for the selected line. This also handles a
// right-only microphone and opposite-phase stereo without cancellation.
export function dialogueSamples(buf: AudioBuffer, from: number, duration: number) {
  let selected = buf.getChannelData(0),
    best = -1
  if (buf.numberOfChannels === 1) return selected
  const start = Math.floor(from * buf.sampleRate),
    end = Math.min(buf.length, start + Math.ceil(duration * buf.sampleRate))
  for (let i = 0; i < buf.numberOfChannels; i++) {
    const samples = buf.getChannelData(i)
    let power = 0
    for (let j = start; j < end; j += 8) power += samples[j] * samples[j]
    if (power > best) {
      best = power
      selected = samples
    }
  }
  return selected
}
// A local four-state viseme approximation, not speech recognition. Estimate
// aperture from the utterance's RMS distribution, rounded sounds from spectral
// tilt. Emit ordinary hold cels so all boundaries can be adjusted by hand.
export function visemes(
  data: Float32Array,
  rate: number,
  fps: number,
  start: number,
  duration: number,
  step: number,
  sensitivity: number,
) {
  const windows: { at: number; rms: number; bright: number }[] = []
  let max = 0
  for (let at = 0; at < duration * fps; at += step) {
    const lo = Math.max(0, Math.round((start + at / fps) * rate))
    const hi = Math.min(data.length, Math.round((start + Math.min(duration, (at + step) / fps)) * rate))
    let power = 0,
      diff = 0
    for (let j = lo; j < hi; j++) {
      power += data[j] * data[j]
      if (j > lo) diff += (data[j] - data[j - 1]) ** 2
    }
    const rms = Math.sqrt(power / Math.max(1, hi - lo))
    max = Math.max(max, rms)
    windows.push({ at, rms, bright: (Math.sqrt(diff / (power + 1e-12)) * rate) / (2 * Math.PI) })
  }
  const result: { at: number; index: number }[] = []
  for (const w of windows) {
    const level = (w.rms * sensitivity) / Math.max(0.008, max)
    const index =
      w.rms < 0.002 || level < 0.09 ? 0 : level < 0.32 ? 1 : w.bright < 440 ? 3 : level < 0.58 ? 1 : 2
    if (index !== result.at(-1)?.index) result.push({ at: w.at, index })
  }
  return result
}
export function mouthTile(p: Project, l: Layer, ref: string | number, time: number) {
  if (typeof ref === 'number') return ref
  const exp = p.expressions?.find((e) => e.name === ref || 'face:' + e.name === ref)
  const head = exp && p.layers.find((a) => a.id === exp.head)
  const key = head ? String(activeCell(head, time).tile ?? 0) : ''
  const n = exp?.byHead?.[key]?.[l.id] ?? exp?.tiles[l.id]
  if (n !== undefined) return n
  const label = l.image ? p.tileNames?.[l.image.asset]?.indexOf(ref) : undefined
  if (label === undefined || label < 0) throw Error('表情或嘴型图块不存在：' + ref)
  return label
}
function mouth(p: Project, l: Layer, set: MouthSet, time: number, index: number) {
  if (l.image) setTile(p, l, time, mouthTile(p, l, set.forms[index], time))
  else {
    const cell = { t: time, paths: set.vectors![index], tile: index }
    const i = l.cells.findIndex((x) => Math.abs(x.t - time) < 1e-8)
    if (i < 0) l.cells.push(cell)
    else l.cells[i] = cell
    l.cells.sort((a, b) => a.t - b.t)
  }
}
export function mouthSet(p: Project, layer: string) {
  return p.production?.mouths?.find((v) => v.layer === layer && v.clip === clipID(p))
}
export async function autoLip(p: Project, raw: unknown) {
  const c = lipCommand.parse(raw),
    l = layerBy(p, c.layer)
  if (l.locked) throw Error('请先解锁口型图层')
  const previous = mouthSet(p, l.id)
  const forms = c.forms ?? previous?.forms
  if (!forms) throw Error('首次使用请指定闭、小、大、圆四个口型')
  const set: MouthSet = {
    clip: clipID(p),
    layer: l.id,
    forms,
    closed: c.closed ?? previous?.closed,
    source: previous?.source,
    recording: previous?.recording,
  }
  if (!l.image)
    set.vectors = forms.map((v, i) => {
      if (!c.refresh && previous?.vectors && previous.forms[i] === v) return previous.vectors[i]
      if (typeof v !== 'number' || !l.cells.some((c) => Math.abs(c.t - v) < 1e-8))
        throw Error('矢量口型请填写已有画格的帧号')
      return activeCell(l, v).paths
    })
  let changes: { at: number; index: number }[] = []
  let start = c.at ?? 0,
    end = start
  if (c.shape !== undefined) changes = [{ at: start, index: c.shape }]
  else {
    const audio = audioGroup(p).find((s) => s.id === c.source)
    set.source = audio?.id
    set.recording = audio
      ? { sound: audio.sound, start: audio.start, offset: audio.offset, duration: audio.duration, fps: p.fps }
      : undefined
    if (!audio && (!p.audio || c.source)) throw Error('请选择当前动作的对白片段')
    const buf = await (audio ? clipBuffer(p, audio) : resolveSound(p)!)
    const offset = audio?.offset ?? p.audio!.offset
    start = c.at ?? audio?.start ?? 0
    const duration = Math.min(audio?.duration ?? buf.duration - offset, (p.frames - start) / p.fps)
    if (duration <= 0) throw Error('对白不在动作内')
    const rows = visemes(
      dialogueSamples(buf, offset, duration),
      buf.sampleRate,
      p.fps,
      offset,
      duration,
      c.step ?? 2,
      c.sensitivity ?? 1,
    )
    changes = rows.map((v) => ({ ...v, at: v.at + start }))
    end = Math.min(p.frames, start + Math.ceil(duration * p.fps))
    if (end < p.frames && changes.at(-1)?.index !== 0 && !l.cells.some((cell) => Math.abs(cell.t - end) < 1e-8))
      changes.push({ at: end, index: 0 })
  }
  if (start >= p.frames) throw Error('帧号超出动作')
  for (const { from, to } of set.closed ?? []) {
    if (to > p.frames) throw Error('闭口窗超出动作长度')
    if (c.shape !== undefined) {
      if (start >= from && start < to) changes = [{ at: start, index: 0 }]
      continue
    }
    if (from >= end || to <= start) continue
    const after = changes.findLast((k) => k.at <= to)?.index ?? 0
    changes = changes.filter((k) => k.at < from || k.at >= to)
    changes.push({ at: Math.max(from, start), index: 0 })
    if (to < end && !changes.some((k) => k.at === to)) changes.push({ at: to, index: after })
    changes.sort((a, b) => a.at - b.at)
  }
  const next = produce(p, (d) => {
    const target = layerBy(d, l.id)
    if (c.shape === undefined) target.cells = target.cells.filter((x) => x.t < start || x.t >= end || x.t === 0)
    const b = book(d)
    b.mouths = [...(b.mouths ?? []).filter((v) => v.clip !== set.clip || v.layer !== l.id), set]
    for (const cue of changes) mouth(d, target, set, cue.at, cue.index)
  })
  return { p: next, changes }
}
