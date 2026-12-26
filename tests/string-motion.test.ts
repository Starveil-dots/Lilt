import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, projectSpec, type Project } from '../src/core/model'
import { execute } from '../src/core/production/edit'
import { initPrograms } from '../src/core/ink/program'
import { requireFrame } from '../src/core/production/evaluate'
import { productionView } from '../src/core/production/cuts'
import { partFrames } from '../src/core/ink/stage'
import { wireCurves, wires } from '../src/core/ink/cord'
import { between, distance, polyline } from '../src/core/ink/string-motion'
import { point, inverse, transform } from '../src/core/motion'
import { flattenPath } from '../src/core/ink/letters'
import { heightAt } from '../src/core/ink/terrain'

const anchor = (point: string) => ({ layer: 'hand', point })
const cord = {
  op: 'cord',
  layer: 'h',
  create: '弦',
  start: anchor('a'),
  end: anchor('b'),
  length: 800,
  color: '#f0b63a',
  width: 6,
}
const frame = (p: Project, t: number, id = 'h') => requireFrame(p, t).p.layers.find((l) => l.id === id)!
const wire = (p: Project, t: number, id = 'h') => wires.get(frame(p, t, id))!
const gap = (a: number, b: number) => assert(Math.abs(a - b) < 1e-5, a + ' vs ' + b)
async function scene() {
  await initPrograms()
  const p = blank('弦', 1920, 1080, 200, 60)
  p.layers[0].id = 'hand'
  return execute(p, [
    { op: 'beats', beats: [0, 0.4, 0.8, 1.2, 1.6, 2, 2.4] },
    {
      op: 'program',
      layer: 'hand',
      code: `function draw(c,f) {
      c.point('a',100,140);c.point('b',900,140);c.point('v',100,940)
      c.point('run',100+f*20,140);c.point('stop',100+Math.min(80,f)*25,140)
      c.point('腕',400,400);c.point('肘',600,460)
    }`,
    },
  ]).p
}
test('a cut, a trimmed shot and an extrapolated start stay within five pixels of a continuous run', async () => {
  const start = {
    ...cord,
    end: null,
    length: 420,
    wind: -1400,
    segments: 20,
    maxSpeed: 6000,
    start: anchor('run'),
  }
  const p = execute(await scene(), [
    start,
    { ...start, layer: 'cut', create: '切入', from: 96 },
    { ...start, layer: 'extra', create: '外推', from: 96, preRollMotion: 'extrapolate' },
    { ...start, layer: 'hold', create: '旧版', from: 96, preRollMotion: 'hold' },
    { ...start, layer: 'auto', create: '自动', start: anchor('stop'), maxSpeed: undefined },
    { op: 'shot', id: 'trim', from: 96, to: 170 },
  ]).p
  const shot = productionView(p, { shot: 'trim' })
  const tail = (p: Project, t: number, id = 'h') => wire(p, t, id).points.at(-1)!
  let worst = 0,
    old = 0
  for (let t = 96; t <= 150; t++) {
    const a = tail(p, t)
    for (const b of [tail(p, t, 'cut'), tail(p, t, 'extra'), tail(shot, t - 96)])
      worst = Math.max(worst, distance(a, b))
    old = Math.max(old, distance(a, tail(p, t, 'hold')))
  }
  assert(worst < 5, 'tip Δ ' + worst)
  assert(old > 80)
  assert.equal(wire(p, 96, 'auto').maxSpeed, 4500)
  assert.equal(wire(p, 96).maxSpeed, 6000)
})
test('normal pulses rotate with the pins; slack never extends beyond a vertical pin', async () => {
  const pulse = { ...cord, bounce: 1, pulses: [{ beat: 1, hz: 10, force: 1.2 }] }
  const p = execute(await scene(), [
    pulse,
    { ...pulse, layer: 'v', create: '竖', end: anchor('v') },
    { ...cord, length: 960, layer: 'long', create: '长', end: anchor('v') },
  ]).p
  for (let t = 23; t <= 35; t++) {
    const a = wire(p, t).points,
      b = wire(p, t, 'v').points
    for (const [i, q] of a.entries()) {
      gap(q.y - 140, 100 - b[i].x)
      gap(q.x - 100, b[i].y - 140)
    }
  }
  assert(wire(p, 26, 'v').points[16].x < 30)
  assert(wire(p, 24, 'long').points.every((q) => q.y >= 140 && q.y <= 940))
  const legacy = structuredClone(p)
  delete legacy.layers[2].live!.cord!.solver
  assert(wire(legacy, 26, 'v').points.every((q) => q.x === 100))
})
test('a break uses the previous shape, pinned ends and two independently moving curves; seeking is deterministic', async () => {
  const p = execute(await scene(), [
    { ...cord, break: { frame: { beat: 1, offset: 3 }, at: 0.55, snap: 1 } },
    {
      op: 'program',
      layer: 'spark',
      create: '火星',
      cords: { 线: 'h' },
      code: `function draw(c){
      const r=c.cord("线"),q=r.at(.3),v=r.tangent(.3);c.point("火",...q);c.point("方向",v.x,v.y)
      c.point("中",...c.anchor("线"));c.circle(q.x,q.y,4,"red")
    }`,
    },
  ]).p
  assert.deepEqual(frame(p, 26).cells, frame(p, 27).cells)
  assert.equal(frame(p, 28).cells[0].paths.length, 2)
  const end = wire(p, 39)
  const [a, b] = end.parts!
  assert.deepEqual(a[0], { x: 100, y: 140 })
  assert.deepEqual(b.at(-1), { x: 900, y: 140 })
  assert(distance(a.at(-1)!, b[0]) > 100)
  assert(
    distance(a[Math.floor(a.length / 2)], between(a[0], a.at(-1)!, Math.floor(a.length / 2) / (a.length - 1))) >
      5,
  )
  for (const t of [16, 27, 29, 36, 45, 30]) {
    const q = requireFrame(p, t).p.layers
    const m = partFrames.get(q[2])!.points
    const curves = wireCurves.get(q[1])!.map(polyline)
    const length = curves.reduce((s, r) => s + r.length, 0)
    assert(distance(m.get('火')!.world, curves[0].at((0.3 * length) / curves[0].length)) < 0.001)
    const v = m.get('方向')!.world
    gap(Math.hypot(v.x, v.y), 1)
  }
  assert.deepEqual(wire(projectSpec.parse(JSON.parse(JSON.stringify(p))), 39).parts, end.parts)
  assert.throws(() => execute(p, { op: 'cord', layer: 'h', start: { layer: 'spark', point: '火' } }), /环/)
  const changed = execute(p, { op: 'beats', index: 1, seconds: 0.5 }).p
  assert.equal(changed.layers[1].live!.cord!.break!.t, 33)
})
test('translated, rotated and scaled stairs retain the top and inside corners through a half-step', async () => {
  // Keep this riser under the sag for the entire translation. Near an
  // anchor the free arc lifts clear, so the inside corner must then release.
  const ground = [
    [0, 418],
    [520, 418],
    [520, 320],
    [760, 320],
    [760, 420],
    [2000, 420],
  ]
  const p = execute(await scene(), [
    { op: 'program', layer: 'stairs', create: '阶', code: 'function draw(c){c.point("角",0,0)}' },
    { op: 'key', layer: 'stairs', channel: 'x', frame: 0, value: 0, ease: 'linear' },
    { op: 'key', layer: 'stairs', channel: 'x', frame: 12, value: -240 },
    { op: 'key', layer: 'stairs', channel: 'rotation', frame: 0, value: 6 },
    { op: 'key', layer: 'stairs', channel: 'scaleY', frame: 0, value: 94 },
    { ...cord, length: 1650, segments: 48, ground, groundLayer: 'stairs' },
    { op: 'key', layer: 'h', channel: 'groundY', frame: 0, value: 8 },
  ]).p
  for (let i = 0; i <= 12; i++) {
    const { p: q, t } = requireFrame(p, i)
    const mat = inverse(transform(q.layers[1], q, t))
    const l = q.layers[2]
    const terrain = l.live!.cord!
    const toLocal = (v: { x: number; y: number }) => {
      const w = point(mat, v.x, v.y)
      return { ...w, y: w.y - 8 }
    }
    const pts = wires.get(l)!.points.map(toLocal)
    for (const corner of [
      { x: 520, y: 418 },
      { x: 520, y: 320 },
    ])
      assert(Math.min(...pts.map((v) => distance(v, corner))) < 0.01, 'missed stair at ' + t)
    const drawn = flattenPath(l.cells[0].paths[0].d).map(toLocal)
    for (let j = 1; j < drawn.length; j++)
      for (let k = 0; k <= 12; k++) {
        const v = between(drawn[j - 1], drawn[j], k / 12)
        assert(v.y <= heightAt(terrain, v.x) + 0.001, 'penetration at ' + v.x + ',' + v.y)
      }
  }
})
test('sweeps are flat shapes, a wrap splits at the arm and exposes its moving exit', async () => {
  const p = execute(await scene(), [
    {
      ...cord,
      wrap: { layer: 'hand', from: '腕', to: '肘', turns: 4, radius: 18 },
      trail: { mode: 'sweep', frames: 1 },
      pulses: [{ beat: 1 }],
      bounce: 1,
    },
  ]).p
  const q = requireFrame(p, 26).p
  assert.deepEqual(
    q.layers.map((l) => l.id),
    ['@wrap:h', 'hand', 'h'],
  )
  assert.equal(q.layers[0].cells[0].paths.length, 4)
  const layer = q.layers[2]
  assert.equal(layer.cells[0].paths[0].fill, cord.color)
  assert.equal(layer.cells[0].paths[0].alpha, undefined)
  assert.deepEqual(partFrames.get(layer)!.points.get('出线')!.world, wires.get(layer)!.start)
})
