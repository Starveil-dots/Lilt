import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { lab } from './production-harness.mjs'
const h = await lab('motion-inputs')
const { cli, edit, query, dest } = h
function samples(n) {
  const file = Buffer.alloc(44 + 48000 * 2)
  file.write('RIFF')
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(48000, 24)
  file.writeUInt32LE(96000, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36)
  file.writeUInt32LE(file.length - 44, 40)
  for (let i = 0; i < 48000; i++)
    file.writeInt16LE((i % 2 ? 1 : -1) * (Math.floor(i / (48000 / 12)) === 4 ? n : 4000), 44 + 2 * i)
  return file
}
try {
  await cli('new', '动态取样', '--width', 512, '--height', 288, '--frames', 12, '--fps', 12)
  await fs.writeFile(dest('old.wav'), samples(0))
  await fs.writeFile(dest('new.wav'), samples(6000))
  await cli('audio', dest('old.wav'), '--track', 'dialogue', '--id', 'voice-a')
  const voice = { op: 'voice', id: 'speaker', speaker: '甲', source: 'voice-a' }
  await edit([
    { ...voice, values: Array(12).fill(0.7), closed: [{ from: 2, to: 4 }] },
    {
      op: 'program',
      layer: 'rail',
      create: '边缘',
      code: 'function draw(c,f){c.save();c.translate(f*6,40);c.rotate(Math.PI/2);c.guide("track","M0 0 C30 0 60 0 90 0");c.restore()}',
    },
    {
      op: 'program',
      layer: 'follow',
      create: '跟随',
      inputs: { input: { layer: 'rail', point: 'track' } },
      code: 'function draw(c,f){let path=c.curve("input"),m=c.transformOf("input"),pt=path.at(.5);c.point("middle",...pt);c.point("xaxis",...m.apply(10,0));c.mark("pose",[...path.tangent(.7),c.camera.x,c.camera.zoom,c.mouth("甲")]);c.circle(...pt,5,"#ee7700")}',
    },
    { op: 'camera', frame: 0, x: 200, y: 144, zoom: 100, ease: 'linear' },
    { op: 'camera', frame: 8, x: 280, y: 144, zoom: 120 },
  ])
  const prog = async (f) => (await query('programs', '--layers', 'follow', '--full', '--time', f))[0]
  let result = await prog(4)
  const near = (a, b) => assert(Math.abs(a - b) < 1e-4, a + ' != ' + b)
  near(result.anchors.middle.world.x, 24)
  near(result.anchors.middle.world.y, 85)
  near(result.anchors.xaxis.world.y, 50)
  ;[0, 1, 240, 110, 0.7].forEach((n, i) => near(result.stats.pose[i], n))
  assert.equal((await prog(3)).stats.pose[4], 0)
  assert.equal((await query('voices', '--time', 3)).speakers['甲'], 0)
  await edit({ op: 'camera', frame: 8, x: 240 })
  near((await prog(4)).stats.pose[2], 220)
  await edit({ op: 'voice', id: 'speaker', analyze: true })
  assert.equal((await prog(4)).stats.pose[4], 0)
  await assert.rejects(cli('audio', dest('new.wav'), '--track', 'dialogue', '--id', 'voice-a'), /已存在/)
  const swapped = await cli('audio', dest('new.wav'), '--track', 'dialogue', '--id', 'voice-a', '--replace')
  assert.equal(swapped.staleVoices.length, 1)
  assert((await query('audio')).voices[0].stale)
  await edit({ ...voice, closed: [{ from: 2, to: 4 }] })
  assert((await query('voices')).tracks[0].stale)
  await edit({ op: 'voice', id: 'speaker', analyze: true })
  assert(!(await query('voices')).tracks[0].stale)
  assert.equal((await prog(3)).stats.pose[4], 0)
  near((await prog(4)).stats.pose[4], 1)
  await edit({ op: 'timing', mode: 'insert', from: 0, length: 2, lockMusic: false })
  const shifted = await query('voices', '--time', 5)
  assert.equal(shifted.speakers['甲'], 0)
  assert.equal(shifted.tracks[0].from, 2)
  assert.equal(shifted.tracks[0].stale, false)
  assert.deepEqual(shifted.tracks[0].closed, [{ from: 4, to: 6 }])
  await edit({ op: 'timing', mode: 'cut', from: 0, to: 2, lockMusic: false })
  await cli('save', dest('work.lilt'))
  await cli('open', dest('work.lilt'))
  assert.equal((await prog(3)).stats.pose[4], 0)
  near((await prog(4)).stats.pose[4], 1)
  console.log('Paths, local basis, camera interpolation, voice refresh, locked closures, save/reopen passed')
} finally {
  await h.close()
}
