import { session } from './harness.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { execFileSync } from 'node:child_process'
const h = await session('screen-fx', 1320, 812)
const { page, cli, ready } = h
const file = (v) => path.join(h.profile, v)
const read = async (p) => JSON.parse(await fs.readFile(file(p), 'utf8'))
const save = async (p) => {
  await cli('save', file(p), '--overwrite')
  return read(p)
}
async function edit(data) {
  const s = await cli('status')
  await fs.writeFile(file('ops.json'), JSON.stringify(data))
  return cli('edit', file('ops.json'), '--revision', String(s.revision), '--document', s.documentId)
}
const frame = async (n, ...args) => {
  await cli('frame', '--time', String(n), '--out', file('frame.png'), '--overwrite', ...args)
  return sharp(file('frame.png')).ensureAlpha().raw().toBuffer()
}
const render = async (name, ...args) => cli('render', '--out', file(name), '--overwrite', ...args.map(String))
const px = (b, x, y, w = 320) => [...b.subarray((x + y * w) * 4, (x + y * w) * 4 + 4)]
const diff = (a, b) => {
  assert.equal(a.length, b.length)
  let max = 0,
    total = 0,
    changed = 0
  for (let i = 0; i < a.length; i++) {
    const n = Math.abs(a[i] - b[i])
    total += n
    if (n > 2) changed++
    max = Math.max(n, max)
  }
  return { max, mean: total / a.length, changed }
}
const actor = {
  op: 'program',
  create: '运动',
  layer: 'obj',
  code: 'function draw(c){c.fillStyle="#ffffff";c.fillRect(66,42,18,12);c.fillStyle="#ff9911";c.fillRect(214,92,32,34)}',
}
const base = {
  op: 'program',
  layer: '图层 1',
  code: 'function draw(c){c.fillStyle="#0b1223";c.fillRect(0,0,320,180);c.fillStyle="#5577aa";for(let x=4;x<320;x+=20)c.fillRect(x,0,3,135)}',
}
const add = (type, options = {}, frame = true) => ({
  op: 'effect',
  id: type,
  type,
  from: 20,
  to: 40,
  ...(frame ? { target: 'frame' } : { layers: ['obj'] }),
  ...options,
})
try {
  await ready()
  page.setDefaultTimeout(6000)
  await page.evaluate(() => {
    window.fxCalls = 0
    const draw = WebGL2RenderingContext.prototype.drawArrays
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      window.fxCalls++
      return draw.apply(this, args)
    }
  })
  await cli('new', '通道', '--width', '320', '--height', '180', '--fps', '30', '--frames', '60')
  await edit([
    base,
    actor,
    { op: 'beats', beats: [0, 0.5, 1, 1.5, 2] },
    ...[0, 1, 2].map((i) => ({ op: 'shot', name: '段' + i, id: 'q' + i, from: i * 20, to: (i + 1) * 20 })),
  ])
  await render('raw.mp4', '--film')
  const plain = await frame(30)
  await edit(add('split', { distance: 6, angle: 0 }))
  const shift = await frame(30)
  assert(!shift.equals(plain))
  assert(plain.equals(await frame(19)))
  console.log('Split test', px(plain, 86, 49), px(shift, 86, 49))
  assert(px(shift, 86, 49)[0] > 230)
  const stats = await cli('render', '--film', '--plan')
  assert.deepEqual(stats.plan.encoded, ['q1'])
  assert(stats.plan.segments[1].reasons.includes('composition'))
  await edit([
    { op: 'effect', id: 'split', distance: 2, frame: 20 },
    { op: 'effect', id: 'split', distance: 10, frame: { beat: 2 } },
    add('tear', { seed: 77, amplitude: 14, density: 0.75, bandHeight: 4 }),
    add('glow', { radius: 9, strength: 0.8, threshold: 0.35 }, false),
  ])
  const g = await frame(31)
  assert(!g.equals(shift))
  assert(g.equals(await frame(31)))
  assert(g.equals(await frame(31, '--film')))
  await edit(add('zoom', { strength: 0.08, center: [145, 85], samples: 10 }))
  const z = await frame(31)
  assert(!z.equals(g))
  assert(z.equals(await frame(31)))
  await render('fx.png', '--time', 31)
  const png = await sharp(file('fx.png')).ensureAlpha().raw().toBuffer()
  console.log('PNG', diff(z, png), 'GPU draws', await page.evaluate(() => window.fxCalls))
  assert(diff(z, png).max <= 2)
  await fs.copyFile(file('fx.png'), path.join(h.out, 'fx.png'))
  const hot = await render('updated.mp4', '--film')
  assert.deepEqual(hot.cache.encoded, ['q1'])
  await edit({ op: 'effect', id: 'tear', seed: 78 })
  assert(!(await frame(31)).equals(z))
  const newPlan = await cli('render', '--plan', '--film')
  assert.deepEqual(newPlan.plan.encoded, ['q1'])
  await edit({ op: 'effect', id: 'tear', seed: 77 })
  assert(z.equals(await frame(31)))
  const cropped = await frame(31, '--region', '59,30,96,72', '--max', '96')
  for (let y = 0; y < 72; y++) {
    const offset = ((30 + y) * 320 + 59) * 4
    assert.equal(diff(z.subarray(offset, offset + 384), cropped.subarray(y * 384, (y + 1) * 384)).max, 0)
  }
  await edit({ op: 'beats', index: 2, seconds: 1.1 })
  const effect = (await cli('query', 'effects')).data.find((q) => q.id === 'split')
  assert.equal(effect.parameters.distance.keys[1].t, 33)
  await edit({ op: 'beats', index: 2, seconds: 1 })
  await edit({
    op: 'subtitle',
    language: 'en',
    font: 'arial.ttf',
    size: 32,
    items: [{ text: 'HEY', from: 0.1, to: 1.8, y: 169 }],
  })
  const text = await frame(31, '--language', 'en')
  const noText = await frame(31, '--language', 'none')
  assert(!text.equals(noText))
  const withFx = await save('effects.lilt')
  const t0 = await render('play.mov', '--time', 31, '--from', 31, '--to', 32, '--gpu', 'gpu', '--depth', 8)
  const t1 = await render('soft.mov', '--time', 31, '--from', 31, '--to', 32, '--gpu', 'cpu', '--depth', 8)
  const decode = (n) =>
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', file(n + '.mov'), '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'],
      { windowsHide: true },
    )
  const cross = diff(decode('play'), decode('soft'))
  console.log('GPU/CPU', t0.video.canvas, t1.video.canvas, cross)
  assert(cross.mean < 1.8)
  await cli('open', file('effects.lilt'))
  assert(text.equals(await frame(31, '--language', 'en')))
  await edit(withFx.production.effects.map((e) => ({ op: 'effect', id: e.id, remove: true })))
  const normalTitle = await frame(31, '--language', 'en')
  const noTitle = await frame(31, '--language', 'none')
  let white = 0
  for (let i = 0; i < normalTitle.length; i += 4)
    if (normalTitle[i] === 255 && normalTitle[i + 1] === 255 && normalTitle[i + 2] === 255 && noTitle[i] < 80) {
      white++
      assert.equal(text[i], 255)
      assert.equal(text[i + 1], 255)
      assert.equal(text[i + 2], 255)
    }
  assert(white > 100)
  console.log('Per-segment invalidation, seeded replay, cue retiming, untouched caption pixels', white)
  await save('bare.lilt')
  await cli('new', '模糊', '--width', '320', '--height', '180', '--fps', '30', '--frames', '60')
  await edit([
    actor,
    { op: 'key', layer: 'obj', channel: 'x', frame: 0, value: 0, ease: 'linear' },
    { op: 'key', layer: 'obj', channel: 'x', frame: 10, value: 150, ease: 'hold' },
    { op: 'key', layer: 'obj', channel: 'x', frame: 20, value: 0, ease: 'hold' },
    { op: 'shot', id: 'one', from: 0, to: 15 },
    { op: 'shot', id: 'two', from: 7, to: 27 },
  ])
  const pref = await frame(5),
    still = await frame(14),
    hold = await frame(20),
    cut = await frame(15, '--film')
  await edit({ op: 'effect', id: 'shutter', type: 'motion', layers: ['obj'], shutter: 180, samples: 8 })
  const trail = await frame(5)
  assert(!trail.equals(pref))
  assert(px(trail, 136, 47)[3] > 0)
  assert(hold.equals(await frame(20)))
  assert(still.equals(await frame(14)))
  assert(cut.equals(await frame(15, '--film')))
  await edit({ op: 'camera', frame: 31, x: 160, y: 90, ease: 'linear' })
  await edit({ op: 'camera', frame: 41, x: 30, y: 90 })
  const camera = await frame(34)
  await edit({ op: 'effect', id: 'shutter', remove: true })
  assert(!(await frame(34)).equals(camera))
  console.log('Moving subject + lens; hold, static pose, and clean first frame after cut OK')
  assert(!h.messages.some((m) => m.includes('Error')))
} finally {
  await h.close()
}
