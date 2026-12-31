import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { lab } from './production-harness.mjs'
const h = await lab('panels')
const { cli, edit, query, dest, render } = h
const px = (bytes, x, y) => [...bytes.subarray((y * 384 + x) * 4, (y * 384 + x) * 4 + 4)]
const show = async (time, ...args) => {
  await cli('frame', '--time', time, '--out', dest('view.png'), '--overwrite', ...args)
  if (process.env.LILT_PROOF)
    await fs.copyFile(dest('view.png'), path.join(process.env.LILT_PROOF, 'window-' + time + '.png'))
  return sharp(dest('view.png')).ensureAlpha().raw().toBuffer()
}
const fresh = (w, h) => cli('new', '分窗', '--width', w, '--height', h, '--frames', 16, '--fps', 16)
const orange = [255, 145, 0, 255],
  ink = [10, 49, 75, 255],
  clear = [0, 0, 0, 0],
  paper = [238, 224, 195, 255]
const place = async (spec) => {
  const { revision, documentId } = await cli('status')
  await fs.writeFile(dest('insert.json'), JSON.stringify(spec))
  return cli(
    'edit',
    dest('insert.json'),
    '--source',
    dest('window.lilt'),
    '--document',
    documentId,
    '--revision',
    revision,
  )
}
const base = {
  op: 'panel',
  layer: 'a',
  create: '左窗',
  source: { file: true, film: true, layers: ['runner', 'title'] },
  rect: { x: 0, y: 0, w: 192, h: 144 },
}
const prog = (layer, code) => ({
  op: 'program',
  layer,
  create: layer,
  code: 'function draw(c,f){' + code + '}',
})
try {
  await fresh(192, 144)
  await edit([
    prog('moves', 'c.fillStyle="#ff0000";c.fillRect(0,0,192,144);c.point("p",14+10*f,72)'),
    {
      ...prog('runner', 'c.circle(...c.anchor("a"),10,"#ff9100")'),
      inputs: { a: { layer: 'moves', point: 'p' } },
    },
    { ...prog('title', 'c.text("A",78,128,34,"#0a314b")'), glyphs: { font: 'arial.ttf', text: 'A' } },
    prog('exclude', 'c.mark("DO_NOT_EMBED",1)'),
    { op: 'shot', id: 'one', from: 0, to: 8 },
    { op: 'shot', id: 'two', from: 8, to: 16 },
  ])
  await cli('save', dest('window.lilt'))
  await fresh(384, 144)
  const right = {
    op: 'panel',
    create: '右窗',
    layer: 'b',
    source: { panel: 'a' },
    rect: { x: 192, y: 0, w: 192, h: 144 },
    timeKeys: [
      { frame: 0, source: 10, ease: 'hold' },
      { frame: 4, source: 6 },
      { frame: 8, source: 2 },
    ],
    camera: [
      { frame: 0, x: 106, y: 72 },
      { frame: 8, x: 86, y: 72 },
    ],
    clip: 'M192 0H384V100H192Z',
  }
  await place([
    base,
    right,
    { op: 'shot', id: 'intro', from: 0, to: 8 },
    { op: 'shot', id: 'end', from: 0, to: 8 },
  ])
  assert.equal((await cli('state')).layers.find((l) => l.id === 'a').live.kind, 'panel')
  const summary = await query('panels')
  assert.equal(summary.length, 2)
  assert.equal(summary[0].source.embedded, true)
  assert.equal(summary[0].source.data, undefined)
  const brief = await query('context', '--layers', 'a', '--time', 0)
  const summaryA = brief.layers.find((l) => l.id === 'a').live.panel
  assert.equal(summaryA.source.data, undefined)
  assert.equal(summaryA.source.chars, summary[0].source.chars)
  assert.deepEqual(summary[0].source.layers, ['runner', 'title'])
  assert.deepEqual(px(await show(0), 14, 72), orange)
  assert.deepEqual(px(await show(0), 296, 72), orange)
  const two = await show(2)
  assert.deepEqual(px(two, 301, 72), orange)
  assert.deepEqual(px(two, 34, 72), orange)
  assert.deepEqual(px(two, 280, 120), clear)
  assert.deepEqual(px(two, 32, 12), clear)
  assert.deepEqual(px(await show(6), 251, 72), orange)
  const film = await show(9, '--film')
  assert.deepEqual(px(film, 104, 72), orange)
  assert.deepEqual(px(film, 236, 72), orange)
  assert((await show(1, '--shot', 'end')).equals(film), 'shot preview must retain full-film clock')
  await cli('save', dest('ready.lilt'))
  await cli('open', dest('ready.lilt'))
  assert((await show(9, '--film')).equals(film), 'reopened film did not match original')
  await render('columns.svg', '--film', '--time', 9)
  const svg = await fs.readFile(dest('columns.svg'), 'utf8')
  assert(svg.includes('<clipPath') && !svg.includes('<image'))
  assert.deepEqual(px(await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer(), 104, 72), orange)
  await render('page.html', '--film')
  const html = await fs.readFile(dest('page.html'), 'utf8')
  assert(!html.includes('DO_NOT_EMBED'))
  assert.equal(JSON.parse(html.split('id="scene">')[1].split('</script>')[0]).windowArt.length, 1)
  assert(html.includes('runner'))
  if (process.env.PW_CHROME) {
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME })
    try {
      const page = await browser.newPage({ viewport: { width: 384, height: 144 } })
      await page.route('**/*', (r) => (r.request().url().startsWith('file:') ? r.continue() : r.abort()))
      await page.goto(pathToFileURL(dest('page.html')).href)
      await page.waitForFunction(
        () => typeof window.scene?.pause === 'function' || document.querySelector('output').textContent,
      )
      assert.equal(await page.locator('output').textContent(), '')
      const dots = await page.evaluate(() => {
        const p = window.scene
        p.pause()
        p.seek(9)
        const ctx = document.querySelector('canvas').getContext('2d')
        return [104, 236].map((x) => [...ctx.getImageData(x, 72, 1, 1).data])
      })
      assert.deepEqual(dots, [orange, orange])
      console.log('Offline player: both timed panels reproduced on frame 9')
    } finally {
      await browser.close()
    }
  }
  const movie = await render('two.mp4', '--film', '--jobs', 2, '--gpu', 'cpu')
  assert.deepEqual(movie.cache.encoded, ['intro', 'end'])
  const rgba = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      dest('two.mp4'),
      '-vf',
      'select=eq(n\\,9)',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-',
    ],
    { windowsHide: true },
  )
  for (const x of [104, 236]) assert(px(rgba, x, 72).every((v, i) => Math.abs(v - orange[i]) < 12))
  console.log(
    'Layer dependencies, type, per-camera clips, shared clock, held and reversed source time, SVG, HTML, MP4 passed',
  )
  await assert.rejects(edit({ op: 'panel', layer: 'b', timeKeys: [{ frame: 1, source: 77 }] }), /源帧/)
  await edit({ op: 'panel', layer: 'b', clock: 'action' })
  assert.deepEqual(px(await show(9, '--film'), 299, 72), orange)
  await cli('save', dest('action.lilt'))
  await fresh(384, 144)
  await edit([
    {
      ...prog('front', 'c.fillStyle="#eee0c3";c.fillRect(112,20,160,102);c.text("88",143,106,76,"#0a314b")'),
      glyphs: { font: 'arial.ttf', text: '8' },
    },
    prog(
      'back',
      'c.fillStyle="#0a314b";c.fillRect(112,20,160,102);c.fillStyle="#ff9100";c.fillRect(123,27,138,9)',
    ),
  ])
  const keys = [
    { frame: 0, turn: 1 },
    { frame: 1, turn: 0.75, curl: 0.6 },
    { frame: 2, turn: 0.5 },
    { frame: 3, turn: 0.58, curl: -0.6 },
    { frame: 4, turn: 0 },
    { frame: 6, turn: 0, curl: 1 },
  ]
  await edit({
    op: 'panel',
    layer: 'paper',
    create: '翻面',
    source: { layers: ['front'] },
    back: { layers: ['back'] },
    paper: { anchor: [0.5, 0.5], keys },
  })
  const take = (f) => show(f, '--layer', 'paper')
  assert.deepEqual(px(await take(0), 192, 72), ink)
  assert.deepEqual(px(await take(1), 192, 72), ink)
  assert.deepEqual(px(await take(2), 192, 72), clear)
  assert.deepEqual(px(await take(3), 192, 72), ink)
  const open = await take(4),
    curved = await take(6)
  assert.deepEqual(px(open, 120, 83), paper)
  assert((await show(4, '--layer', 'front')).equals(open), 'unfolded face changed the print')
  assert(!open.equals(curved))
  assert.deepEqual(px(curved, 190, 72), px(open, 190, 72))
  assert.deepEqual(px(curved, 120, 83), paper)
  await cli('save', dest('paper.lilt'))
  await cli('open', dest('paper.lilt'))
  assert(curved.equals(await take(6)), 'reopened curved page changed')
  await assert.rejects(cli('action', '--new', '越界', '--still', '--time', 18), /超出/)
  await cli('action', '--new', '折页定格', '--still', '--time', 6)
  assert(curved.equals(await take(10)), 'frozen action should show the chosen source frame')
  console.log('Grip, isolated reverse, concealed edge, exact open sheet, curved print and round trip passed')
} finally {
  await h.close()
}
