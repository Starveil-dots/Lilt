import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { lab } from './production-harness.mjs'
const h = await lab('plane-host')
const { cli, edit, render, query, dest } = h
const { readTrails } = await import('tsx/esm/api').then((m) =>
  m.tsImport('../src/core/production/trail-table.ts', import.meta.url),
)
const program = (layer, code, settings) => ({ op: 'program', layer, code, create: layer, ...settings })
try {
  await cli('new', '前后景', '--width', 320, '--height', 180, '--frames', 60, '--fps', 60)
  await edit([
    { op: 'beats', beats: [0, 0.25, 0.5, 0.75, 1, 1.25], offset: 3 },
    program('sky', 'function draw(c){ c.fillStyle="#112244";c.fillRect(0,0,320,180) }'),
    { op: 'module', id: 'clock', code: 'let x=99' },
    program('hand', 'function draw(c){++x;c.point("手",x,50);c.fillStyle="#ffaa11";c.fillRect(x,50,27,33)}', {
      sequence: true,
      modules: ['clock'],
    }),
    program('spark', 'function draw(c,f){c.fillStyle="#a5ddff";c.fillRect(115,30+f,32,30)}'),
    { op: 'camera', frame: 0, x: 155, y: 90, zoom: 100 },
    { op: 'shot', id: 'intro', from: 0, to: 30 },
    { op: 'shot', id: 'reverse', reverse: true, from: 30, to: 60 },
  ])
  const beat = await query('beats', '--time', 48)
  assert.equal(beat.at.beat, 3)
  const flags = ['--layers', 'hand', '--from', 0, '--to', 60]
  const rows = await query('anchors', ...flags)
  assert.equal(rows.length, 60)
  for (const [i, row] of rows.entries()) {
    assert.equal(row.frame, i)
    assert.equal(row.layers[0].anchors['手'].world.x, 100 + i)
    assert.equal(row.layers[0].anchors['手'].screen.x, 105 + i)
  }
  const one = await query('anchors', '--time', 20)
  assert.equal(one[0].anchors['手'].screen.x, 125)
  await assert.rejects(query('programs', '--from', 1, '--to', 30), /不支持区间/)
  await assert.rejects(query('anchors', '--time', 0, '--to', 10), /混用/)
  const film = await query('anchors', '--film', ...flags)
  assert.equal(film[30].layers[0].anchors['手'].world.x, 159)
  const r = await cli('query', 'anchors', ...flags, '--out', dest('table.tsv'))
  assert.equal(r.frames, 60)
  const raw = await fs.readFile(dest('table.tsv'), 'utf8')
  assert.equal(raw.trim().split('\n')[0], 'F\t手X\t手Y')
  const points = readTrails(raw).points.get('手')
  assert.equal(points.size, 60)
  for (let i = 0; i < 60; i++) assert.deepEqual(points.get(i), { x: 105 + i, y: 50 })
  console.log('60 world and camera points, single/film/reverse and review TSV passed')
  await render('scene.html')
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PW_CHROME,
    args: ['--enable-gpu', '--force_high_performance_gpu'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 180 } })
    await page.goto(pathToFileURL(dest('scene.html')).href)
    await page.waitForFunction(
      () => typeof window.scene?.pause === 'function' || document.querySelector('output').textContent,
    )
    const report = await page.evaluate(() => {
      const actor = window.scene
      actor.pause()
      actor.seek(8)
      const main = document.querySelector('canvas'),
        before = main.toDataURL()
      const board = () => Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
      const target = board(),
        stack = board(),
        t = stack.getContext('2d'),
        q = board()
      const layers = ['sky', 'hand', 'spark']
      const csv = actor.layersAt(19)
      const shown = csv.find((l) => l.id === 'hand')
      if (
        ![...layers].every((id) => csv.some((l) => l.id === id && l.opacity === 100 && l.visible)) ||
        shown.matrix[4] !== 5
      )
        throw Error('layersAt')
      const frames = []
      for (let i = 0; i < 60; i++) {
        actor.draw(target, i, { background: null })
        frames.push(target.toDataURL())
      }
      const off = new OffscreenCanvas(320, 180)
      actor.draw(off, 3, { layers: ['spark'], background: null })
      if (off.getContext('2d').getImageData(123, 44, 1, 1).data[3] !== 255) throw Error('offscreen')
      for (const n of [50, 13, 0, 17, 31, 27, 59, 49, 2]) {
        t.clearRect(0, 0, 320, 180)
        for (const layer of layers) t.drawImage(actor.draw(q, n, { layers: [layer], background: null }), 0, 0)
        if (stack.toDataURL() !== frames[n]) throw Error('order or split plane @' + n)
        if (actor.anchorAt(n, 'hand', '手').x !== 105 + n) throw Error('anchorAt')
      }
      let rejected = 0
      for (const go of [
        () => actor.draw(main, 2),
        () => actor.draw(q, 99),
        () => actor.draw(q, 3, { layers: ['missing'] }),
        () => actor.draw(q, 4, { layer: ['sky'] }),
      ]) {
        try {
          go()
        } catch {
          rejected++
        }
      }
      return {
        frame: actor.frame,
        before: before === main.toDataURL(),
        beat: actor.frameOf({ beat: 3 }),
        rejected,
        features: Object.keys(Lilt.features),
      }
    })
    assert.equal(report.frame, 8)
    assert(report.before)
    assert.equal(report.beat, 48)
    assert.equal(report.rejected, 4)
    assert(['draw', 'frameOf', 'layersAt', 'sprite', 'anchorAt'].every((s) => report.features.includes(s)))
    console.log('Plane recomposition, sequence seeks, target isolation, transforms, cues and validation OK')
  } finally {
    await browser.close()
  }
} finally {
  await h.close()
}
