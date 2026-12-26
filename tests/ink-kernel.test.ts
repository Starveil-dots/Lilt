import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, projectSpec, scaleTime } from '../src/core/model'
import { produce } from 'immer'
import { execute } from '../src/core/production/edit'
import { requireFrame } from '../src/core/production/evaluate'
import { productionView, shotFrame } from '../src/core/production/cuts'
import { clockAt, score, timeOf } from '../src/core/ink/score'
import { partFrames } from '../src/core/ink/stage'
import { clearPrograms, initPrograms, sequenceCursor } from '../src/core/ink/program'
import { clipProject, duplicateClip, removeClip } from '../src/core/clips'
import { cordAt, floorAt } from '../src/core/ink/cord'
import { wires } from '../src/core/ink/cord'
import type { Project } from '../src/core/model'
import { paintResults } from '../src/core/ink/stage'
import { flattenPath } from '../src/core/ink/letters'

test('stair contact constrains full chords and the final rounded path in both directions', () => {
  const ground = [
    [0, 630],
    [354.5, 630],
    [354.5, 405],
    [710.25, 405],
    [710.25, 325],
    [731.5, 325],
    [731.5, 510],
    [1300, 510],
  ]
  for (const sign of [-1, 1]) {
    const p = execute(blank('阶梯', 1400, 760, 60, 60), [
      { op: 'anchor', layer: '图层 1', name: '左', position: [60, 192] },
      { op: 'anchor', layer: '图层 1', name: '右', position: [1160, 220] },
      {
        op: 'cord',
        layer: 'rope',
        create: '线',
        ground,
        segments: 48,
        length: 1300,
        wind: 40,
        start: { layer: '图层 1', point: sign === 1 ? '左' : '右' },
        end: { layer: '图层 1', point: sign === 1 ? '右' : '左' },
      },
    ]).p
    for (const t of [0, 13.5, 39]) {
      const l = requireFrame(p, t).p.layers[1]
      const wire = wires.get(l)!
      const c = l.live!.cord!
      assert.equal(c.segments, 48)
      assert(wire.points.length > 49)
      assert.deepEqual(wire.points[0], wire.start)
      assert.deepEqual(wire.points.at(-1), wire.end)
      for (const points of [wire.points, flattenPath(l.cells[0].paths[0].d)]) {
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1],
            b = points[i]
          for (let j = 0; j <= 64; j++) {
            const x = a.x + ((b.x - a.x) * j) / 64,
              y = a.y + ((b.y - a.y) * j) / 64
            assert(y <= floorAt(c, x) + 1e-6, 'penetration at ' + x + ',' + y)
          }
        }
      }
    }
  }
})

test('cached programs track only the modules, drawings and anchor history they consume', async () => {
  await initPrograms()
  try {
    const p = execute(blank('层复用', 320, 240, 30, 30), [
      { op: 'drawing', id: 'brush', paths: [{ d: 'M0 0H15V35Z', fill: '#123456' }] },
      { op: 'module', id: 'counter', code: 'let n=0;' },
      { op: 'anchor', layer: '图层 1', name: '钉', position: [3, 1] },
      {
        op: 'program',
        layer: 'lamp',
        create: '灯',
        uses: { shape: 'brush' },
        code: 'function draw(c,f){c.art("shape",f,40)}',
      },
      {
        op: 'program',
        layer: 'thread',
        create: '线',
        modules: ['counter'],
        sequence: true,
        inputs: { pin: { layer: '图层 1', point: '钉' } },
        code: 'function draw(c,f){n+=c.anchor("pin")[0];c.point("累计",n,f)}',
      },
    ]).p
    const outputs = (v: Project) =>
      requireFrame(v, 10)
        .p.layers.slice(1, 3)
        .map((l) => paintResults.get(l)!)
    const [a, b] = outputs(p)
    const q = execute(p, [
      { op: 'drawing', id: 'extra', paths: [{ d: 'M0 0H55V35Z', fill: '#777777' }] },
      { op: 'module', id: 'extra', code: 'const r=0' },
      { op: 'swap', layer: 'other', create: '别层', frame: 0, art: 'extra' },
    ]).p
    assert.equal(outputs(q)[0], a)
    assert.equal(outputs(q)[1], b)
    const changed = execute(q, { op: 'drawing', id: 'brush', paths: [{ d: 'M0 0H15V35Z', fill: '#ad4545' }] }).p
    const [a2, b2] = outputs(changed)
    assert.notEqual(a2, a)
    assert.equal(a2.all[0].fill, '#ad4545')
    assert.equal(b2, b)
    const withKey = execute(changed, [
      { op: 'key', layer: '图层 1', frame: 2, channel: 'x', value: 1 },
      { op: 'key', layer: '图层 1', frame: 4, channel: 'x', value: 0 },
    ]).p
    const [a3, b3] = outputs(withKey)
    assert.equal(a3, a2)
    assert.notEqual(b3, b)
    assert.notEqual(b3.points['累计'][0], b.points['累计'][0])
    const library = execute(withKey, { op: 'module', id: 'counter', code: 'let n=11;' }).p
    const [a4, b4] = outputs(library)
    assert.equal(a4, a2)
    assert.equal(b4.points['累计'][0], b3.points['累计'][0] + 11)
  } finally {
    clearPrograms()
  }
})

