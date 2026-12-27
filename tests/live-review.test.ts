import test from 'node:test'
import assert from 'node:assert/strict'
import { produce } from 'immer'
import { blank, projectSpec, scaleTime } from '../src/core/model'
import { duplicateClip } from '../src/core/clips'
import { execute } from '../src/core/production/edit'
import { productionView } from '../src/core/production/cuts'
import { requireFrame } from '../src/core/production/evaluate'
import { preparePanel } from '../src/core/production/panel-edit'
import { panelFrames, panelScene } from '../src/core/production/panel-state'
import { serializeProject } from '../src/core/production/references'
import { paintResults } from '../src/core/ink/stage'
import { initPrograms, skipProgram } from '../src/core/ink/program'
import { fold } from '../src/core/ink/paper'
import { panelPose } from '../src/core/ink/panel-data'
import { readTrails, tableTrails } from '../src/core/production/trail-table'
import { nearest } from '../src/core/production/silhouette'
import { mouthValues } from '../src/core/ink/live-inputs'

test('two-sided curl fixes the material pivot, without reversing back lettering', () => {
  for (const angle of [-0.98, -0.76, -0.26, 0, 0.31, 0.66, 1])
    for (const curl of [-1, 0, 0.7]) {
      const { left, right, local } = fold(angle, curl, [0.23, 0.78])
      assert(Math.abs(local(0.23).u - (Math.abs(angle) > 0.5 ? 0.77 : 0.23)) < 1e-8)
      assert(Math.abs(local(0.23).top) < 1e-8)
      assert(Math.abs(local(left).u) < 1e-8)
      assert(Math.abs(local(right).u - 1) < 1e-8)
    }
})
test('a filtered actor retains all inputs, including off-stage signals and sequence state', async () => {
  await initPrograms()
  const base = blank('层', 120, 80, 12, 12)
  const a = execute(base, [
    {
      op: 'program',
      layer: 'axis',
      create: '轴',
      appearance: { ranges: [{ from: 3, to: 5 }], skipOutside: true },
      code: 'function draw(c,f){c.point("node",f,2)}',
    },
  ]).p
  const driver = a.layers[1]
  assert(skipProgram(a, driver, 7))
  const b = execute(a, {
    op: 'program',
    layer: 'b',
    create: '对齐',
    inputs: { a: { layer: 'axis', point: 'node' } },
    code: 'function draw(c){c.mark("p",c.anchor("a"))}',
  }).p
  assert(!skipProgram(b, b.layers[1], 7))
  assert.deepEqual(paintResults.get(requireFrame(b, 7).p.layers[2])!.stats.p, [7, 2])
  const c = execute(a, { op: 'program', layer: 'axis', sequence: true }).p
  assert(!skipProgram(c, c.layers[1], 7))
  const d = execute(a, { op: 'timing', mode: 'insert', from: 1, length: 1 }).p
  assert.equal(d.layers[1].live!.program!.appearance!.skipOutside, false)
})
test('a frozen cut retains its source clock, subtitle offset, and two windows share data on disk', async () => {
  await initPrograms()
  const scene = execute(blank('源', 200, 120, 24, 12), [
    {
      op: 'program',
      layer: 'dance',
      create: '动作',
      code: 'function draw(c){c.mark("at",[c.frame,c.beat,c.camera.x])}',
    },
    { op: 'shot', id: 'a', from: 0, to: 12 },
    { op: 'shot', id: 'b', from: 12, to: 24 },
    { op: 'film', fps: 24 },
    { op: 'beats', film: true, beats: [0, 0.5, 1, 1.5, 2] },
    { op: 'camera', shot: 'b', frame: 0, x: 10, y: 60, ease: 'linear' },
    { op: 'camera', shot: 'b', frame: 20, x: 110, y: 60 },
  ]).p
  const withTitle = produce(scene, (d) => {
    d.production!.flat!.subtitles = [
      {
        clip: '@film',
        language: 'zh',
        items: [{ from: 1.1, to: 1.3, text: 'A' }],
        font: 'test',
        glyphs: [{ char: 'A', path: 'M0 0H40V80Z', advance: 100, bounds: [0, 0, 40, 80] }],
        size: 30,
        color: '#fff',
        edge: '#000',
        outline: 0,
        bottom: 10,
      },
    ]
  })
  const take = productionView(withTitle, { shot: 'b', language: 'zh' })
  const at = requireFrame(take, 4).p
  const source = at.layers.find((l) => l.id === 'dance')!
  const settings = {
    op: 'panel',
    layer: 'left',
    create: '左',
    source: { text: JSON.stringify(withTitle), shot: 'b', language: 'zh' },
    clock: 'action',
    timeKeys: [
      { frame: 0, source: 0 },
      { frame: 8, source: 8 },
    ],
  }
  const host = blank('输出', 400, 120, 24, 24)
  const left = execute(host, await preparePanel(host, settings)).p
  const both = execute(
    left,
    await preparePanel(left, { op: 'panel', layer: 'right', create: '右', source: { panel: 'left' } }),
  ).p
  const saved = JSON.parse(serializeProject(both))
  assert.equal(saved.windowArt.length, 1)
  const restored = projectSpec.parse(saved)
  const pane = panelFrames.get(requireFrame(restored, 4).p.layers[1])!
  const inner = panelScene(pane).p
  assert(inner.layers.some((l) => l.id === '__lilt_captions'))
  const output = paintResults.get(inner.layers.find((l) => l.id === 'dance')!)!.stats.at
  assert.deepEqual(output, paintResults.get(source)!.stats.at)
  assert.deepEqual(output, [14, 7 / 3, 30])
  const still = duplicateClip(restored, '静帧', 4, true)
  assert.equal(panelPose(still.layers[1].live!.panel!, 15, 24)!.at, 4)
  const stretched = produce(restored, (d) => scaleTime(d, 48))
  assert.equal(panelPose(stretched.layers[1].live!.panel!, 8, 24)!.at, 4)
  saved.windowArt = []
  assert.throws(() => projectSpec.parse(saved), /源版/)
})
test('a manual closure takes precedence over other takes of the same speaker only', () => {
  const p = execute(blank('对白', 100, 100, 18, 12), [
    { op: 'voice', id: 'one', speaker: '甲', values: [0.9, 0.8], closed: [{ from: 3, to: 5 }] },
    { op: 'voice', id: 'two', speaker: '甲', from: 2, values: [0.5, 0.4, 0.6, 0.7] },
    { op: 'voice', id: 'three', speaker: '乙', from: 2, values: [1, 1, 1, 1] },
  ]).p
  assert.deepEqual({ ...mouthValues(p, 4) }, { 甲: 0, 乙: 1 })
  assert.equal(mouthValues(p, 5)['甲'], 0.7)
})
test('trajectory table handles BOM, sparse rows, named axes and malformed data', () => {
  const tab = readTrails('\uFEFFF\t肩X\t肩Y\t腕_X\t腕_Y\t骨盆ΔY\n1\t5\t6\t3\t4\t2\n3\t1\t2\t4\t5\t2')
  assert.equal(tab.from, 1)
  assert.equal(tab.to, 4)
  const [s] = tableTrails(tab, 1, 4, [])
  assert.equal(s.name, '肩')
  assert.deepEqual(s.samples, [{ x: 5, y: 6 }, undefined, { x: 1, y: 2 }])
  assert.equal(tableTrails(tab, 0, 4, ['腕'])[0].samples[3]!.x, 4)
  assert.throws(() => readTrails('F,hX,hY\n3,7,5\n3,7,6'), /重复/)
  assert.throws(() => readTrails('frame,hX,hY\nF2,1,x'), /坐标/)
})
test('two-pass clearance agrees with exhaustive measurement for thin and diagonal silhouettes', () => {
  for (let shift = 0; shift < 14; shift++) {
    const sample = (fn: (x: number, y: number) => boolean) => {
      const points = Array.from({ length: 23 * 17 }, (_, i) => [i % 23, Math.floor(i / 23)]).filter(([x, y]) =>
        fn(x, y),
      )
      const data = new Uint8Array(23 * 17)
      for (const [x, y] of points) data[y * 23 + x] = 1
      return { data, points, count: points.length, w: 23, h: 17 }
    }
    const a = sample((x, y) => x === Math.floor(0.4 * y) && y >= shift)
    const b = sample((x, y) => x === 22 - y && y <= 16 - shift)
    const actual = nearest(a, b)!
    const expected = Math.min(
      ...a.points.flatMap(([x, y]) => b.points.map(([u, v]) => Math.hypot(x - u, y - v))),
    )
    assert(Math.abs(Math.max(0, expected - 1) - actual.gap) < 1e-8)
  }
})
