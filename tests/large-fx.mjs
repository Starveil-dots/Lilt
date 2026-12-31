import { lab } from './production-harness.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
const h = await lab('master-fx')
const { dest, edit, render, cli } = h
const w = 3840,
  hgt = 2160
const points = []
for (let x = 832; x < w; x += 832)
  for (let y = 4; y < hgt - 3; y += 37) for (let n = -3; n <= 3; n++) points.push([x + n, y])
for (let y = 832; y < hgt; y += 832)
  for (let x = 3; x < w - 4; x += 53) for (let n = -3; n <= 3; n++) points.push([x, y + n])
async function verify(browser, label) {
  await cli('save', dest(label + '.lilt'))
  const source = JSON.parse(await fs.readFile(dest(label + '.lilt'), 'utf8'))
  const start = performance.now()
  await render(label + '.png', '--aa', 2, '--width', w, '--time', 1)
  const timing = (performance.now() - start) / 1000
  const out = await sharp(dest(label + '.png'))
    .ensureAlpha()
    .raw()
    .toBuffer()
  assert.equal(out.length, w * hgt * 4)
  const page = await browser.newPage()
  try {
    await page.addScriptTag({
      path: process.env.LILT_EXE ? path.join(h.ai, 'lilt-player.js') : path.resolve('generated/lilt-player.js'),
    })
    const reference = await page.evaluate(
      async ({ source, points, w, hgt }) => {
        const player = await Lilt.createPlayer(document.createElement('canvas'), source, { autoplay: false })
        const target = document.createElement('canvas')
        target.width = 2 * w
        target.height = 2 * hgt
        player.draw(target, 1)
        const ctx = target.getContext('2d')
        const data = ctx.getImageData(0, 0, 2 * w, 2 * hgt).data
        player.dispose()
        return points.map(([x, y]) => {
          const sum = [0, 0, 0, 0]
          for (let i = 0; i < 2; i++)
            for (let j = 0; j < 2; j++) {
              const k = (2 * x + i + (2 * y + j) * 2 * w) * 4
              for (let n = 0; n < 4; n++) sum[n] += data[k + n]
            }
          return sum.map((x) => Math.round(x / 4))
        })
      },
      { source, points, w, hgt },
    )
    let bad = 0,
      peak = 0,
      example
    for (const [i, [x, y]] of points.entries())
      for (let j = 0; j < 4; j++) {
        const error = Math.abs(reference[i][j] - out[4 * (w * y + x) + j])
        if (error > peak) {
          peak = error
          example = {
            x,
            y,
            j,
            expected: reference[i],
            received: [...out.subarray(4 * (w * y + x), 4 * (w * y + x) + 4)],
          }
        }
        if (error > 2) bad++
      }
    console.log(label, w, hgt, '2x', timing, 's vs unbroken 7680x4320', points.length, 'edge samples', {
      peak,
      bad,
      example,
    })
    assert.equal(bad, 0)
  } finally {
    await page.close()
  }
}
try {
  await cli('new', '边缘', '--width', 1920, '--height', 1080, '--frames', 2, '--fps', 60)
  await edit([
    {
      op: 'program',
      layer: '图层 1',
      code: 'function draw(c){c.fillStyle="#172236";c.fillRect(0,0,1920,1080);c.fillStyle="#fef1d0";for(let i=0;i<1920;i+=87)c.fillRect(i,0,12,1080);c.fillStyle="#ee4545";for(let i=0;i<1080;i+=45)c.fillRect(0,i,1920,6)}',
    },
    { op: 'effect', type: 'tear', target: 'frame', seed: 123, bandHeight: 17, amplitude: 14, density: 0.9 },
    { op: 'effect', type: 'split', target: 'frame', distance: 4, angle: 41 },
    { op: 'effect', type: 'glow', target: 'frame', radius: 3, strength: 0.4, threshold: 0.7 },
  ])
  const browser = await chromium.launch({
    executablePath: process.env.PW_CHROME,
    headless: true,
    args: ['--enable-gpu', '--force_high_performance_gpu'],
  })
  try {
    await verify(browser, 'finite')
    await edit({ op: 'effect', type: 'zoom', target: 'frame', strength: 0.06, samples: 6, center: [770, 480] })
    await verify(browser, 'radial')
  } finally {
    await browser.close()
  }
} finally {
  await h.close()
}
