import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import assert from 'node:assert/strict'
import { lab } from './production-harness.mjs'
const repeats = Number(process.env.LILT_STAMP_RUNS || 1)
const h = await lab('sprite-run')
const { cli, edit, dest, render, query } = h
const track = (base, rate = 0) => ({
  base,
  keys: rate
    ? [
        { t: 0, v: base, ease: 'linear' },
        { t: 59, v: base + rate * 59, ease: 'linear' },
      ]
    : [],
})
const picture = async (color) =>
  'data:image/png;base64,' +
  (
    await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><path fill="' +
          color +
          '" d="M14 66Q4 13 86 10Q95 90 14 66Z"/><path fill="white" d="M26 36L64 20 48 47Z"/><circle cx="48" cy="48" r="7" fill="#654290"/></svg>',
      ),
    )
      .png()
      .toBuffer()
  ).toString('base64')
const write = async (file, p) => {
  await fs.writeFile(dest(file), JSON.stringify(p))
  return dest(file)
}
const read = async (name) => JSON.parse(await fs.readFile(dest(name), 'utf8'))
const frame = async (name, n, ...args) => {
  await cli('frame', '--out', dest(name + '.png'), '--time', n, '--max', 1920, '--overwrite', ...args)
  return sharp(dest(name + '.png'))
    .ensureAlpha()
    .raw()
    .toBuffer()
}
const data = (x) => Buffer.byteLength(JSON.stringify(x))
const save = async (name) => {
  await cli('save', dest(name), '--overwrite')
  return read(name)
}
try {
  await cli('new', '花瓣', '--width', 1920, '--height', 1080, '--frames', 60, '--fps', 60)
  const raw = await save('base.lilt')
  raw.background = '#14263d'
  raw.assets = { leaf: await picture('#ef7583') }
  const photo = {
    ...raw.layers[0],
    name: '源',
    id: 'leaf',
    pivotX: 0,
    pivotY: 0,
    image: { asset: 'leaf', x: -48, y: -48, w: 96, h: 96, cols: 1, rows: 1 },
    visible: false,
  }
  const layers = (count) =>
    Array.from({ length: count }, (_, i) => {
      const a = i * 2.4
      return {
        ...photo,
        name: 'L' + i,
        id: 'l' + i,
        visible: true,
        x: track(960, 8 * Math.cos(a)),
        y: track(540, 8 * Math.sin(a)),
        scaleX: track(60),
        scaleY: track(60),
        rotation: track((180 * i) / Math.PI, 18 / Math.PI),
      }
    })
  const source = { ...raw, layers: [photo] }
  const program = {
    op: 'program',
    layer: 'burst',
    images: { leaf: { layer: 'leaf' } },
    create: '发射',
    params: { count: 200, speed: 8 },
    code: 'function draw(c,f,p){ for(let i=0;i<p.count;i++){const a=i*2.4;c.sprite("leaf",960+Math.cos(a)*f*p.speed,540+Math.sin(a)*f*p.speed,{scale:0.6,rotation:i+f*.1})}}',
  }
  await cli('open', await write('source.lilt', source))
  await edit(program)
  const snapshot = await save('sprite.lilt')
  const tiles = await write('sheets.lilt', { ...raw, layers: layers(200) })
  const result = await cli('compare', tiles, 'current', '--tolerance', 2, '--out', dest('check.json'))
  assert.equal(result.changed, 0)
  console.log('All 60 frames vs. 200 layers', result)
  const center = await cli('hit', '--time', 0, '--x', 960, '--y', 540, '--limit', 2)
  assert.equal(center.hits[0].sprite.name, 'leaf')
  assert.equal(center.hits[0].order, 200)
  const sample = await frame('sample', 27)
  snapshot.layers = snapshot.layers.filter((l) => l.id !== 'leaf')
  await cli('open', await write('detached.lilt', snapshot))
  assert((await frame('reopen', 27)).equals(sample))
  const archived = await save('archived.lilt')
  assert(archived.assets.leaf)
  await cli('library', 'publish', '--id', 'stamps', '--kind', 'shot')
  await cli('new', '总片', '--width', 1920, '--height', 1080, '--frames', 60, '--fps', 60)
  const status = await cli('status')
  await cli('library', 'shot', '--id', 'stamps', '--document', status.documentId, '--revision', status.revision)
  assert((await frame('shot', 27, '--film')).equals(sample))
  await cli('save', dest('embedded.lilt'), '--embed')
  await cli('save', dest('linked.lilt'))
  await cli('open', dest('embedded.lilt'))
  assert((await frame('packed', 27, '--film')).equals(sample))
  await cli('open', dest('archived.lilt'))
  await render('sample.svg', '--time', 27)
  assert((await fs.readFile(dest('sample.svg'), 'utf8')).includes('data:image/png;base64'))
  await render('source.html')
  if (process.env.PW_CHROME) {
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({
      executablePath: process.env.PW_CHROME,
      headless: true,
      args: ['--enable-gpu', '--force_high_performance_gpu'],
    })
    try {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
      await page.goto(pathToFileURL(dest('source.html')).href)
      await page.waitForFunction(
        () => typeof window.scene?.pause === 'function' || document.querySelector('output').textContent,
      )
      assert.equal(await page.locator('output').textContent(), '')
      const png = await page.evaluate(() => {
        window.scene.pause()
        window.scene.seek(27)
        return document.querySelector('canvas').toDataURL()
      })
      const raw = await sharp(Buffer.from(png.split(',')[1], 'base64'))
        .ensureAlpha()
        .raw()
        .toBuffer()
      const dist = diff(raw, sample)
      console.log('Player', dist)
      assert(dist.max <= 2)
    } finally {
      await browser.close()
    }
  }
  const firstRender = await render('old.mp4', '--from', 0, '--to', 3)
  assert.equal(firstRender.cache.encoded.length, 1)
  await cli('open', await write('renewed.lilt', { ...archived, assets: { leaf: await picture('#00cd98') } }))
  const plan = await cli('render', '--plan', '--from', 0, '--to', 3)
  assert.equal(plan.plan.encodeFrames, 3)
  assert(plan.plan.segments[0].reasons.includes('dependency'))
  const fresh = await render('new.mp4', '--from', 0, '--to', 3)
  assert.equal(fresh.cache.encoded.length, 1)
  assert(!(await frame('new', 27)).equals(sample))
  console.log('Detached image, immutable shots, embedded reopen, SVG and content invalidation passed')
  const sheet = await write('count.lilt', { ...raw, layers: layers(1000) })
  await cli('open', dest('archived.lilt'))
  await edit({ op: 'program', layer: 'burst', params: { count: 1000 } })
  await save('dense.lilt')
  const rows = []
  for (let n = 0; n < repeats; n++)
    for (const name of n % 2 === 0 ? ['count', 'dense'] : ['dense', 'count']) {
      await cli('open', dest(name + '.lilt'))
      const length = data(await cli('state'))
      const r = await render(name + '.mp4', '--fresh', '--jobs', 1)
      assert.equal(r.frames, 60)
      assert.equal(r.width, 1920)
      assert.equal(r.height, 1080)
      const { seconds, stages } = r.video
      rows.push({
        name,
        seconds,
        ...stages,
        drawing: stages.preflight + stages.paintEncode,
        state: length,
        draws: r.cache.localPrograms?.[0]?.calls,
        vm: r.cache.localPrograms?.[0]?.avgMs,
        bytes: r.cache.localPrograms?.[0]?.maxBytes,
        encoder: r.video.encoder,
      })
      console.log(JSON.stringify(rows.at(-1)))
    }
  const median = (values) => values.sort((a, b) => a - b)[values.length >> 1]
  const reading = (name, key) => median(rows.filter((r) => r.name === name).map((r) => r[key]))
  const ratios = ['paintEncode', 'drawing', 'seconds'].map(
    (key) => reading('dense', key) / reading('count', key),
  )
  console.log('Ratio sprite / layers (draw+encode, with VM preflight, total)', ratios)
  assert(ratios[0] <= 2 && ratios[1] <= 2)
} finally {
  await h.close()
}
function diff(a, b) {
  assert.equal(a.length, b.length)
  let max = 0,
    count = 0
  for (let i = 0; i < a.length; i++) {
    let n = Math.abs(a[i] - b[i])
    if (n > max) max = n
    if (n > 2) count++
  }
  return { max, count }
}
