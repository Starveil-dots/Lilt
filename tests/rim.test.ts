import { test } from 'node:test'
import assert from 'node:assert/strict'
import { produce } from 'immer'
import { blank, projectSpec, layer } from '../src/core/model'
import { identity } from '../src/core/motion'
import { execute } from '../src/core/production/edit'
import { resizer } from '../src/core/ink/resize'
import { flatSilhouette, castContours } from '../src/core/ink/rim-rays'
import { firstSurface, bandWidth } from '../src/core/ink/rim'

test('one silhouette, one exposed surface: touching parts, reversed winding and thin edges', () => {
  const p = blank('手腕', 180, 128, 20)
  const l = p.layers[0]
  l.cells[0].paths = [
    { d: 'M20 10H90V54H20Z', fill: '#456' },
    { d: 'M20 54V107H90V54Z', fill: '#86a' },
    { d: 'M100 20H170V26H100Z', fill: '#3ac' },
    { d: 'M100 27H170V80H100Z', fill: '#4ad' },
  ]
  const solids = flatSilhouette(p, 0, [l])!
  const { front, depth } = castContours(solids, identity, 180, 128)!
  assert.equal(front[55], 10)
  assert.equal(depth[55], 97)
  assert.equal(depth[140], 6)
  const widths = bandWidth(front, depth, 14)
  assert.equal(widths[55], 14)
  assert(widths[140] > 1 && widths[140] < 2)
  assert.equal(widths[15], 0)
  const rev = castContours(solids, [-1, 0, 0, 1, 180, 0], 180, 128)!
  assert.deepEqual(rev.front, front.slice().reverse())
  assert.deepEqual(rev.depth, depth.slice().reverse())
  l.cells[0].paths[0].d = 'M0 50C0 0 100 0 100 50L100 70H0Z'
  const native = flatSilhouette(p, 0, [l])![0].points
  assert(native.length > 50)
  assert(flatSilhouette(p, 0, [l], 18)![0].points.length > native.length)
  assert.deepEqual(flatSilhouette(p, 0, [l])![0].points, native)
  l.cells[0].paths[0].d = 'M0 10H50V50H0ZM10 20V40H40V20Z'
  assert.equal(flatSilhouette(p, 0, [l]), undefined)
})

test('raster shadows stop at the first solid run, including partially covered pixels', () => {
  const pixels = new Uint8ClampedArray(50 * 40 * 4)
  for (let y = 3; y < 37; y++)
    for (let x = 4; x < 46; x++) if (y < 13 || y >= 20) pixels[(y * 50 + x) * 4 + 3] = y === 3 ? 128 : 255
  const { front, depth } = firstSurface(pixels, 50, 40, 10)
  assert(Math.abs(front[22] - 3.5) < 0.01)
  assert(Math.abs(depth[22] - 9.5) < 0.01)
  assert.equal(front[1], Infinity)
  const width = bandWidth(front, depth, 10)
  assert(width[22] < 3 && width[22] > 2.8)
  assert.equal(width[0], 0)
})
test('group light is nondestructive, layer-linked, scalable and independently removable', () => {
  const p = blank('背光', 320, 180, 24)
  p.layers[0].id = 'sleeve'
  p.layers.push(layer('手', 320, 180, { id: 'hand' }))
  const q = execute(p, {
    op: 'grade',
    id: 'lamp',
    layers: ['手', 'sleeve'],
    outline: 2,
    rim: {
      angle: 120,
      width: 8,
      fill: { angle: 20, scale: 0.65 },
      protect: [{ layer: '手', path: 'M10 10H20V16Z' }],
    },
  }).p
  const g = q.production!.flat!.grades[0]
  assert.equal(g.rim?.protect?.[0].layer, 'hand')
  assert.deepEqual(q.layers, p.layers)
  const scaled = produce(q, (r) => resizer(2, 2).scene(r))
  assert.equal(scaled.production!.flat!.grades[0].rim!.width, 16)
  assert.match(scaled.production!.flat!.grades[0].rim!.protect![0].path, /M20 20/)
  const off = execute(q, { op: 'grade', id: 'lamp', rim: null }).p.production!.flat!.grades[0]
  assert.equal(off.rim, undefined)
  assert.equal(off.outline, 2)
  assert.throws(() => execute(q, { op: 'grade', id: 'lamp', rim: { width: -1 } }))
  assert.throws(() =>
    execute(q, { op: 'grade', id: 'lamp', rim: { protect: [{ layer: 'missing', path: 'M0 0H10V9Z' }] } }),
  )
  assert.throws(() => execute(q, { op: 'grade', id: 'lamp', rim: { angel: 20 } }))
  projectSpec.parse(q)
})
