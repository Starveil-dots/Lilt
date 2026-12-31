import fs from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { lab } from './production-harness.mjs'
const h = await lab('media-in')
const { cli, edit, render, dest } = h
function noise() {
  const n = 48000,
    buf = Buffer.alloc(44 + 2 * n)
  buf.write('RIFF')
  buf.writeUInt32LE(36 + 2 * n, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(n, 24)
  buf.writeUInt32LE(n * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n * 2, 40)
  let rand = 107
  for (let i = 12000; i < 18000; i++) {
    rand = (Math.imul(rand, 1664525) + 1013904223) | 0
    buf.writeInt16LE(rand >> 17, 44 + 2 * i)
  }
  return buf
}
try {
  await cli('new', '对时', '--width', 320, '--height', 180, '--fps', 60, '--frames', 120)
  const wav = noise()
  await fs.writeFile(dest('impact.wav'), wav)
  for (const fmt of ['wav', 'mp3', 'flac', 'm4a', 'ogg', 'opus']) {
    if (fmt !== 'wav')
      execFileSync('ffmpeg', ['-v', 'error', '-i', dest('impact.wav'), dest('impact.' + fmt)], {
        windowsHide: true,
      })
    await cli('audio', dest('impact.' + fmt), '--track', 'sfx', '--id', fmt, '--frame', 10)
  }
  await cli('save', dest('sample.lilt'))
  const p = JSON.parse(await fs.readFile(dest('sample.lilt'), 'utf8'))
  const ref = new Int16Array(wav.buffer, wav.byteOffset + 44, 48000)
  for (const entry of p.production.audio) {
    const data = Buffer.from(p.sounds[entry.sound].split(',')[1], 'base64')
    assert.equal(data.subarray(8, 12).toString(), 'WAVE')
    const pos = data.indexOf('data', 32) + 8
    const now = new Int16Array(data.buffer, data.byteOffset + pos, (data.length - pos) / 2)
    let best = -Infinity,
      delay
    for (let offset = -1800; offset <= 1800; offset++) {
      let v = 0
      for (let i = 12128; i < 17872; i += 3) v += now[i + offset] * ref[i]
      if (v > best) {
        best = v
        delay = offset
      }
    }
    assert.equal(entry.start, 10)
    console.log(entry.id, 'offset', delay, 'samples; length', now.length)
    assert(Math.abs(delay) <= 1)
  }
  const flash = 'function draw(c,f){c.fillStyle=f>=12&&f<40&&f%4<2?"#ffffff":"#000000";c.fillRect(0,0,320,180)}'
  await edit({ op: 'program', layer: '图层 1', code: flash })
  const direct = await cli('check', '--flat')
  await render('cut.mp4', '--silent', '--quality', 12)
  const external = await cli('check', '--flash', dest('cut.mp4'))
  assert.equal(external.frames, 120)
  assert(!external.partial)
  for (const name of ['window', 'block']) assert.equal(external.flash[name].peak, direct.flash[name].peak)
  const d = direct.issues.filter((i) => i.kind === 'windowFlash'),
    e = external.issues.filter((i) => i.kind === 'windowFlash')
  assert(d.length && e.length)
  assert(Math.abs(e[0].frame - d[0].frame) <= 1 && Math.abs(e[0].end - d[0].end) <= 1)
  assert.equal((await cli('check', '--flash', dest('cut.mp4'), '--from', 2, '--to', 21)).frames, 19)
  assert.match(external.notice, /预检/)
  console.log('Same flash interval and peak', d[0].frame, d[0].end, e[0].frame, e[0].end, e[0].amount)
  await assert.rejects(cli('check', '--flash', dest('cut.mp4'), '--flat'), /不接受/)
  await assert.rejects(cli('check', '--flash', dest('missing.mp4')), /找不到素材/)
} finally {
  await h.close()
}
