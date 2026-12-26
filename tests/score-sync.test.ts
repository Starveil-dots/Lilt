import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, projectSpec, scaleTime } from '../src/core/model'
import { value } from '../src/core/motion'
import { execute } from '../src/core/production/edit'
import { productionView, shotFrame, timeline } from '../src/core/production/cuts'
import { filmCacheKey } from '../src/core/production/shot-clock'
import { requireFrame } from '../src/core/production/evaluate'
import { initPrograms } from '../src/core/ink/program'
import { partFrames } from '../src/core/ink/stage'
import { clockAt } from '../src/core/ink/score'
import { samplingTime } from '../src/core/production/timing'
const grid = {
  op: 'beats',
  beats: Array.from({ length: 10 }, (_, i) => i * 0.4),
  lines: [{ id: '歌', s: [4, 8] }],
}
function base() {
  const p = blank('独奏', 480, 270, 192, 60)
  p.layers[0].id = 'hand'
  p.loop = false
  return p
}
test('local numbering survives two shots; inherited cues warn by shot, layer and channel', async () => {
  await initPrograms()
  const setup = execute(base(), [
    grid,
    { op: 'program', layer: 'hand', code: 'function draw(c){c.point("时",c.beat,c.since(1))}' },
    { op: 'key', layer: 'hand', channel: 'x', frame: { beat: 0 }, value: 0 },
    { op: 'key', layer: 'hand', channel: 'x', frame: { beat: 1 }, value: 200 },
    { op: 'shot', id: 'a', to: 48 },
    { op: 'shot', id: 'b', to: 48 },
  ]).p
  const film = execute(setup, { ...grid, film: true })
  assert.deepEqual(
    film.warnings.map((x) => [x.shot, x.index, x.outside, x.example.layer, x.example.channel]),
    [['b', 2, 2, 'hand', 'x']],
  )
  const q = execute(film.p, { op: 'beats', base: 'local' })
  assert.deepEqual(q.warnings, [])
  const view = productionView(q.p, { film: true })
  for (let i = 0; i < 48; i++) {
    const { p, t } = shotFrame(view, i + 48)
    assert.deepEqual(clockAt(p, t), clockAt(setup, i))
    assert.equal(value(p.layers[0].x, t, p), i < 24 ? 0 : 200)
    const l = requireFrame(view, i + 48).p.layers[0]
    assert.equal(partFrames.get(l)!.points.get('时')!.local.y, i - 24)
  }
  for (const t of [72, 144, 168]) assert.equal(Math.floor(clockAt(q.p, t).beat!), t / 24)
  assert.equal(requireFrame(q.p, 3).p.layers[0].x.base, 0)
})
test('cache invalidates the neighbouring interval and referenced out-of-window beats only', () => {
  const p = execute(base(), [
    grid,
    { op: 'shot', id: 'a', to: 48 },
    { op: 'shot', id: 'b', to: 48 },
    { ...grid, film: true },
  ]).p
  const deps = (p: ReturnType<typeof base>) => timeline(p).map((s) => filmCacheKey(p, s, s.start / s.fps))
  const moved = (p: ReturnType<typeof base>, index: number) =>
    execute(p, { op: 'beats', film: true, index, seconds: 0.4 * index + 0.05 }).p
  assert.deepEqual(deps(p), deps(moved(p, 8)))
  assert.deepEqual(deps(p)[0], deps(moved(p, 3))[0])
  assert.notDeepEqual(deps(p)[1], deps(moved(p, 3))[1])
  const q = execute(p, {
    op: 'key',
    layer: 'hand',
    channel: 'x',
    frame: { beat: 6, offset: -100 },
    value: 40,
  }).p
  assert.notDeepEqual(deps(q)[0], deps(moved(q, 6))[0])
})
test('beat edits move camera shake, timed looks, wires and captions; generated first glyph keys hold', () => {
  const p = execute(base(), [
    grid,
    { op: 'style', colors: ['#14121d', '#f6efe4'] },
    { op: 'anchor', layer: 'hand', name: '指', position: [50, 60] },
    { op: 'camera', frame: { beat: 1 }, zoom: 110, shake: { strength: 9, decay: 4 } },
    {
      op: 'effect',
      id: 'e',
      type: 'solid',
      layers: ['hand'],
      color: '#14121d',
      from: { slot: 4 },
      to: { slot: 4, offset: 3 },
    },
    { op: 'grade', id: 'g', invert: true, from: { line: '歌', char: 1 }, to: { beat: 1, offset: 3 } },
    {
      op: 'cord',
      layer: 'h',
      create: '发',
      start: { layer: 'hand', point: '指' },
      from: { beat: 1 },
      to: { beat: 2 },
    },
    {
      op: 'text',
      layer: 'k',
      create: '字',
      text: '缚',
      glyphs: [{ char: '缚', path: 'M0 0H10V10Z', advance: 1000, bounds: [0, 0, 800, 800] }],
    },
    {
      op: 'glyph',
      layer: 'k',
      index: 0,
      frame: { beat: 2 },
      scale: 330,
      dx: 21,
      dy: 11,
      angle: 18,
      ease: 'smooth',
    },
  ]).p
  const q = execute(projectSpec.parse(JSON.parse(JSON.stringify(p))), { op: 'beats', index: 1, seconds: 0.5 }).p
  const cam = q.production!.cameras.main
  assert.deepEqual(
    cam.x.keys.map((v) => v.t),
    [29, 30, 31, 32, 33, 34],
  )
  assert.deepEqual(
    cam.y.keys.map((v) => v.t),
    [29, 30, 31, 32, 33, 34],
  )
  assert.equal(cam.zoom.keys[0].t, 30)
  for (const effect of [q.production!.effects![0], q.production!.flat!.grades[0]])
    assert.deepEqual([effect.from, effect.to], [30, 33])
  assert.equal(q.layers[1].live!.cord!.from, 30)
  const g = q.layers[2].live!.text!.chars[0]
  for (let i = 0; i < 48; i++)
    assert.deepEqual(
      [g.scale, g.dx, g.dy, g.angle].map((k) => value(k, i, q)),
      [100, 0, 0, 0],
    )
  assert.equal(value(g.scale, 48, q), 330)
  const shot = execute(q, [
    { op: 'shot', id: 'one' },
    { op: 'camera', shot: 'one', frame: { beat: 1 }, zoom: 107 },
    { op: 'beats', index: 1, seconds: 0.42 },
  ]).p
  assert.equal(shot.production!.shots[0].camera!.zoom.keys.find((k) => k.v === 107)!.t, 25.2)
  const saved = structuredClone(shot)
  scaleTime(saved, 384)
  assert.equal(saved.layers[1].live!.cord!.from, 50.4)
})
test('extended exposures leave authored keys intact and reject out-of-range steps', () => {
  for (const step of [1, 2, 3, 4, 6, 12]) {
    const p = execute(base(), { op: 'timing', mode: 'expose', from: 0, to: 80, step }).p
    assert.equal(samplingTime(p, p.layers[0], 31), 31 - (31 % step))
    assert.equal(samplingTime(p, p.layers[0], 81), 81)
  }
  for (const step of [0, 13, 1.5])
    assert.throws(() => execute(base(), { op: 'timing', mode: 'expose', from: 0, to: 80, step }))
})
test('nested clip transforms stay scoped and recursion leaves QuickJS able to draw', async () => {
  await initPrograms()
  const code = (body: string) =>
    execute(base(), { op: 'program', layer: 'hand', code: 'function draw(c){' + body + '}' })
  assert.throws(() => code('c.path("M0 0H10V20Z",{fill:"red",foo:1})'), /foo/)
  assert.throws(() => code('function r(n){return n?1+r(n-1):0}r(5000)'), /程序层.*递归过深/)
  const p = code(
    'c.translate(5,8);c.path("M1 1H5V7Z",{fill:"red",clips:[{d:"M1 1H3V6Z",matrix:[1,0,0,1,2,4]}]});c.fillRect(0,0,4,4)',
  ).p
  const shapes = requireFrame(p, 0).p.layers[0].cells[0].paths
  assert.deepEqual(shapes[0].clips![0].matrix, [1, 0, 0, 1, 7, 12])
  assert.equal(shapes[1].clips, undefined)
})
