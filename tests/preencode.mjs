import { lab } from './production-harness.mjs'
import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
const h = await lab('pcm-source')
const { cli, edit, dest } = h
function wav(samples) {
  const file = Buffer.alloc(samples * 4 + 44)
  file.write('RIFF')
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(2, 22)
  file.writeUInt32LE(48000, 24)
  file.writeUInt32LE(48000 * 4, 28)
  file.writeUInt16LE(4, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36)
  file.writeUInt32LE(samples * 4, 40)
  for (let i = 0; i < samples; i += 97) {
    file.writeInt16LE(-1234, 44 + i * 4)
    file.writeInt16LE(6789, 46 + i * 4)
  }
  return file
}
const raw = wav(4800000)
try {
  await cli('new', '对位', '--width', 160, '--height', 90, '--fps', 24, '--frames', 2400)
  await fs.writeFile(dest('source.wav'), raw)
  await cli('audio', dest('source.wav'))
  const stamp = await cli('status')
  await assert.rejects(h.render('source.mp4', '--wav'), /旁交文件已存在/)
  const cut = await h.render('cut.mp4', '--wav', '--from', 17, '--to', 68)
  const file = await fs.readFile(dest('cut.wav'))
  assert(raw.subarray(44 + 17 * 8000, 44 + 68 * 8000).equals(file.subarray(44)))
  assert.equal(cut.audio.wave.firstFrame, 17)
  assert.equal(cut.audio.wave.validSamples, 51 * 2000)
  assert.equal(cut.audio.wave.startSample, 17 * 2000)
  assert.equal(cut.audio.wave.revision, stamp.revision)
  assert.equal(cut.audio.wave.documentId, stamp.documentId)
  const full = await h.render('full.mp4', '--wav')
  const fullWav = await fs.readFile(dest('full.wav'))
  assert(fullWav.equals(raw))
  assert(!full.audio.data)
  const meta = JSON.parse(await fs.readFile(dest('full.wav.json'), 'utf8'))
  assert.deepEqual(
    [meta.sampleRate, meta.validSamples, meta.paddedSamples, meta.channels, meta.version],
    [48000, 4800000, 0, 2, '1.13.0'],
  )
  await edit({ op: 'shot', id: 'full', name: '全段', from: 0, to: 2400 })
  const r = await h.render('slice.mov', '--film', '--wav', '--from', 10, '--to', 13)
  const mov = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', dest('slice.mov'), '-map', '0:a', '-f', 's16le', '-'],
    { windowsHide: true },
  )
  assert(mov.equals((await fs.readFile(dest('slice.wav'))).subarray(44)))
  assert.equal(r.audio.wave.validSamples, 6000)
  await edit({ op: 'film', fps: 29.97 })
  const parts = []
  for (const [from, to] of [
    [0, 3],
    [3, 8],
    [8, 12],
  ]) {
    const slice = await h.render('piece-' + from + '.mp4', '--film', '--wav', '--from', from, '--to', to)
    assert.equal(
      slice.audio.wave.validSamples,
      Math.round((to * 48000) / 29.97) - Math.round((from * 48000) / 29.97),
    )
    parts.push((await fs.readFile(dest('piece-' + from + '.wav'))).subarray(44))
  }
  const joined = Buffer.concat(parts)
  const whole = await h.render('joined.mp4', '--film', '--wav', '--from', 0, '--to', 12)
  assert.equal(whole.audio.wave.validSamples, joined.length / 4)
  assert(joined.equals((await fs.readFile(dest('joined.wav'))).subarray(44)))
  await assert.rejects(h.render('plain.mp4', '--silent', '--wav'), /有声/)
  console.log(
    'PCM exact,',
    meta.validSamples,
    'samples/channel. Trim, MOV passthrough, IDs and overwrite protection verified',
  )
} finally {
  await h.close()
}