test('transferred pen coordinates match explicit SVG paths across snapshots, clips, arcs and overflow', async () => {
  await initPrograms()
  try {
    const q = execute(blank('双精度', 640, 360, 4, 24), {
      op: 'program',
      layer: 'pen',
      create: '画笔',
      sequence: true,
      code: `function draw(c,f){
        c.beginPath()
        const p = new Path2D()
        const both = (k,...args) => {c[k](...args);p[k](...args)}
        both("lineTo",f+0.1+0.2,-0)
        both("quadraticCurveTo",1/3,-0.00000022,1.4,2.5)
        both("bezierCurveTo",.37,88,40.6,9,11,12)
        both("closePath")
        c.fill("evenodd"); c.fill(p,"evenodd")
        c.stroke(); c.stroke(p)
        both("moveTo",14,24)
        c.clip()
        both("lineTo",2.5,7)
        c.stroke(); c.stroke(p)
        both("arc",3,4,2,0,Math.PI)
        both("rect",1,2,3,4)
        c.fill(); c.fill(p)
        c.beginPath()
        const big=new Path2D()
        for(let i=0;i<5500;i++){c.lineTo(i,f);big.lineTo(i,f)}
        c.stroke(); c.stroke(big)
      }`,
    }).p
    for (const at of [0, 2, 0, 1.25, 3]) {
      const a = requireFrame(q, at).p.layers[1].cells[0].paths
      assert.equal(a.length, 10)
      for (let j = 0; j < a.length; j += 2) assert.deepEqual(a[j], a[j + 1])
      assert.equal(a[0].d, a[2].d)
      assert.equal(a[4].clips![0].d, a[0].d + 'M14 24')
      assert.equal(a[4].d, a[4].clips![0].d + 'L2.5 7')
      assert(a[8].d.endsWith('L5499 ' + at))
    }
  } finally {
    clearPrograms()
  }
})
test('sequential path dictionary survives mutated paths, clip stacks, rewind and rollover', async () => {
  await initPrograms()
  try {
    const q = execute(blank('复用路径', 640, 360, 24, 24), {
      op: 'program',
      layer: 'seq',
      create: '图案',
      sequence: true,
      code: `function draw(c,f) {
        const long = "M1 1" + "L1 1L3 7".repeat(22)
        const p = new Path2D(long)
        c.save()
        c.translate(2,3)
        c.clip(p)
        c.fill(p)
        p.lineTo(8+f,4)
        c.stroke(p)
        c.save(); c.clip(p); c.globalCompositeOperation = "destination-out"; c.fill(p); c.restore()
        c.fill(p)
        c.restore()
        for(let i=0;i<210;i++) c.path(long+"L"+i+" "+f,"#ffffff")
      }`,
    }).p
    clearPrograms()
    assert.equal(sequenceCursor(q), 0)
    const lines = (n: number) => requireFrame(q, n).p.layers[1].cells[0].paths
    const a = lines(22)
    assert.equal(sequenceCursor(q), 23)
    assert.equal(a[1].d, a[0].d + 'L30 4')
    assert.equal(a[2].clips!.length, 2)
    assert.equal(a[2].clips![1].d, a[1].d)
    assert.equal(a[2].erase, true)
    assert.equal(a[3].erase, undefined)
    assert.equal(a[3].clips!.length, 1)
    assert.deepEqual(a[3].clips![0].matrix, [1, 0, 0, 1, 2, 3])
    assert(a.at(-1)!.d.endsWith('L209 22'))
    assert(lines(3).at(-1)!.d.endsWith('L209 3'))
    assert(lines(4.5).at(-1)!.d.endsWith('L209 4.5'))
    assert.deepEqual(lines(22), a)
  } finally {
    clearPrograms()
  }
})
const near = (a: number, b: number) => assert(Math.abs(a - b) < 1e-6, a + ' vs ' + b)
const locate = (p: Project, id: string, name: string, at: number) => {
  const layer = requireFrame(p, at).p.layers.find((l) => l.id === id)!
  return partFrames.get(layer)!.points.get(name)!.world
}
const paths = [{ d: 'M0 0H54V92H0Z', fill: '#543381' }]
test('foot pivots survive mirror, rotation, travel, switching the alignment point and changing only the landing key', () => {
  const p = execute(blank('动作', 240, 180, 50), [
    { op: 'drawing', id: 'a', points: { 脚: [2, 80], 手: [12, 50] }, paths },
    { op: 'drawing', id: 'b', points: { 脚: [22, 70], 手: [17, 18] }, paths },
    {
      op: 'swap',
      art: 'a',
      layer: 'figure',
      create: '她',
      align: '脚',
      frame: 0,
      rotation: 90,
      flip: true,
      size: 200,
      position: [100, 100],
      route: [
        [0, 0, 0],
        [8, 16, 0],
      ],
    },
    { op: 'swap', art: 'b', layer: 'figure', align: '手', frame: 12 },
    {
      op: 'perform',
      art: 'a',
      layer: 'figure',
      align: '脚',
      frame: 30,
      position: [60, 80],
      still: true,
      route: [
        [0, 5, 0],
        [20, 15, 25],
      ],
      lift: 50,
    },
  ]).p
  const hand = locate(p, 'figure', '手', 10)
  near(hand.x, 176)
  near(hand.y, 80)
  assert.deepEqual(locate(p, 'figure', '手', 12), hand)
  assert.deepEqual(locate(p, 'figure', '脚', 32), { x: 60, y: 80 })
  const moved = execute(p, { op: 'perform', layer: 'figure', from: 30, frame: 34, position: [66.000015, 79] }).p
  const card = moved.layers[1].live!.cards!.at(-1)!
  assert(card.still)
  assert.equal(card.art, 'a')
  assert.equal(card.t, 34)
  near(locate(moved, 'figure', '脚', 44).x, 66.000015)
  projectSpec.parse(moved)
})
test('changing the shared song moves every bound action, including trimmed, fast and reversed shots', () => {
  const a = blank('整片', 1280, 720, 160, 20)
  a.layers[0].id = 'hand'
  const p = execute(a, [
    { op: 'film', fps: 30 },
    {
      op: 'beats',
      film: true,
      beats: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      lines: [{ id: '三', s: [12, 16], m: '晴天' }],
    },
    { op: 'key', layer: 'hand', frame: { line: '三', char: 1 }, value: 42.000001, channel: 'x' },
  ]).p
  const clip = duplicateClip(p, '特写', 0, false)
  const q = execute(clip, [
    { op: 'beats', inherit: true, start: 1.5 },
    { op: 'shot', id: 'fast', songStart: 1, from: 5, to: 130, speed: 2 },
    { op: 'shot', id: 'reverse', songStart: 2, from: 0, to: 110, speed: 1.5, reverse: true },
  ]).p
  const result = execute(q, { op: 'beats', film: true, line: '三', char: 1, slot: 13 }).p
  near(result.layers[0].x.keys.at(-1)!.t, 35)
  near(clipProject(result, 'main').layers[0].x.keys.at(-1)!.t, 65)
  for (const [id, frame, source] of [
    ['fast', 67.5, 95],
    ['reverse', 37.5, 71.5],
  ] as const) {
    const view = productionView(result, { shot: id })
    const q = shotFrame(view, frame)
    near(q.t, source)
    near(q.p.layers[0].x.keys.find((k) => !!k.when)!.t, source)
    near(clockAt(q.p, q.t).slot!, 13)
    near(timeOf(score(q.p)!, { beat: 3.25 }, q.p.fps), source)
  }
})
test('local timing, force and timed wire events survive scaling, copying and dropping a clip', () => {
  const p = execute(blank('台阶', 180, 120, 72, 24), [
    { op: 'beats', beats: [0, 0.5, 1, 1.5, 2, 2.5, 3] },
    { op: 'drawing', id: 'actor', points: { 脚: [10, 80], 指: [70, 33] }, paths },
    { op: 'swap', art: 'actor', layer: 'actor', create: '演员', align: '脚', frame: 0 },
    {
      op: 'perform',
      art: 'actor',
      layer: 'actor',
      align: '脚',
      frame: { beat: 2 },
      position: [65, 80],
      lift: 20,
    },
    { op: 'anchor', layer: '图层 1', name: '钉', position: [160, 28] },
    {
      op: 'cord',
      layer: 'thread',
      create: '金线',
      start: { layer: 'actor', point: '指' },
      end: { layer: '图层 1', point: '钉' },
      length: 130,
      ground: [
        [0, 50],
        [100, 50],
        [100, 80],
        [180, 80],
      ],
      pulses: [{ beat: 3 }],
      widths: Array.from({ length: 16 }, (_, i) => 18 - i),
      strands: [{ at: 0.3, width: 1, color: '#333366' }],
    },
    { op: 'key', layer: 'thread', channel: 'length', frame: 0, value: 150, ease: 'linear' },
    { op: 'key', layer: 'thread', channel: 'length', frame: { beat: 4 }, value: 90 },
    { op: 'key', layer: 'thread', channel: 'floor', frame: 0, value: 93, ease: 'linear' },
    { op: 'key', layer: 'thread', channel: 'floor', frame: { beat: 4 }, value: 49 },
    { op: 'grade', id: 'grade', layers: ['actor'], outline: 4 },
  ]).p
  const c = cordAt(p.layers[2].live!.cord!, 24)
  near(c.length, 120)
  near(floorAt(c, 99), 50)
  near(floorAt(c, 102), 71)
  const layer = requireFrame(p, 24).p.layers[2]
  assert.equal(layer.cells[0].paths.length, 2)
  const wire = wires.get(layer)!
  assert(wire.points.every((v) => v.y <= floorAt(c, v.x) + 1e-7))
  const next = produce(p, (d) => scaleTime(d, 144))
  const r = duplicateClip(next, '背面', 12, false)
  assert.equal(r.layers[1].live!.cards![1].t, 48)
  assert.equal(r.layers[2].live!.cord!.pulses![0].t, 72)
  const moved = execute(r, { op: 'beats', index: 2, seconds: 2.125 }).p
  assert.equal(moved.layers[1].live!.cards![1].t, 51)
  assert.equal(moved.production!.flat!.grades.length, 2)
  const kept = removeClip(moved)
  assert.equal(kept.production!.flat!.grades.length, 1)
  assert.equal(kept.production!.flat!.drawings.length, 1)
  assert.equal(kept.layers[1].live!.cards![1].t, 48)
  projectSpec.parse(kept)
})
test('sequential brushes warm missing historical anchors on sparse seeks and invalidate earlier input edits', async () => {
  await initPrograms()
  try {
    const q = execute(blank('程序', 300, 220, 24, 24), [
      { op: 'anchor', layer: '图层 1', name: '落点', position: [0, 1] },
      { op: 'key', layer: '图层 1', channel: 'x', frame: 0, value: 0, ease: 'linear' },
      { op: 'key', layer: '图层 1', channel: 'x', frame: 20, value: 20 },
      { op: 'module', id: 'count', code: 'let total=0;' },
      {
        op: 'program',
        layer: 'count',
        create: '累计',
        sequence: true,
        inputs: { a: { layer: '图层 1', point: '落点' } },
        modules: ['count'],
        code: 'function draw(c,f,p){total+=c.anchor("a")[0]; c.point("逐帧和",total,f)}',
      },
    ]).p
    clearPrograms()
    near(locate(q, 'count', '逐帧和', 10).x, 55)
    near(locate(q, 'count', '逐帧和', 2).x, 3)
    near(locate(q, 'count', '逐帧和', 5.5).x, 20.5)
    near(locate(q, 'count', '逐帧和', 11).x, 66)
    const edited = execute(q, {
      op: 'key',
      layer: '图层 1',
      channel: 'x',
      frame: 1,
      value: 10,
      ease: 'linear',
    }).p
    near(locate(edited, 'count', '逐帧和', 1).x, 10)
  } finally {
    clearPrograms()
  }
})
