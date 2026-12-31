import { type Project, type Marker, uid, clamp, pruneAssets } from './model'
import { dataURL } from './images'

let mixer: AudioContext | undefined
const buffers = new Map<string, Promise<AudioBuffer>>()
const ephemeral = new WeakMap<Project, Promise<AudioBuffer>>()
const context = () => (mixer ??= new AudioContext())
export function resolveSound(p: Project) {
  if (!p.audio) return
  const { id } = p.audio
  const src = p.sounds?.[id]
  if (!src) throw Error('工程缺少音轨')
  if (id.startsWith('mix-')) {
    if (!ephemeral.has(p)) ephemeral.set(p, decodeWav(src))
    return ephemeral.get(p)
  }
  if (!buffers.has(id)) buffers.set(id, decodeWav(src))
  return buffers.get(id)
}
export function dropSounds(ids: string[]) {
  for (const id of ids) buffers.delete(id)
}
export function freeSounds(p: Project) {
  for (const id of buffers.keys()) if (!p.sounds?.[id]) buffers.delete(id)
}
export async function decodeWav(src: string) {
  if (!src.startsWith('data:audio/wav;base64,')) throw Error('请选择 WAV 文件')
  const raw = await (await fetch(src)).arrayBuffer()
  if (String.fromCharCode(...new Uint8Array(raw, 8, 4)) !== 'WAVE') throw Error('文件不是有效 WAV')
  try {
    return await context().decodeAudioData(raw)
  } catch {
    throw Error('无法解码此音轨，请使用未压缩 PCM WAV')
  }
}
export const soundAccept = '.wav,.mp3,.m4a,.flac,.ogg,.opus,.aac,audio/wav'
export const isSound = (name: string) => /\.(?:wav|mp3|m4a|flac|ogg|opus|aac)$/i.test(name)
export async function wavFile(file: File) {
  if (!/\.wav$/i.test(file.name) && file.type !== 'audio/wav') {
    if (!isSound(file.name)) throw Error('请选择 WAV、MP3、M4A、FLAC、OGG、Opus 或 AAC 音频')
    const path = window.lilt?.filePath(file)
    if (!window.lilt || !path) throw Error('请用桌面版选择本机音频，或先转换为 WAV')
    return ((await window.lilt.media('audio', { file: path })) as { text: string }).text
  }
  return dataURL(new Blob([file], { type: 'audio/wav' }))
}
export async function prepareSound(src: string, name: string, offset = 0) {
  const buffer = await decodeWav(src)
  if (!Number.isFinite(offset) || offset < 0 || offset >= buffer.duration) throw Error('音频起点超出录音时长')
  const id = uid()
  buffers.set(id, Promise.resolve(buffer))
  return { src, ref: { id, name, offset, duration: buffer.duration, muted: false } }
}
export function attachSound(p: Project, a: Awaited<ReturnType<typeof prepareSound>>, extend = false) {
  if (p.version === 1) p.version = 2
  p.sounds ??= {}
  const existing = Object.keys(p.sounds).find((k) => p.sounds![k] === a.src)
  if (existing) {
    buffers.set(existing, buffers.get(a.ref.id)!)
    buffers.delete(a.ref.id)
    p.audio = { ...a.ref, id: existing }
  } else {
    p.sounds[a.ref.id] = a.src
    p.audio = a.ref
  }
  if (extend) p.frames = Math.max(p.frames, Math.ceil((a.ref.duration - a.ref.offset) * p.fps))
  pruneAssets(p)
}
export function exportAudio(p: Project) {
  if (!p.audio || p.audio.muted) return
  return { data: p.sounds![p.audio.id], offset: p.audio.offset }
}
export function addMarker(p: Project, frame: number, kind: Marker['kind'], text: string) {
  if (!Number.isFinite(frame) || frame < 0 || frame >= p.frames) throw Error('标记超出时长')
  if (p.version === 1) p.version = 2
  const item = { id: uid(), time: frame, kind, text: text.trim() || (kind === 'beat' ? '落点' : '歌词') }
  ;(p.markers ??= []).push(item)
  p.markers.sort((a, b) => a.time - b.time)
  return item
}
export function setRange(p: Project, range?: [number, number]) {
  if (range) {
    const [a, b] = range
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > p.frames || b - a < 1)
      throw Error('循环区间至少一帧，不能超出动作')
    if (p.version === 1) p.version = 2
  }
  p.range = range
}
type Playback = { current: () => number; stop: () => void }
export function soundtrack(
  p: Project,
  from: number,
  onError: (e: unknown) => void,
  rate = 1,
): Playback | undefined {
  if (!p.audio || p.audio.muted) return
  const ctx = context(),
    audio = p.audio
  const [start, end] = p.range ?? [0, p.frames]
  const cycle = !!p.range || p.loop
  let stopped = false,
    node: AudioBufferSourceNode | undefined,
    started: number | undefined
  Promise.all([ctx.resume(), resolveSound(p)!])
    .then(([, buf]) => {
      if (stopped) return
      let buffer = buf,
        offset = audio.offset
      const begin = audio.offset + start / p.fps,
        finish = audio.offset + end / p.fps
      if (cycle && finish > buf.duration && begin < buf.duration) {
        // Pad just this playback region. The last partial second should never
        // force an early repeat or make an animation run ahead of its track.
        const samples = Math.ceil((finish - begin) * buf.sampleRate)
        buffer = ctx.createBuffer(buf.numberOfChannels, samples, buf.sampleRate)
        for (let i = 0; i < buf.numberOfChannels; i++)
          buffer.copyToChannel(buf.getChannelData(i).subarray(Math.round(begin * buf.sampleRate)), i)
        offset = -start / p.fps
      }
      started = ctx.currentTime
      if (begin >= buf.duration || (!cycle && audio.offset + from / p.fps >= buf.duration)) return
      node = ctx.createBufferSource()
      node.buffer = buffer
      node.playbackRate.value = rate
      node.loop = cycle
      node.loopStart = offset + start / p.fps
      node.loopEnd = Math.min(buffer.duration, offset + end / p.fps)
      node.connect(ctx.destination)
      node.start(started, Math.max(0, offset + from / p.fps))
    })
    .catch((e) => {
      if (!stopped) {
        onError(e)
        started = ctx.currentTime
      }
    })
  return {
    current: () => (started === undefined ? 0 : Math.max(0, ctx.currentTime - started) * rate),
    stop: () => {
      stopped = true
      if (node) {
        node.stop()
        node.disconnect()
      }
    },
  }
}
let lastCue = -Infinity,
  previous: AudioBufferSourceNode | undefined,
  cueNumber = 0
export async function audition(p: Project, t: number) {
  if (!p.audio || p.audio.muted || performance.now() - lastCue < 47) return
  lastCue = performance.now()
  const id = ++cueNumber,
    ctx = context(),
    [, buf] = await Promise.all([ctx.resume(), resolveSound(p)!])
  if (id !== cueNumber) return
  const offset = p.audio.offset + t / p.fps
  if (offset >= buf.duration) return
  previous?.stop()
  const src = ctx.createBufferSource(),
    g = ctx.createGain(),
    now = ctx.currentTime
  previous = src
  src.buffer = buf
  src.connect(g)
  g.connect(ctx.destination)
  const dur = clamp(2 / p.fps, 0.06, 0.15)
  g.gain.setValueAtTime(0, now)
  g.gain.linearRampToValueAtTime(0.52, now + 0.005)
  g.gain.linearRampToValueAtTime(0, now + dur)
  src.onended = () => {
    src.disconnect()
    g.disconnect()
  }
  src.start(now, offset, dur)
}
export function stopCue() {
  cueNumber++
  previous?.stop()
  previous = undefined
}
