import { session } from './harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
const h = await session('gain', 1330, 820)
const { ready, cli, profile, page, click, field } = h
const file = (n) => path.join(profile, n)
async function edit(cmd) {
  const { documentId, revision } = await cli('status')
  await fs.writeFile(file('edit.json'), JSON.stringify(cmd))
  return cli('edit', file('edit.json'), '--document', documentId, '--revision', String(revision))
}
const render = async (n) => cli('render', '--out', file(n + '.mp4'), '--wav', '--audio-bitrate', '320k')
function pulse(effect = false) {
  const b = Buffer.alloc(96000 * 4 + 44)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(2, 22)
  b.writeUInt32LE(48000, 24)
  b.writeUInt32LE(192000, 28)
  b.writeUInt16LE(4, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(b.length - 44, 40)
  let seed = 497
  for (let i = 0; i < 96000; i++) {
    seed = (Math.imul(1103515245, seed) + 12345) | 0
    if (!effect) b.writeInt16LE(seed >> 18, 44 + i * 4)
    else if (i >= 32000 && i < 40000) b.writeInt16LE(seed >> 17, 46 + i * 4)
  }
  return b
}
const level = (b, s, n = 1800) => {
  let rms = 0
  for (let i = s; i < s + n; i++) rms += b.readInt16LE(i * 4) ** 2
  return Math.sqrt(rms / n)
}
try {
  await ready()
  await cli('new', '音量', '--width', '320', '--height', '180', '--fps', '24', '--frames', '48')
  const raw = pulse()
  await fs.writeFile(file('bed.wav'), raw)
  await fs.writeFile(file('hit.wav'), pulse(true))
  await cli('audio', file('bed.wav'), '--track', 'music', '--id', 'bed')
  await cli('audio', file('hit.wav'), '--track', 'sfx', '--id', 'hit')
  await edit({ op: 'beats', beats: [0, 0.5, 1, 1.5, 2] })
  const initial = await render('flat')
  assert.equal(initial.cache.encoded.length, 1)
  await edit([
    { op: 'sound', id: 'bed', frame: 0, gain: 1, ease: 'linear' },
    { op: 'sound', id: 'bed', frame: { beat: 1 }, gain: 0.25, ease: 'hold' },
    { op: 'sound', id: 'bed', frame: 26, gain: 1 },
  ])
  const query = async (n = 0) =>
    (await cli('query', 'audio', '--time', String(n))).data.clips.find((s) => s.id === 'bed')
  assert.equal((await query(6)).currentGain, 0.625)
  await edit({ op: 'beats', index: 1, seconds: 0.625 })
  assert.equal((await query()).gainKeys[1].t, 15)
  await edit({ op: 'beats', index: 1, seconds: 0.5 })
  const keyed = await render('keys')
  assert.equal(keyed.cache.encoded.length, 0)
  assert.equal(keyed.cache.reused.length, 1)
  const pcm = (await fs.readFile(file('keys.wav'))).subarray(44)
  const at = (i) => pcm.readInt16LE(i * 4)
  for (const i of [2000, 8000, 12000, 24000, 38000, 53100, 90000]) {
    const gain = i < 24000 ? 1 - (0.75 * i) / 24000 : i < 52000 ? 0.25 : 1
    assert(Math.abs(at(i) - raw.readInt16LE(44 + i * 4) * gain) < 3)
  }
  const aac = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file('keys.mp4'), '-map', '0:a', '-ar', '48000', '-f', 's16le', '-'],
    { windowsHide: true },
  )
  for (const s of [4000, 16000, 27500, 55000, 84000]) {
    assert(Math.abs(level(aac, s) / level(pcm, s) - 1) < 0.15)
  }
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start
    window.observed = []
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop)
        window.observed = [2000, 8000, 12000, 24000, 38000, 53100, 90000].map(
          (i) => this.buffer.getChannelData(0)[Math.round((i * this.buffer.sampleRate) / 48000)] * 32767,
        )
      return start.apply(this, args)
    }
  })
  await click('批注')
  await click('两版对比')
  await field('审听声轨').selectOption('mix')
  await click('重播')
  await page.waitForFunction(() => window.observed.length > 0, undefined, { timeout: 6500 })
  await click('暂停联看')
  const heard = await page.evaluate(() => window.observed)
  ;[2000, 8000, 12000, 24000, 38000, 53100, 90000].forEach((i, j) => assert(Math.abs(at(i) - heard[j]) <= 2))
  await page.keyboard.press('Escape')
  await page.locator('.playbackReview').waitFor({ state: 'hidden' })
  await edit({ op: 'sound', id: 'bed', clearKeys: true, gain: 1 })
  const duck = { op: 'duck', id: 'bed', sources: ['hit'], attack: 2, release: 4, level: 0.3 }
  await edit(duck)
  const keys = (await query()).gainKeys
  assert.deepEqual(
    keys.map((k) => [k.t, k.v]),
    [
      [14, 1],
      [16, 0.3],
      [20, 0.3],
      [24, 1],
    ],
  )
  await edit(duck)
  assert.deepEqual((await query()).gainKeys, keys)
  await edit({ op: 'sound', id: 'bed', frame: 20, gain: 0.6 })
  assert.equal((await query(20)).currentGain, 0.6)
  const done = await render('revised')
  assert.equal(done.cache.encoded.length, 0)
  await cli('save', file('voices.lilt'))
  await cli('open', file('voices.lilt'))
  assert.equal((await query(20)).currentGain, 0.6)
  console.log('Beat keys, playback/PCM/AAC alignment, SFX duck, manual edits, reopen, zero video re-encode')
} finally {
  await h.close()
}
