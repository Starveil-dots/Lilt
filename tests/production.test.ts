import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, track, layer, scaleTime, projectSpec, activeCell } from '../src/core/model'
import { value, transform, point } from '../src/core/motion'
import { duplicateClip, removeClip } from '../src/core/clips'
import { productionView, shotFrame, cameraPose, shotCamera } from '../src/core/production/cuts'
import { execute } from '../src/core/production/edit'
import { evaluate } from '../src/core/production/evaluate'
import { produce } from 'immer'
import { sampleStrip } from '../src/core/production/mixer'
import { clipProject } from '../src/core/clips'
import { autoLip } from '../src/core/production/audio'

test('true crossfade is not attenuated by the resting pose', () => {
  let p = blank('blend', 320, 240, 50, 24)
  p.layers[0].id = 'hand'
  const l = p.layers[0]
  p.clips = [20, 60].map((v, i) => ({
    action: { id: 'clip' + i, name: 'a' + i, order: i + 1 },
    fps: 24,
    frames: 18,
    loop: false,
    layers: [{ ...l, x: track(v) }],
  }))
  p = execute(p, [
    { op: 'strip', id: 'a', source: 'clip0', fadeOut: 6 },
    { op: 'strip', id: 'b', source: 'clip1', crossfade: { after: 'a', frames: 6 } },
  ]).p
  for (const [t, x] of [
    [12, 20],
    [15, 40],
    [18, 60],
  ])
    assert.equal(evaluate(p, t).p.layers[0].x.base, x)
})
test('turning the character substitutes art without interrupting the same animated bone track', () => {
  const p = blank('walk', 320, 180, 48, 24)
  const l = p.layers[0]
  l.id = 'leg'
  l.name = '脚'
  l.cells[0].paths = [{ d: 'M8 5 L18 7', stroke: '#ec4455' }]
  p.clips = [
    {
      action: { id: 'side', name: '侧面', order: 1 },
      fps: 24,
      frames: 1,
      loop: false,
      layers: [{ ...l, cells: [{ t: 0, paths: [{ d: 'M8 5 L17 6', stroke: '#fdcd7e' }] }] }],
    },
  ]
  const q = execute(p, [
    { op: 'bone', id: 'b', head: [10, 5], tail: [30, 5] },
    { op: 'bone', id: 'b', frame: 0, x: 0, ease: 'linear' },
    { op: 'bone', id: 'b', frame: 30, x: 60 },
    { op: 'attach', bone: 'b', layers: ['leg'] },
    { op: 'angle', id: 'view', source: 'side' },
    { op: 'turn', angle: 'view', frame: 15 },
    { op: 'turn', angle: 'view', frame: 20, mirror: true, axis: 160 },
  ]).p
  for (const t of [12, 14, 15, 16, 20]) {
    const { p: v } = evaluate(q, t)
    const x = point(transform(v.layers[0], v, t), 10, 5).x
    assert(Math.abs(x - (t < 20 ? 10 + 2 * t : 320 - (10 + 2 * t))) < 1e-5)
    assert.equal(v.layers[0].cells[0].paths[0].stroke, t < 15 ? '#ec4455' : '#fdcd7e')
  }
})
test('a retime through overlapping loops holds the exact sample and can then be split', () => {
  let p = blank('time', 300, 150, 50, 24)
  p.layers[0].id = 'x'
  p = clipProject(duplicateClip(p, '踏步', 0, false), 'main')
  const source = execute(p, { op: 'strip', id: 'nla', at: 4, source: '踏步', from: 10, to: 20, repeat: 3 }).p
  const clock = (scene: typeof p, t: number) =>
    scene.production!.strips!.map((s) => sampleStrip(scene, s, t)?.t).find((t) => t !== undefined)
  const held = execute(source, { op: 'timing', mode: 'hold', from: 12, length: 8 }).p
  for (let t = 0; t < 58; t++)
    assert.equal(clock(held, t), clock(source, t <= 12 ? t : t < 20 ? 12 : t - 8), 'hold frame ' + t)
  const split = execute(held, { op: 'strip', id: 'nla', split: true }).p
  for (let t = 4; t < 42; t++) assert(Math.abs(clock(held, t)! - clock(split, t)!) < 1e-6)
  const cut = execute(held, { op: 'timing', mode: 'cut', from: 9, to: 19 }).p
  for (let t = 4; t < 32; t++)
    assert(Math.abs(clock(cut, t)! - clock(held, t >= 9 ? t + 10 : t)!) < 1e-5, 'cut ' + t)
  const scaled = execute(source, { op: 'timing', mode: 'scale', from: 9, to: 15, length: 18 }).p
  for (let t = 9; t < 27; t++)
    assert(Math.abs(clock(scaled, t)! - clock(source, 9 + (t - 9) / 3)!) < 1e-6, 'scale ' + t)
})
test('reverse mirrors the visible held intervals, not just the key markers', () => {
  const p = blank('timing', 120, 90, 24, 24)
  p.loop = false
  const l = p.layers[0]
  l.cells = [0, 3, 5, 12, 14, 20].map((t, i) => ({ t, tile: i, paths: [] }))
  l.x = track(0, [
    [0, 0, 'smooth'],
    [8, 32, 'bezier', [0.25, 0.9, 0.8, 0.99]],
    [17, 35, 'linear'],
    [23, 13],
  ])
  l.y = track(0, [
    [0, 1, 'hold'],
    [5, 7, 'hold'],
    [14, 4, 'hold'],
  ])
  const q = execute(p, { op: 'timing', mode: 'reverse', from: 2, to: 16 }).p
  const copy = q.layers[0]
  for (let t = 0; t < 24; t++) {
    const orig = t >= 2 && t < 16 ? 17 - t : t
    assert.equal(activeCell(copy, t).tile, activeCell(l, orig).tile, 'tile ' + t)
    for (const k of ['x', 'y'] as const)
      assert(Math.abs(value(l[k], orig, p) - value(copy[k], t, q)) < 1e-5, k + ' at ' + t)
  }
})
test('mouth lookup follows the current head angle, saved vector forms survive re-placement', async () => {
  const p = blank('mouth', 320, 180, 80, 24)
  p.layers = [
    layer('头', 320, 180, { id: 'head', cells: [{ t: 0, tile: 2, paths: [] }] }),
    layer('嘴', 320, 180, {
      id: 'mouth',
      image: { asset: 'tiles', cols: 4, rows: 1, x: 0, y: 0, w: 10, h: 10 },
    }),
  ]
  p.expressions = [{ name: '笑', tiles: { mouth: 0 }, head: 'head', byHead: { '2': { mouth: 3 } } }]
  const r = await autoLip(p, { op: 'lip', layer: 'mouth', forms: [0, 1, 2, 'face:笑'], shape: 3, at: 18 })
  assert.equal(r.p.layers[1].cells.at(-1)?.tile, 3)
  const v = blank('ink', 320, 180, 80, 24)
  v.layers[0].cells = [0, 1, 2, 3].map((t) => ({ t, paths: [{ d: 'M5 0 L5 ' + (t + 1), stroke: '#171717' }] }))
  const a = await autoLip(v, { op: 'lip', layer: v.layers[0].id, forms: [0, 1, 2, 3], shape: 1, at: 3 })
  const b = await autoLip(a.p, { op: 'lip', layer: v.layers[0].id, shape: 3, at: 14 })
  assert.equal(b.p.layers[0].cells.at(-1)?.paths[0].d, 'M5 0 L5 4')
})

