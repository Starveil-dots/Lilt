import { lab } from './production-harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import sharp from 'sharp'
import { execFileSync } from 'node:child_process'
const h = await lab('quad')
const { cli, edit, render, dest } = h
async function image(t, name) {
  const file = dest(name + '.png')
  await cli('frame', '--out', file, '--layer', 'plane', '--time', t, '--overwrite')
  if (process.env.LILT_PROOF) await fs.copyFile(file, process.env.LILT_PROOF + '/' + name + '.png')
  return sharp(file).ensureAlpha().raw().toBuffer()
}
function fit(raw) {
  const traces = Array.from({ length: 5 }, () => [])
  for (let y = 33; y <= 132; y++) {
    let n = 0,
      tot = 0,
      sum = 0
    for (let x = 0; x < 320; x++) {
      const i = (y * 320 + x) * 4
      const dx = raw[i] - raw[i + 1]
      if (dx > 35 && raw[i + 3] > 150) {
        tot += dx
        sum += dx * (x + 0.5)
      } else if (tot) {
        traces[n++].push([y + 0.5, sum / tot])
        sum = 0
        tot = 0
      }
    }
    assert.equal(n, 5, 'expected five grid columns at ' + y)
  }
  const err = traces.map((rows) => {
    const mean = (f) => rows.reduce((v, t) => v + f(t), 0) / rows.length
    const x = mean((p) => p[0]),
      y = mean((p) => p[1])
    const m = mean(([a, b]) => (a - x) * (b - y)) / mean(([a]) => (a - x) ** 2)
    return Math.max(...rows.map(([a, b]) => Math.abs(b - y - m * (a - x))))
  })
  console.log('Maximum projective line residual px', Math.max(...err))
  assert(Math.max(...err) < 1)
}
try {
  await cli('new', '透视', '--width', 320, '--height', 180, '--fps', 24, '--frames', 24)
  await edit({
    op: 'program',
    layer: 'sheet',
    create: '网格',
    code: 'function draw(c){c.fillStyle="#14233a";c.fillRect(0,0,320,180);c.fillStyle="#39869b";for(let y=15;y<180;y+=30)c.fillRect(0,y,320,2);c.fillStyle="#ff7851";for(let x=32;x<320;x+=64)c.fillRect(x-2,0,4,180)}',
  })
  await edit({ op: 'panel', layer: 'plane', create: '平面', source: { layers: ['sheet'] } })
  const rect = await image(0, 'plain')
  const box = [
    [0, 0],
    [320, 0],
    [320, 180],
    [0, 180],
  ]
  const points = [
    [75, 25],
    [270, 15],
    [300, 165],
    [15, 145],
  ]
  const patch = (quad) => edit({ op: 'panel', layer: 'plane', quad })
  await patch(box)
  assert(rect.equals(await image(0, 'identity')))
  await assert.rejects(patch([box[0], box[2], box[1], box[3]]), /交叉/)
  await patch([
    { frame: 0, points: box },
    { frame: 12, points },
    { frame: 23, points: box },
  ])
  assert(rect.equals(await image(0, 'start')))
  assert(rect.equals(await image(23, 'end')))
  const at = await image(12, 'projected')
  assert(!rect.equals(at))
  fit(at)
  fit(await image(6, 'mid'))
  await cli('save', dest('view.lilt'))
  const view = JSON.parse(await fs.readFile(dest('view.lilt'), 'utf8'))
  view.layers.find((l) => l.id === 'sheet').visible = false
  await fs.writeFile(dest('solo.lilt'), JSON.stringify(view))
  await cli('open', dest('solo.lilt'))
  assert(at.equals(await image(12, 'reopen')))
  for (const gpu of ['gpu', 'cpu']) {
    await render(gpu + '.mov', '--from', 12, '--to', 13, '--gpu', gpu, '--depth', 8, '--fresh')
    const rgba = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', dest(gpu + '.mov'), '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'],
      { windowsHide: true },
    )
    fit(rgba)
  }
  await patch(null)
  assert(rect.equals(await image(12, 'cleared')))
  console.log(
    'Projective grid straight, inverse sampling, identity, animated corners, GPU/CPU and reopen passed',
  )
} finally {
  await h.close()
}
