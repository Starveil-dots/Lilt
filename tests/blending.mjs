import { lab } from './production-harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import sharp from 'sharp'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
const h = await lab('blend-stamp'),
  { edit, cli, dest, render } = h
const W = 240,
  H = 128
const pixel = (data, x, y) => [...data.subarray((y * W + x) * 4, (y * W + x + 1) * 4)]
const program = (id, code) => ({
  op: 'program',
  layer: id,
  create: id,
  code: 'function draw(c,f){' + code + '}',
})
const png = async (source) => sharp(source).ensureAlpha().raw().toBuffer()
const frame = async (t, ...rest) => {
  await cli('frame', '--time', t, '--out', dest('frame.png'), '--overwrite', ...rest)
  return png(dest('frame.png'))
}
const save = async (name) => {
  await cli('save', dest(name))
  return JSON.parse(await fs.readFile(dest(name), 'utf8'))
}
try {
  await cli('new', '混色', '--width', W, '--height', H, '--frames', 12, '--fps', 24)
  const raw = await save('empty.lilt')
  const circle = (x) => 'c.circle(' + x + ',64,43,"rgba(255,255,255,0.38)")'
  await edit([
    program('bg', 'c.fillRect(0,0,240,128)'),
    program('stamp', circle(96) + ';c.globalCompositeOperation="lighter";' + circle(146)),
  ])
  const withPen = await frame(3)
  assert.deepEqual(pixel(withPen, 122, 64), [194, 194, 194, 255])
  await save('pen.lilt')
  await render('pen.png', '--time', 3)
  const result = await png(dest('pen.png'))
  let max = 0,
    bad = 0
  for (let i = 0; i < result.length; i++) {
    const d = Math.abs(result[i] - withPen[i])
    max = Math.max(max, d)
    if (d) bad++
  }
  console.log('PNG vs preview', { max, bad }, pixel(result, 122, 64))
  assert.deepEqual(pixel(result, 122, 64), pixel(withPen, 122, 64))
  assert(max <= 1)
  await render('pen.mp4')
  const output = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', dest('pen.mp4'), '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'],
    { windowsHide: true },
  )
  assert(Math.abs(pixel(output, 122, 64)[0] - 194) < 5)
  await render('pen.html')
  const browser = await chromium.launch({
    executablePath: process.env.PW_CHROME,
    headless: true,
    args: ['--enable-gpu', '--force_high_performance_gpu'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } })
    await page.goto(pathToFileURL(dest('pen.html')).href)
    await page.waitForFunction(
      () => typeof window.scene?.pause === 'function' || document.querySelector('output').textContent,
    )
    const img = await page.evaluate(() => {
      window.scene.pause()
      window.scene.seek(3)
      return document.querySelector('canvas').toDataURL()
    })
    assert((await png(Buffer.from(img.split(',')[1], 'base64'))).equals(withPen))
  } finally {
    await browser.close()
  }
  await edit([
    { op: 'program', layer: 'stamp', code: 'function draw(c){' + circle(96) + '}' },
    program('second', circle(146)),
  ])
  const two = await save('two.lilt')
  two.layers.at(-1).blend = 'lighter'
  await fs.writeFile(dest('layers.lilt'), JSON.stringify(two))
  await cli('open', dest('layers.lilt'))
  const physical = await frame(3)
  assert.deepEqual(pixel(withPen, 122, 64), pixel(physical, 122, 64))
  console.log(
    'Lighter overlap',
    pixel(physical, 122, 64),
    'PNG and player centre exact, encoded centre',
    pixel(output, 122, 64),
  )
  const strip = await sharp(
    Buffer.from(
      '<svg width="40" height="20" xmlns="http://www.w3.org/2000/svg"><path d="M0 0H20V20H0Z" fill="#ff0000"/><path d="M20 0H40V20H20Z" fill="#00ff00"/></svg>',
    ),
  )
    .png()
    .toBuffer()
  raw.layers[0].id = 'asset'
  raw.layers[0].visible = false
  raw.layers[0].image = { asset: 'tex', x: 0, y: 0, w: 20, h: 20, cols: 2, rows: 1 }
  raw.assets = { tex: 'data:image/png;base64,' + strip.toString('base64') }
  await fs.writeFile(dest('board.lilt'), JSON.stringify(raw))
  await cli('open', dest('board.lilt'))
  const paint =
    'c.fillStyle="#00f";c.fillRect(70,40,90,40);c.save();c.translate(90,60);c.beginPath();c.rect(-14,-13,18,24);c.clip();c.part("upper",()=>c.sprite("tag",0,0,{tile:1,flip:true,scale:1.1}));c.restore();c.fillStyle="#f0f";c.fillRect(88,57,3,6);c.sprite("tag",180,60,{motion:[40,0]})'
  await edit({ ...program('ink', paint), images: { tag: { layer: 'asset' } } })
  const cut = await frame(0),
    img = await frame(1)
  assert.deepEqual(pixel(img, 85, 60), [0, 255, 0, 255])
  assert.deepEqual(pixel(img, 95, 60), [0, 0, 255, 255])
  assert.deepEqual(pixel(img, 89, 60), [255, 0, 255, 255])
  assert.equal(pixel(cut, 162, 60)[3], 0)
  assert(pixel(img, 162, 60)[3] > 0)
  const hit = await cli('hit', '--x', 85, '--y', 60, '--time', 2)
  assert.equal(hit.hits[0].part, 'upper')
  assert.deepEqual(hit.hits[0].sprite, { name: 'tag', tile: 1 })
  const reveal = await frame(1, '--layer', 'ink', '--part', 'upper', '--preview', 'hide')
  assert.deepEqual(pixel(reveal, 85, 60), [0, 0, 255, 255])
  await assert.rejects(
    edit({ op: 'program', layer: 'ink', code: 'function draw(c){c.drawImage("tag",0,0)}' }),
    /c\.sprite/,
  )
  await assert.rejects(
    edit({ op: 'program', layer: 'ink', code: 'function draw(c){c.sprite("tag",0,0,{tile:3})}' }),
    /超界/,
  )
  console.log('Clip, part, paint order, tile, first frame, velocity, hit preview and input errors passed')
} finally {
  await h.close()
}
