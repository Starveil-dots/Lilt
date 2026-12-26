import test from 'node:test'
import assert from 'node:assert/strict'
import { gifIndices } from '../src/core/gif'
import { findHoles } from '../src/core/inspection'
import {
  setTile,
  bindGroup,
  current,
  actions,
  clipProject,
  duplicateClip,
  renameTile,
  applyFace,
} from '../src/core/clips'
import { activeCell, blank, layer, projectSpec, track } from '../src/core/model'
import {
  makePalette,
  baseInk,
  appendColors,
  requireScale,
  strokeLine,
  paletteBackground,
} from '../src/core/pixel'
import { parseCues, mergeCues } from '../src/core/cues'
import { point, transform } from '../src/core/motion'
import { pack, cropPixels } from '../src/core/compact'
import sharp from 'sharp'

test('GIF indices preserve all 256 entries, even adjacent shades in the same RGB565 bin', () => {
  const data = new Uint8ClampedArray(4 * 256)
  for (let i = 0; i < 256; i++) data.set([i, 217, 219, 255], i * 4)
  const exact = gifIndices(data)
  assert.equal(exact.lossy, false)
  assert.equal(exact.palette.length, 256)
  for (let i = 0; i < 256; i++) assert.deepEqual(exact.palette[exact.index[i]], [i, 217, 219])
  data[3] = 0
  const alpha = gifIndices(data)
  assert.equal(alpha.transparentIndex, alpha.index[0])
  assert.equal(alpha.palette.length, 256)
  const bigger = new Uint8ClampedArray([...data, 22, 44, 88, 255])
  const q = gifIndices(bigger)
  assert(q.lossy)
  assert(q.palette.length <= 256)
  assert.equal(q.index[0], q.transparentIndex)
  assert(q.index.slice(1).every((i) => i !== q.transparentIndex))
})
test('small holes require multiple components and cannot touch exterior background', () => {
  const w = 11,
    h = 8,
    owners = new Int32Array(w * h)
  for (let y = 2; y < 6; y++) for (let x = 2; x < 9; x++) owners[y * w + x] = x <= 5 ? 1 : 2
  owners[3 * w + 5] = 0
  owners[3 * w + 6] = 0
  owners[3 * w + 3] = 0
  owners[2 * w + 7] = 0
  assert.deepEqual(findHoles(owners, w, h), [38, 39])
})
test('pixel project rejects fractional or mismatched enlargement; vector stays independent', () => {
  const p = blank('test', 640, 360)
  requireScale(p, 1610, 540)
  p.pixel = makePalette(['#333333', '#fff8f8'], true)
  assert.equal(requireScale(p, 1920, 1080), undefined)
  assert.throws(() => requireScale(p, 320, 180))
  assert.throws(() => requireScale(p, 1280, 1080))
  assert.equal(baseInk(p.pixel, '#373735'), '#333333')
  appendColors(p.pixel, ['#128cff'])
  assert.equal(p.pixel.colors.length, 2)
  p.pixel.active = 1
  assert(p.pixel.variants[0].colors.includes(paletteBackground(p.pixel, '#eefeee')))
  p.pixel.locked = false
  appendColors(p.pixel, ['#128cff'])
  assert.equal(p.pixel.variants[0].colors.length, p.pixel.colors.length)
  const points: string[] = []
  strokeLine({ x: 0, y: 2 }, { x: 5, y: 11 }, (x, y) => points.push(x + ',' + y))
  assert.equal(points.length, 10)
  assert.equal(points[9], '5,11')
})
test('binding identical baked translations does not double a facial movement', () => {
  const p = blank(),
    head = p.layers[0],
    eye = layer('眼', 640, 360)
  head.y = track(0, [
    [0, 0, 'hold'],
    [8, -2, 'hold'],
  ])
  eye.y = structuredClone(head.y)
  p.layers.push(eye)
  const before = point(transform(eye, p, 15), 64, 35)
  bindGroup(p, ['眼'], head.id)
  assert.deepEqual(point(transform(eye, p, 15), 64, 35), before)
  head.rotation.base = 6
  assert.notDeepEqual(point(transform(eye, p, 15), 64, 35), before)
  assert.throws(() => bindGroup(p, [head.id], eye.id))
})
test('three clips share source tiles but keep their cel selections independent', async () => {
  const base = blank('tiles', 8, 8, 96)
  base.version = 2
  const strip = await sharp({ create: { width: 4, height: 1, channels: 4, background: '#ffffff' } })
    .png()
    .toBuffer()
  base.assets.sheet = 'data:image/png;base64,' + strip.toString('base64')
  base.tileNames = { sheet: ['a', 'b', 'c', 'd'] }
  base.expressions = [{ name: 'smile', head: 'head', tiles: { eyes: 1 }, byHead: { '1': { eyes: 3 } } }]
  const layersAt = (tile: number) =>
    ['head', 'eyes'].map((id) =>
      layer(id, 8, 8, {
        id,
        image: { asset: 'sheet', cols: 4, rows: 1, x: 0, y: 0, w: 1, h: 1 },
        cells: [
          { t: 0, tile: 0, paths: [] },
          { t: 6, tile, paths: [] },
        ],
      }),
    )
  base.layers = layersAt(0)
  base.clips = [88, 33].map((frames, i) => ({
    ...current(base),
    action: { name: 'clip-' + i, id: 'clip-' + i, order: i + 1 },
    frames,
    layers: layersAt(i + 1),
  }))
  const p = projectSpec.parse(base)
  assert.deepEqual(
    actions(p).map((c) => c.frames),
    [96, 88, 33],
  )
  const q = duplicateClip(p, '下一段', 8, true)
  const l = q.layers.find((l) => l.id === 'eyes')!
  assert.equal(l.image!.asset, p.layers.find((l) => l.id === 'eyes')!.image!.asset)
  assert.equal(l.cells.length, 1)
  const old = activeCell(p.layers.find((l) => l.id === 'eyes')!, 6).tile
  renameTile(q, l, 2, '眼_闭')
  setTile(q, l, 6, '眼_闭')
  assert.equal(activeCell(l, 8).tile, 2)
  assert.equal(activeCell(clipProject(q, 'main').layers.find((l) => l.id === 'eyes')!, 6).tile, old)
  const other = clipProject(q, 'clip-0')
  applyFace(other, other.expressions![0], 40)
  const eyes = other.layers.find((l) => l.id === 'eyes')!
  assert.equal(other.tileNames![eyes.image!.asset][activeCell(eyes, 40).tile!], 'd')
  assert.equal(current(other).action.id, 'clip-0')
  assert.equal(activeCell(l, 40).tile, 2)
})
test('lyric import keeps fractional time, applies WAV trim and deduplicates', () => {
  const p = blank('v', 640, 360, 96, 24)
  p.audio = { id: 'voice', offset: 6.75, duration: 122.9, name: 'v', muted: false }
  const json = JSON.stringify({
    lines: [
      { s: 7.2, ja: 'A', zh: 'B' },
      { s: 299, ja: 'C' },
    ],
  })
  const report = parseCues(p, json)
  assert.equal(report.items[0].time, 10.8)
  assert.equal(report.skipped, 1)
  mergeCues(p, report.items)
  assert.equal(parseCues(p, json).items.length, 0)
  assert.equal(parseCues(p, '[00:07.25][00:08.25]line').items[1].time, 36)
  assert.equal(parseCues(p, '1\n00:00:07,000 --> 00:00:09,300\nline').items[0].time, 6)
})
test('sparse atlas trim preserves pixel placement and packs bounded pages', () => {
  const data = new Uint32Array(20 * 20)
  data[111] = 0xff009900
  data[132] = 0xff113355
  const crop = cropPixels(data, 20, 20)
  assert.deepEqual([crop.left, crop.top, crop.w, crop.h], [11, 5, 2, 2])
  const regions = Array.from({ length: 7 }, () => ({ x: 0, y: 0, w: 12, h: 12, page: 0 }))
  const pages = pack(regions, {
    w: 640,
    h: 360,
    frames: 7,
    fps: 24,
    pad: 2,
    pageSize: 32,
    columns: 2,
    sample: 1,
  })
  assert.equal(pages.length, 2)
  assert(pages.every((a) => a.width <= 32 && a.height <= 32))
})