test('fractional ease and loop tangents survive a hold and partial retime', () => {
  const p = blank('clock', 360, 200, 64, 24)
  p.layers[0].x = track(0, [
    [3, 25, 'smooth'],
    [20, -35, 'bezier', [0.15, -0.2, 0.72, 1.3]],
    [48, 30, 'linear'],
  ])
  for (const start of [0, 1, 3, 8, 28, 38, 42, 61]) {
    const q = execute(p, { op: 'timing', mode: 'hold', from: start, length: 6 }).p
    const r = execute(p, { op: 'timing', mode: 'scale', from: start, to: start + 3, length: 10 }).p
    for (let t = 0; t < 64; t += 0.25) {
      const time = t > start ? t + 6 : t
      const v = value(p.layers[0].x, t, p)
      const speed = t < start ? t : t >= start + 3 ? t + 7 : start + ((t - start) * 10) / 3
      assert(Math.abs(v - value(q.layers[0].x, time, q)) < 1e-5, 'hold ' + start + ' @ ' + t)
      assert(Math.abs(v - value(r.layers[0].x, speed, r)) < 1e-5, 'scale ' + start + ' @ ' + t)
    }
    for (let t = 0; t < 6; t++)
      assert(Math.abs(value(p.layers[0].x, start, p) - value(q.layers[0].x, start + t, q)) < 1e-5)
  }
})
test('first local edit of a trimmed, reversed, resampled shot preserves inherited curves', () => {
  let p = blank('push', 400, 300, 64, 24)
  p = execute(p, [
    { op: 'camera', frame: 0, x: 50, y: 28, ease: 'bezier', curve: [0.3, 0.1, 0.7, 1.2] },
    { op: 'camera', frame: 30, x: 170, y: 92 },
    { op: 'camera', frame: 58, x: 350, y: 140 },
    { op: 'film', fps: 30 },
  ]).p
  for (const reverse of [true, false]) {
    const q = execute(p, { op: 'shot', id: 's', name: '特写', from: 12, to: 50, speed: 1.2, reverse }).p
    const before = productionView(q, { shot: 's' })
    const r = execute(q, { op: 'camera', shot: 's', zoom: 300 }).p
    const camera = shotCamera(r, r.production!.shots[0], 30)!
    for (let t = 0; t < before.frames; t += 0.25) {
      const frame = shotFrame(before, t)
      const a = cameraPose(q.production!.cameras.main, p, frame.t)
      const b = cameraPose(camera, p, t)
      assert(Math.abs(a.x - b.x) < 1e-5 && Math.abs(a.y - b.y) < 1e-5, 'reversed=' + reverse + ' at ' + t)
    }
  }
})
test('cadence holds both skin and IK motion; unselected camera remains smooth', () => {
  const p = blank('cel', 320, 200, 64, 24)
  p.layers = [layer('手', p.width, p.height, { id: 'hand' }), layer('参考', p.width, p.height, { id: 'other' })]
  p.loop = false
  const q = execute(p, [
    { op: 'bone', id: 'arm', head: [10, 10], tail: [20, 10] },
    { op: 'bone', id: 'arm', x: 48, frame: 48, ease: 'smooth' },
    { op: 'attach', layers: ['hand'], bone: 'arm' },
    { op: 'timing', mode: 'expose', from: 0, to: 60, step: 3, layers: ['hand'] },
    { op: 'camera', frame: 0, x: 160, ease: 'linear' },
    { op: 'camera', frame: 48, x: 208 },
  ]).p
  const rel = (t: number) => {
    const { p, t: u } = evaluate(q, t)
    const [x, y] = p.layers.map((l) => point(transform(l, p, u), 0, 0).x)
    return [x - y, y]
  }
  const a = rel(21),
    b = rel(22),
    c = rel(23),
    d = rel(24)
  assert.equal(a[0], b[0])
  assert.equal(a[0], c[0])
  assert.notEqual(a[0], d[0])
  assert.equal(c[1], a[1] - 2)
})
test('duplicate, scale time, remove and disk validation preserve control relationships', () => {
  const p = blank('stock', 400, 300, 64, 24)
  p.layers[0].id = 'arm'
  const a = execute(p, [
    { op: 'bone', id: 'arm', head: [30, 30], tail: [90, 30] },
    { op: 'bone', id: 'arm', frame: 12, rotation: 25 },
    { op: 'attach', layers: ['arm'], bone: 'arm' },
    { op: 'camera', frame: 8, x: 230 },
    { op: 'effect', type: 'solid', layers: ['arm'], from: 2, to: 4 },
    { op: 'shot', id: 's' },
    { op: 'camera', shot: 's', frame: 48, y: 50 },
  ]).p
  const b = produce(a, (d) => {
    scaleTime(d, 128)
  })
  assert.equal(b.production!.cameras.main.x.keys[0].t, 16)
  assert.equal(b.production!.rigs!.main.bones[0].rotation.keys.at(-1)?.t, 24)
  assert.equal(b.production!.shots[0].camera!.y.keys[0].t, 96)
  const c = duplicateClip(b, 'another', 0, false)
  assert.equal(c.production!.rigs![c.action!.id].bones[0].id, 'arm')
  assert.equal(c.production!.effects!.length, 2)
  projectSpec.parse(c)
  const d = removeClip(c)
  assert.equal(d.production!.effects!.length, 1)
  const bad = structuredClone(b)
  bad.production!.shots[0].clip = 'gone'
  assert.throws(() => projectSpec.parse(bad), /找不到/)
})
