import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { lab } from './production-harness.mjs'
const run = promisify(execFile)
const h = await lab('media-plate')
const { cli, dest, edit, query, render } = h
const [w, hgt] = [320, 180]
const frames = dest('numbered')
const src = (i) => path.join(frames, String(i).padStart(4, '0') + '.png')
const shot = (d, i) => dest(d + '/frame_' + String(i).padStart(6, '0') + '.png')
const picture = async (i, k = i) => {
  const data = Buffer.alloc(w * hgt * 4)
  for (let y = 0; y < hgt; y++)
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      data[p] = k
      data[p + 1] = 255 - k
      data[p + 2] = y > 24 && k & (1 << (x >> 4)) ? 255 : 100
      data[p + 3] = x >= w - 8 ? 0 : x >= w - 16 ? 128 : 255
    }
  await sharp(data, { raw: { width: w, height: hgt, channels: 4 } })
    .png()
    .toFile(src(i))
}
const read = async (f) => {
  const pixels = await sharp(f).ensureAlpha().raw().toBuffer()
  return [pixels[0], pixels[1], pixels[(w - 10) * 4 + 3], pixels[(w - 1) * 4 + 3]]
}
const sample = async (i, layer = 'plate') => {
  await cli('frame', '--time', i, '--layer', layer, '--out', dest('frame.png'), '--overwrite')
  return read(dest('frame.png'))
}
const check = (tuple, i) => assert.deepEqual(tuple, [i, 255 - i, 128, 0])
const put = async (file, layer, ...opts) => {
  const { documentId, revision } = await cli('status')
  return cli(
    'media',
    file,
    '--layer',
    layer,
    '--create',
    layer,
    '--document',
    documentId,
    '--revision',
    revision,
    ...opts,
  )
}
try {
  await fs.mkdir(frames)
  for (let i = 0; i < 120; i++) await picture(i)
  await cli('new', '合成', '--width', w, '--height', hgt, '--fps', 60, '--frames', 1)
  await put(frames, 'plate', '--fps', 30, '--extend')
  assert.equal((await query('media', '--time', 239))[0].sourceFrame, 119)
  check(await sample(14), 7)
  await cli('sequence', '--out', dest('half'), '--fps', 30)
  await cli('sequence', '--out', dest('full'))
  for (const [dir, n] of [
    ['full', 240],
    ['half', 120],
  ]) {
    assert.equal((await fs.readdir(dest(dir))).length, n)
    for (let i = 0; i < n; i++) check(await read(shot(dir, i)), Math.floor((i * 120) / n))
  }
  console.log('120 numbered PNGs at source rate and doubled rate including alpha match every frame')
  await edit([
    { op: 'shot', id: 'in', from: 0, to: 120 },
    { op: 'shot', id: 'out', from: 120, to: 240 },
  ])
  const a = await render('film.mp4', '--film', '--jobs', 2)
  assert.equal(a.cache.encoded.length, 2)
  const before = await cli('render', '--film', '--plan', '--jobs', 2)
  assert.deepEqual(before.plan.encoded, [])
  await picture(92, 150)
  const plan = (await cli('render', '--film', '--plan', '--jobs', 2)).plan
  assert.deepEqual(plan.encoded, ['out'])
  console.log('Source frame change', plan.segments[1].reasons)
  const b = await render('changed.mp4', '--film', '--jobs', 2)
  assert.deepEqual(b.cache.encoded, ['out'])
  check(await sample(184), 150)
  await picture(92)
  const small = await cli('save', '--out', dest('link.lilt'))
  assert(small.bytes < 20000 && small.media.linked === 1)
  assert.equal(JSON.parse(await fs.readFile(dest('link.lilt'), 'utf8')).version, 5)
  await assert.rejects(render('bad.html'), /内嵌/)
  const embedded = await cli('save', '--out', dest('offline.lilt'), '--embed')
  assert(embedded.media.embeddedFrames === 120 && embedded.media.embeddedBytes > 20000)
  assert(!(await fs.readFile(dest('offline.lilt'), 'utf8')).includes('numbered'))
  await render('plain.html', '--embed')
  assert(!(await fs.readFile(dest('plain.html'), 'utf8')).includes('numbered'))
  await fs.rename(src(2), dest('missing.png'))
  await assert.rejects(sample(4), /素材|找不到|序列/)
  await assert.rejects(render('missing.mp4', '--film'), /素材|找不到|序列/)
  await cli('open', dest('offline.lilt'))
  check(await sample(4), 2)
  await render('offline.mp4', '--jobs', 2, '--film')
  const scene = JSON.parse(await fs.readFile(dest('offline.lilt'), 'utf8'))
  const framesById = scene.layers.find((l) => l.id === 'plate').live.media.source.images
  framesById[9] = framesById[11]
  await fs.writeFile(dest('retake.lilt'), JSON.stringify(scene))
  await cli('open', dest('retake.lilt'))
  assert.deepEqual((await cli('render', '--plan', '--jobs', 2, '--film')).plan.encoded, ['in'])
  check(await sample(18), 11)
  console.log('Missing frames block exports, portable file independent:', small.bytes, embedded.bytes)
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME })
  try {
    const page = await browser.newPage()
    await page.goto(pathToFileURL(dest('plain.html')).href)
    await page.waitForFunction(
      () => typeof window.scene?.pause === 'function' || document.querySelector('output').textContent,
    )
    assert.equal(await page.locator('output').textContent(), '')
    const ids = await page.evaluate(() => {
      window.scene.pause()
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 180
      return [239, 20, 4, 99].map((n) => {
        window.scene.draw(canvas, n, { layers: ['plate'], background: null })
        const d = canvas.getContext('2d').getImageData(0, 0, 320, 1).data
        return [d[0], d[1], d[1243], d[1279]]
      })
    })
    for (const [i, k] of [119, 10, 2, 49].entries()) check(ids[i], k)
  } finally {
    await browser.close()
  }
  await fs.rename(dest('missing.png'), src(2))
  await cli('open', dest('link.lilt'))
  await edit({ op: 'media', layer: 'plate', start: 10, offset: 3, speed: 1.5, to: 200, holdLast: true })
  check(await sample(46), 30)
  check(await sample(190), 119)
  assert.deepEqual(await sample(9), [0, 0, 0, 0])
  assert.deepEqual(await sample(200), [0, 0, 0, 0])
  await edit({ op: 'media', layer: 'plate', freeze: 70 })
  check(await sample(46), 70)
  await edit({
    op: 'media',
    layer: 'plate',
    speed: 1,
    offset: 0,
    freeze: null,
    timeKeys: [
      { frame: 10, source: 80 },
      { frame: 30, source: 20 },
    ],
  })
  check(await sample(20), 50)
  await put(frames, 'copy', '--fps', 60)
  check(await sample(23, 'copy'), 23)
  check(await sample(20), 50)
  console.log(
    'Offline player, variable speed, start, end, freeze, time keys and two rates on one directory passed',
  )
  const video = dest('alpha.mov')
  await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-framerate',
      '30',
      '-i',
      path.join(frames, '%04d.png'),
      '-c:v',
      'png',
      '-pix_fmt',
      'rgba',
      video,
    ],
    { windowsHide: true },
  )
  await put(video, 'video')
  for (const i of [0, 1, 47, 86, 87, 82, 239, 41, 123, 124, 126, 16])
    check(await sample(i, 'video'), Math.floor(i / 2))
  await edit([
    { op: 'media', layer: 'plate', remove: true },
    { op: 'media', layer: 'copy', remove: true },
  ])
  await cli('sequence', '--out', dest('mov'), '--fps', 30)
  for (let i = 0; i < 120; i++) check(await read(shot('mov', i)), i)
  await cli('save', '--embed', '--out', dest('video.lilt'))
  await cli('save', '--out', dest('video-ref.lilt'))
  await cli('open', dest('video.lilt'))
  check(await sample(38, 'video'), 19)
  console.log('Transparent MOV: random access, sequential, embedded match')
} finally {
  await h.close()
}
