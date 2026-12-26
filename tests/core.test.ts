import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, layer, track, makePin, projectSpec, scaleTime, near, insertCell } from '../src/core/model'
import {
  value,
  fields,
  warp,
  unwarp,
  transform,
  point,
  inverse,
  easeAt,
  putKey,
  setValue,
  preset,
} from '../src/core/motion'
import { handles, updateHandle, ellipse } from '../src/core/art'
import { localPaths, editCel, mismatch } from '../src/core/morph'
import { atlasLayout, gameFiles } from '../src/core/game'
import { applyPlan, parsePlan, planSpec, readProject } from '../src/core/plan'
import { tiles } from '../src/core/images'

test('interpolation wraps without dropping a fractional key or adding a duplicate last frame', () => {
  const p = blank('A', 240, 210, 100)
  p.loop = true
  const tr = track(0, [
    [23.125, 0.00002, 'linear'],
    [73.125, 2.00002, 'linear'],
  ])
  assert.equal(value(tr, 23.125, p), 0.00002)
  assert(near(value(tr, 48.125, p), 1.00002))
  assert(near(value(tr, 98.125, p), 1.00002))
  assert(near(value(tr, -1.875, p), 1.00002))
  p.loop = false
  assert.equal(value(tr, 0, p), 0.00002)
  assert.equal(value(tr, 99, p), 2.00002)
  assert.equal(easeAt(0.9, 'hold'), 0)
  assert(near(easeAt(0.5, 'bezier', [0.5, 0, 0.5, 1]), 0.5))
  assert(easeAt(0.7, 'bezier', [0.2, 1.8, 0.9, 1.1]) > 1)
})
test('motion changes the whole track only when auto-key is disabled', () => {
  const p = blank(),
    tr = track(25)
  setValue(tr, 16.25, 40, p, true, 'linear')
  assert.deepEqual(
    tr.keys.map((k) => k.v),
    [25, 40],
  )
  setValue(tr, 16.25, 60, p, false, 'linear')
  assert.deepEqual(
    tr.keys.map((k) => k.v),
    [45, 60],
  )
  putKey(tr, 16.25, 51, 'bezier', [0.3, 0.1, 0.8, 0.8])
  assert.equal(tr.keys.length, 2)
  assert.equal(tr.keys[1].v, 51)
})
test('pin field preserves anchor and inverts at sub-pixel scale', () => {
  const p = blank(),
    l = p.layers[0]
  l.pins = [makePin('warp', 77, 101.875, 64, 91, { dx: track(3.00625), dy: track(-5), angle: 27 })]
  let f = fields(l, p, 0)
  const a = warp(f, 77, 101.875),
    b = unwarp(f, a.x, a.y)
  assert(Math.abs(a.x - 80.00625) < 1e-5 && Math.abs(b.y - 101.875) < 1e-5)
  l.pins.push(makePin('anchor', 77, 101.875, 31))
  f = fields(l, p, 0)
  assert.deepEqual(unwarp(f, 77, 101.875), { x: 77, y: 101.875 })
  assert.deepEqual(unwarp(f, 170, 101), { x: 170, y: 101 })
})
test('parented transforms can be inverted; cycles rejected before render', () => {
  const p = blank(),
    l = p.layers[0],
    child = layer('child', p.width, p.height, { parent: l.id })
  l.rotation.base = 22.4
  l.scaleX.base = 120
  child.x.base = 4.12345
  child.scaleY.base = 83.4
  p.layers.push(child)
  const m = transform(child, p, 12.125)
  const a = point(m, 11.2516, 383.98765),
    b = point(inverse(m), a.x, a.y)
  assert(near(b.x, 11.2516) && near(b.y, 383.98765))
  l.parent = child.id
  assert(!projectSpec.safeParse(p).success)
})
test('vector handles and subframes survive an edit, morph and round trip', () => {
  const p = blank('小数', 66000, 27000, 240, 119.88),
    l = p.layers[0]
  l.morph = 'linear'
  const d = ellipse(301.011, 150, 54.5, 30)
  l.cells[0].paths = [{ d, fill: '#ab1123' }]
  const b = insertCell(l, 60.25, true)
  const h = handles(d)[0]
  b.paths[0].d = updateHandle(d, h, h.x + 0.003125, h.y + 0.123456789)
  assert(!mismatch(l, p))
  const middle = handles(localPaths(l, p, 30.125)[0].d)[0]
  assert(near(middle.x, h.x + 0.003125 / 2))
  assert(near(middle.y, h.y + 0.123456789 / 2))
  editCel(l, p, 30.125).paths[0].stroke = '#3377ee'
  assert.equal(l.cells.length, 3)
  assert(mismatch(l, p))
  scaleTime(p, 480)
  const after = readProject(JSON.stringify(p))
  assert.equal(after.layers[0].cells[1].t, 60.25)
  assert.equal(after.layers[0].cells[2].paths[0].d, b.paths[0].d)
  assert.equal(after.fps, 119.88)
})
test('AI commands apply atomically and never interpret arbitrary code or move locked layers', () => {
  const p = blank(),
    l = p.layers[0],
    focus = { selected: l.id, time: 1 }
  const plan = parsePlan(
    '```json\n' +
      JSON.stringify({
        operations: [
          { op: 'layer', id: 'test', name: '画笔', paths: [{ d: 'M0 0L4.125 12', stroke: '#ffffcc' }] },
          { op: 'pin', layer: 'test', id: 's', kind: 'warp', x: 1, y: 2, rx: 3 },
          {
            op: 'keys',
            layer: 'test',
            pin: 's',
            tracks: {
              dx: [
                [0, 0],
                [1.25, 3.125],
              ],
            },
          },
        ],
      }) +
      '\n```',
  )
  const res = applyPlan(p, focus, plan)
  assert.equal(res.p.layers[1].pins[0].dx.keys[1].v, 3.125)
  assert.equal(l.pins.length, 0)
  const fail = planSpec.parse({
    operations: [
      { op: 'edit', layer: focus.selected, name: '错误修改' },
      { op: 'keys', layer: 'none', tracks: { x: 21 } },
    ],
  })
  assert.throws(() => applyPlan(p, focus, fail))
  assert.equal(l.name, '图层 1')
  assert.equal(planSpec.safeParse({ operations: [{ op: 'eval', text: 'bad' }] }).success, false)
  assert.equal(
    planSpec.safeParse({ operations: [{ op: 'draw', paths: [{ d: '</path>', fill: '#fff' }] }] }).success,
    false,
  )
  const locked = structuredClone(p)
  locked.layers[0].locked = true
  assert.throws(
    () => applyPlan(locked, focus, { operations: [{ op: 'edit', layer: focus.selected, name: 'A' }] }),
    /锁定/,
  )
})
test('sprite atlas pages, padding, and Godot frame list agree', () => {
  const p = blank('atlas', 512, 512, 48, 24)
  const shape = p.layers[0]
  shape.morph = 'smooth'
  shape.cells = [0, 24].map((t) => ({
    t,
    paths: [{ d: 'M0 0L5 ' + (t + 3) + 'L10 0Z', fill: '#008888' }],
  }))
  assert.equal(mismatch(shape, p), false)
  const o = { w: 512, h: 512, frames: 48, pad: 2, columns: 0, fps: 24, sample: 2, pageSize: 2064 }
  const atlas = atlasLayout(o)
  assert.equal(atlas.pages.length, 3)
  assert.deepEqual(atlas.frames[16], { page: 1, x: 2, y: 2, w: 512, h: 512 })
  assert.deepEqual(atlas.frames[47], { page: 2, x: 1550, y: 1550, w: 512, h: 512 })
  const files = gameFiles(p, o, atlas)
  assert.equal(files['lilt_clip/clip.tres'].match(/region = Rect2/g)?.length, 48)
  assert.throws(() => atlasLayout({ ...o, pageSize: 300 }))
  shape.cells[1].paths = []
  assert.equal(mismatch(shape, p), true)
})
test('the two portrait columns are not interleaved', () => {
  const options = { cols: 2, rows: 3, hold: 8, inset: 1, order: 'singleCol' as const, index: 0 }
  assert.deepEqual(tiles(options), [0, 2, 4])
  assert.deepEqual(tiles({ ...options, index: 1 }), [1, 3, 5])
})
test('wind and blink presets can be rescaled without erasing keys', () => {
  const p = blank('B'),
    l = p.layers[0],
    q = makePin('blink', 120, 50, 12, 8)
  l.pins.push(q)
  preset(p, l, q, 'blink', 1, 2)
  const before = q.close.keys.map((k) => k.t)
  assert.equal(before.length, 8)
  assert.equal(Math.max(...q.close.keys.map((k) => k.v)), 100)
  scaleTime(p, 192)
  assert.deepEqual(
    q.close.keys.map((k) => k.t),
    before.map((t) => t * 2),
  )
})
