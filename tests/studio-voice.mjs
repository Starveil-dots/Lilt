import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { session } from './harness.mjs'
const h = await session('studio-voice', 1336, 820)
const { cli, ready, click, page, field, setField, profile, shot } = h
const file = (n) => path.join(profile, n)
const tone = (n) => {
  const b = Buffer.alloc(44 + 96000)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(48000, 24)
  b.writeUInt32LE(96000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(96000, 40)
  for (let i = 0; i < 48000; i += 100) b.writeInt16LE(n, 44 + i * 2)
  return b
}
try {
  await ready()
  page.setDefaultTimeout(5200)
  await cli('new', '审听', '--width', '432', '--height', '240', '--frames', '24', '--fps', '24')
  for (const n of [1100, 2400, 3600]) await fs.writeFile(file(n + '.wav'), tone(n))
  await cli('audio', file('1100.wav'), '--track', 'dialogue', '--id', 'test')
  await cli('audio', file('3600.wav'), '--track', 'sfx')
  await page.keyboard.press('F2')
  await click('混音与口型')
  await field('开度说话人').fill('主角')
  await field('锁闭区间').fill('5-8')
  await click('按对白取样')
  await h.by('只改锁闭').waitFor()
  await page.locator('.pTools input[accept=".wav"]').setInputFiles(file('2400.wav'))
  await page.getByText(/这段开度仍对应旧录音/).waitFor()
  await shot('stale')
  await click('按新录音重算')
  await page.getByText(/这段开度仍对应旧录音/).waitFor({ state: 'hidden' })
  const read = async (t) => (await cli('query', 'voices', '--time', String(t))).data
  assert.equal((await read(7)).speakers['主角'], 0)
  const level = (await read(8)).speakers['主角']
  assert(Math.abs(level - ((2400 / 32767) * Math.sqrt(1 / 100)) / 0.008) < 0.0001)
  assert.equal((await read(8)).tracks[0].stale, false)
  await page.keyboard.press('Escape')
  await page.locator('.production').waitFor({ state: 'hidden' })
  await click('批注')
  await click('两版对比')
  await setField('联看末帧', 16)
  await setField('联看起帧', 4)
  await setField('前后各留帧数', 2)
  const expected = await cli('status')
  // Observe what the app actually schedules, on a muted test window.
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start
    window.heard = []
    AudioBufferSourceNode.prototype.start = function (...params) {
      if (this.loop) {
        let peak = 0
        for (const v of this.buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(v))
        window.heard.push({
          from: this.loopStart,
          to: this.loopEnd,
          rate: this.playbackRate.value,
          offset: params[1],
          peak,
        })
      }
      return start.apply(this, params)
    }
  })
  await click('遮画盲听')
  await field('联看速度').selectOption('0.5')
  await field('审听声轨').selectOption('dialogue')
  await click('重播')
  await page.waitForFunction(() => window.heard.length === 1)
  await shot('blind')
  assert.equal(await page.locator('.reviewPane canvas').count(), 0)
  await field('审听声轨').selectOption('mix')
  await page.waitForFunction(() => window.heard.length === 2)
  await click('开画')
  await page.locator('.sideB canvas').waitFor()
  await click('重播')
  await page.waitForFunction(() => window.heard.length === 3)
  await click('暂停联看')
  const events = await page.evaluate(() => window.heard)
  for (const v of events) {
    assert.equal(v.from, 2 / 24)
    assert.equal(v.to, 19 / 24)
    assert.equal(v.rate, 0.5)
  }
  assert.equal(events[0].offset, events[2].offset)
  assert(events[1].peak > events[0].peak * 2.2)
  assert.equal(events[1].peak, events[2].peak)
  assert.equal((await cli('status')).revision, expected.revision)
  assert.equal(await page.locator('.reviewTimeline [role=alert]').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('.playbackReview').waitFor({ state: 'hidden' })
  await h.app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, file('voices.mp4'))
  await click('导出')
  await click('MP4 视频')
  await field('同时保存编码前 WAV 与采样记录').check()
  await click('导出 MP4')
  await page.waitForFunction(
    () => !document.querySelector('.exportDialog') || document.querySelector('.exportDialog .error'),
    undefined,
    { timeout: 30000 },
  )
  assert.equal(await page.locator('.exportDialog .error').count(), 0)
  const meta = JSON.parse(await fs.readFile(file('voices.wav.json'), 'utf8'))
  assert.equal(meta.documentId, expected.documentId)
  assert.equal(meta.revision, expected.revision)
  assert.equal(meta.validSamples, 48000)
  assert.equal((await fs.stat(file('voices.wav'))).size, 44 + 4 * 48000)
  assert((await fs.stat(file('voices.mp4'))).size > 0)
  assert.deepEqual(
    h.messages.filter((s) => s.includes('Error')),
    [],
  )
  console.log('Manual voice locks, record refresh and review audio clock passed', events)
} catch (e) {
  await shot('error').catch(() => {})
  throw e
} finally {
  await h.close()
}
