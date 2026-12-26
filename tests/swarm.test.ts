import test from 'node:test'
import assert from 'node:assert/strict'
import { produce } from 'immer'
import { type Project, layer, blank, projectSpec } from '../src/core/model'
import {
  beginWork,
  extendWork,
  assertAvailable,
  combined,
  mergeWork,
  stopped,
  publicWork,
} from '../src/core/swarm'
import { applyPlan, type Op } from '../src/core/plan'
import { fileDrawing, drawingFrame } from '../src/core/drawing'

function fixture() {
  const p = blank('scene', 800, 500, 48)
  p.layers = [
    layer('头', 800, 500, { id: 'head' }),
    layer('头发', 800, 500, { id: 'hair', parent: 'head' }),
    layer('海', 800, 500, { id: 'sea' }),
  ]
  return p
}
const base = (p: Project) => ({ p, focus: { selected: 'head', time: 4 }, documentId: 'scene', revision: 11 })
const task = (p: Project, id: string, agent = id) => beginWork(base(p), { agent, layers: [id] })
const rename = (layer: string, name: string): Op => ({ op: 'edit', layer, name })
const draw = (p: Project, op: Op) => applyPlan(p, base(p).focus, { operations: [op] }).p

test('manual and AI edits of unrelated layers survive, even if in a parent/child group', () => {
  const p = fixture()
  const w = extendWork(task(p, 'hair'), { operations: [rename('hair', '新发')] })
  const next = draw(p, rename('head', '新头'))
  const result = mergeWork(next, 12, w)
  assert.deepEqual(
    result.layers.map((l) => l.name),
    ['新头', '新发', '海'],
  )
  assert.equal(result.layers[0], next.layers[0])
  assert.equal(result.layers[2], p.layers[2])
  assert.deepEqual(
    p.layers.map((l) => l.name),
    ['头', '头发', '海'],
  )
  assert.throws(() => mergeWork(draw(p, rename('hair', '手绘发')), 12, w), /已被修改/)
  assert.throws(() => mergeWork(draw(p, { op: 'stage', frames: 80 }), 12, w), /时长/)
})

test('scope is atomic, catches no-op writes and protects shared original sheets', () => {
  const p = fixture()
  const a = task(p, 'head', 'a')
  assert.throws(() => assertAvailable(task(p, '头', 'b'), [a]), /占用/)
  const other = task(p, 'sea', 'b')
  assertAvailable(other, [a])
  const escaped = extendWork(a, { operations: [rename('head', 'a'), rename('sea', 'b')] })
  assert.throws(() => mergeWork(p, 11, escaped), /超出分工/)
  assert.equal(p.layers[0].name, '头')
  const noop = extendWork(beginWork(base(p), {}), { operations: [rename('head', '头')] })
  assert.throws(() => mergeWork(draw(p, rename('head', '新头')), 12, noop), /已被修改/)
  const q = fixture()
  for (const l of q.layers.slice(0, 2)) l.image = { asset: 'same', x: 0, y: 0, w: 8, h: 8, rows: 1, cols: 1 }
  const t = extendWork(task(q, 'head', 'a'), {
    operations: [{ op: 'tile', layer: 'head', frame: 1, tile: 0, name: '一' }],
  })
  assert.throws(() => assertAvailable(task(q, 'hair', 'b'), [t]), /占用/)
  const ended = stopped(t, '释放')
  assertAvailable(task(q, 'hair', 'b'), [ended])
  assert.equal(JSON.stringify(publicWork(t)).includes(t.drawing.id), false)
})

test('two independent parent edits cannot form a cycle; stage changes require isolation', () => {
  const p = fixture()
  const one = extendWork(task(p, 'sea'), { operations: [{ op: 'edit', layer: 'sea', parent: 'head' }] })
  const two = extendWork(task(p, 'head'), { operations: [{ op: 'edit', layer: 'head', parent: 'sea' }] })
  const stage = extendWork(beginWork(base(p), {}), { operations: [{ op: 'stage', fps: 25 }] })
  assert.throws(() => assertAvailable(stage, [one]), /占用/)
  assert.throws(() => assertAvailable(two, [stage]), /占用/)
  const next = mergeWork(p, 11, one)
  assert.throws(() => mergeWork(next, 12, two), /循环/)
  assert.throws(() => mergeWork(next, 12, stage), /独占/)
  assert.equal(projectSpec.parse(next).layers[2].parent, 'head')
})

test('new layers keep their preview order despite reversed arrival, unrelated annotations remain intact', () => {
  const p = fixture()
  const make = (id: string, stack?: number) =>
    extendWork(beginWork(base(p), { agent: id, stack }), { operations: [{ op: 'layer', id, name: id }] })
  const all = [make('A'), make('B'), make('C', -1), make('D', 22)]
  const preview = combined(p, 11, all)
  const edited = produce(p, (t) => {
    t.markers = [{ id: 'beat', kind: 'beat', time: 1, text: '节拍' }]
  })
  const result = [...all].reverse().reduce((q, w, i) => mergeWork(q, 12 + i, w), edited)
  assert.deepEqual(
    result.layers.map((l) => l.id),
    ['C', 'head', 'hair', 'sea', 'A', 'B', 'D'],
  )
  assert.deepEqual(result.layers, preview.layers)
  assert.equal(result.markers, edited.markers)
})

test('import observer reads stored paths without creating a synthetic change or altering source', () => {
  const p = fixture()
  p.layers[0].cells[0].paths = [
    { d: 'M0 0H4V1Z', fill: '#435ba7' },
    { d: 'M1 1V3H1Z', fill: '#94c7a8' },
  ]
  const tape = fileDrawing(p, base(p).focus)!
  assert.equal(tape.fromFile, true)
  assert.equal(drawingFrame(tape, 1).p.layers[0].cells[0].paths.length, 1)
  assert.equal(drawingFrame(tape, 2).p, p)
  assert.equal(p.layers[0].cells[0].paths.length, 2)
})
