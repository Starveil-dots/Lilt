import test from 'node:test'
import assert from 'node:assert/strict'
import { produce } from 'immer'
import { blank, type Project, projectSpec, scaleTime } from '../src/core/model'
import { applyPlan } from '../src/core/plan'
import { execute } from '../src/core/production/edit'
import { noteData } from '../src/core/review'
import { noteTiming, noteLabel, covers } from '../src/core/note-time'

function source() {
  const p = blank('帧段', 320, 180, 30, 24)
  p.version = 4
  p.layers[0].id = 'red'
  p.layers[0].x.keys = [
    { t: 7, v: 3, ease: 'linear' },
    { t: 12, v: 9, ease: 'linear' },
  ]
  p.notes = [
    {
      id: 'remark',
      clip: 'main',
      layer: 'red',
      layerName: '图层 1',
      text: '慢一点',
      created: '2026',
      status: 'open',
      rect: { x: 12, y: 12, w: 55, h: 34 },
      before: 'data:image/png;base64,AAAA',
      ...noteTiming(7, 30, 4, 12),
    },
  ]
  return p
}
const times = (p: Project) => {
  const n = p.notes![0]
  return [n.from, n.time, n.to]
}

test('review covers both ends and keeps a precise reference crop', () => {
  const p = source()
  const n = p.notes![0]
  assert.equal(noteLabel(n), '4–12')
  assert.deepEqual(
    [3, 4, 5.5, 7, 12, 13].map((t) => covers(n, t)),
    [false, true, true, true, true, false],
  )
  const point = noteTiming(2.375, 30)
  assert.deepEqual(point, { time: 2.375 })
  assert.equal(covers(point, 2), false)
  assert.throws(() => noteTiming(0, 30, 0, 30))
  assert.throws(() => noteTiming(3, 30, 6, 7))
  assert.throws(() => noteTiming(4, 30, 2, 1))
  for (const patch of [{ from: 8 }, { from: undefined }, { to: 30 }, { to: 0 }]) {
    assert(!projectSpec.safeParse({ ...p, notes: [{ ...n, ...patch }] }).success)
  }
  const list = noteData(p, undefined, false, undefined, 'main', undefined, { from: 12, to: 14 })
  assert.equal(list[0].frame, 7)
  assert(!Object.hasOwn(list[0], 'before'))
  assert.throws(() => noteData(p, undefined, false, undefined, 'main', undefined, { from: 6, to: 4 }))
})

test('review intervals follow retiming, mirroring, and a shortened action', () => {
  const p = source()
  const r = execute(p, { op: 'timing', mode: 'reverse', from: 0, to: 20 }).p
  assert.deepEqual(times(r), [7, 12, 15])
  const a = execute(p, { op: 'timing', mode: 'insert', from: 9, length: 3 }).p
  assert.deepEqual(times(a), [4, 7, 15])
  const cut = execute(p, { op: 'timing', mode: 'cut', from: 4, to: 13 }).p
  assert.deepEqual(times(cut), [undefined, 4, undefined])
  const b = produce(p, (q) => scaleTime(q, 60))
  assert.deepEqual(times(b), [8, 14, 24])
  const c = applyPlan(p, { time: 1, selected: 'red' }, { operations: [{ op: 'stage', frames: 6 }] }).p
  assert.deepEqual(times(c), [4, 5, 5])
  projectSpec.parse(c)
  assert.deepEqual(times(p), [4, 7, 12])
})
