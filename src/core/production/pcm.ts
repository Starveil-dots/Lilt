import { dataURL } from '../images'
import { clamp } from '../model'

const rate = 48000
export type WaveInfo = {
  firstFrame: number
  startSample: number
  sourceFps: number
  frames: number
  fps: number
  sampleRate: number
  validSamples: number
  paddedSamples: number
  channels: number
  bits: number
  documentId: string
  revision: number
  version: string
}
export type WaveDelivery = { data: string; meta: WaveInfo }

function header(samples: number) {
  const size = samples * 4
  if (size + 44 >= 2 ** 32) throw Error('WAV 超过 4 GiB，请按镜头导出')
  const data = new ArrayBuffer(size + 44),
    view = new DataView(data)
  const tag = (i: number, s: string) => [...s].forEach((ch, j) => view.setUint8(i + j, ch.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, size + 36, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, 4 * rate, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, size, true)
  return data
}

// Use exactly this buffer for BOTH the encoder input and the companion.
// In particular a 48 kHz film mix must not pass through the system audio
// device or another floating point decode/quantize cycle.
export async function matchWave(
  audio: { data: string; offset: number },
  startSeconds: number,
  info: Pick<WaveInfo, 'firstFrame' | 'sourceFps' | 'frames' | 'fps' | 'documentId' | 'revision' | 'version'>,
): Promise<WaveDelivery> {
  const start = Math.round((audio.offset + startSeconds) * rate)
  // Round both ends on the same clock so adjacent deliveries at fractional
  // frame rates never duplicate or lose a sample when joined.
  const from = (info.firstFrame * rate) / info.sourceFps
  const count = Math.round(from + (info.frames * rate) / info.fps) - Math.round(from)
  const raw = await (await fetch(audio.data)).arrayBuffer()
  const v = new DataView(raw)
  const out = header(count)
  let available = 0
  if (
    raw.byteLength >= 44 &&
    v.getUint32(12) === 0x666d7420 &&
    v.getUint32(16, true) === 16 &&
    v.getUint16(20, true) === 1 &&
    v.getUint16(22, true) === 2 &&
    v.getUint32(24, true) === rate &&
    v.getUint16(34, true) === 16 &&
    v.getUint32(36) === 0x64617461
  ) {
    const total = Math.min(Math.floor(v.getUint32(40, true) / 4), Math.floor((raw.byteLength - 44) / 4))
    available = Math.min(count, Math.max(0, total - start))
    if (available) new Uint8Array(out, 44).set(new Uint8Array(raw, 44 + 4 * start, available * 4))
  } else {
    const buffer = await new OfflineAudioContext(2, 1, rate).decodeAudioData(raw)
    const left = buffer.getChannelData(0),
      right = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1))
    available = Math.min(count, Math.max(0, buffer.length - start))
    const samples = new Int16Array(out, 44)
    for (let i = 0; i < available; i++) {
      samples[2 * i] = Math.round(clamp(left[start + i], -1, 1) * 32767)
      samples[2 * i + 1] = Math.round(clamp(right[start + i], -1, 1) * 32767)
    }
  }
  return {
    data: await dataURL(new Blob([out], { type: 'audio/wav' })),
    meta: {
      ...info,
      sampleRate: rate,
      bits: 16,
      channels: 2,
      validSamples: count,
      paddedSamples: count - available,
      startSample: Math.round(from),
    },
  }
}
