import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, projectSpec } from '../src/core/model'
import { execute } from '../src/core/production/edit'
import { requireFrame } from '../src/core/production/evaluate'
import { finishes } from '../src/core/ink/grade'
import { labelMarks } from '../src/core/ink/letters'
import { initPrograms } from '../src/core/ink/program'
import { flashMonitor } from '../src/core/ink/flash'
import { cropAt } from '../src/core/ink/crop'
import { flattenPath } from '../src/core/ink/letters'

function base() {
  const p = blank('墨', 640, 480, 144, 60)
  p.layers[0].id = 'ink'
  return p
}
const style = { op: 'style', colors: ['#14121d', '#f6efe4', '#d93829', '#f0b63a'] }
const grid = { op: 'beats', beats: [0, 0.4, 0.8, 1.2, 1.6, 2] }
test('inversion swaps layer and path modes opt-in only; group crop keys retime', async () => {
  await initPrograms()
  const p = base()
  p.layers[0].blend = 'multiply'
  const setup = execute(p, [
    style,
    grid,
    {
      op: 'program',
      layer: 'ink',
      code: `function draw(c){
    c.globalCompositeOperation="screen";c.fillStyle="#14121d";c.fillRect(0,0,640,480);
    c.globalCompositeOperation="multiply";c.circle(200,200,70,"#f6efe4")
  }`,
    },
    { op: 'grade', id: 'negative', invert: true, blend: true, from: { beat: 1 }, to: { beat: 1, offset: 3 } },
    { op: 'grade', id: 'cut', clipPath: 'M0 0H600V300Z', frame: 0 },
    { op: 'grade', id: 'cut', clipPath: 'M0 0H200V300Z', frame: { beat: 1 } },
  ]).p
  const at = (t: number) => requireFrame(setup, t).p.layers[0]
  const mapped = at(24)
  assert.equal(mapped.blend, 'screen')
  assert.deepEqual(
    mapped.cells[0].paths.map((s) => [s.blend, s.fill]),
    [
      ['multiply', '#f6efe4'],
      ['screen', '#14121d'],
    ],
  )
  assert.equal(at(27).blend, 'multiply')
  const legacy = execute(setup, { op: 'grade', id: 'negative', blend: false }).p
  assert.equal(requireFrame(legacy, 24).p.layers[0].blend, 'multiply')
  const path = finishes.get(at(12))!.cuts[0]
  assert.equal(flattenPath(path)[1].x, 400)
  const q = execute(setup, { op: 'beats', index: 1, seconds: 0.5 }).p
  assert.equal(q.production!.flat!.grades[1].clipKeys![1].t, 30)
  assert.equal(cropAt(q.production!.flat!.grades[1].clipKeys, 30), 'M0 0H200V300Z')
})
test('vertical path text stays upright, respects align, tracking and span; legacy layout survives reload', () => {
  const glyphs = [...'断弦'].map((char) => ({
    char,
    advance: 1000,
    path: 'M0 0H700V-900H0Z',
    bounds: [0, -900, 700, 0],
  }))
  const q = execute(base(), {
    op: 'text',
    create: '字',
    layer: 'k',
    text: '断弦',
    glyphs,
    vertical: true,
    tracking: 20,
    size: 40,
    pop: 0,
    guide: 'M300 0V400',
    tangent: true,
    span: [0.2, 0.8],
    align: 'start',
  }).p
  const marks = (p: typeof q) => labelMarks.get(requireFrame(p, 0).p.layers[1])!
  const y = (p: typeof q) => marks(p).map((x) => Math.round(x.center!.y))
  assert.deepEqual(y(q), [100, 160])
  assert(Math.abs(marks(q)[0].matrix[1]) < 1e-10)
  for (const [align, want] of [
    ['center', [170, 230]],
    ['end', [240, 300]],
  ]) {
    assert.deepEqual(y(execute(q, { op: 'text', layer: 'k', align }).p), want)
  }
  assert.deepEqual(y(execute(q, { op: 'text', layer: 'k', tracking: 60 }).p), [100, 200])
  const legacy = structuredClone(q)
  delete legacy.layers[1].live!.text!.span
  assert.deepEqual(y(projectSpec.parse(legacy)), [100, 300])
  assert(Math.abs(marks(legacy)[0].matrix[0]) < 1e-10)
})
test('flash screen distinguishes a sliding panel, small highlight, constant red and a red cycle', () => {
  const check = (pixels: (t: number, x: number) => number[]) => {
    const tracker = flashMonitor(64, 36, 60)
    for (let i = 0; i < 120; i++) {
      const bytes = new Uint8ClampedArray(64 * 36 * 4)
      for (let j = 0; j < 64 * 36; j++) bytes.set(pixels(i, j % 64), 4 * j)
      tracker.push(bytes, i)
    }
    return tracker.summary()
  }
  const red = [217, 56, 41, 255],
    white = [246, 239, 228, 255],
    ink = [20, 18, 29, 255]
  const slide = check((t, x) => ((x + 2 * t) % 24 < 12 ? red : white))
  assert.equal(slide.peak, 5)
  assert.equal(slide.red, 5)
  assert.equal(check(() => red).red, 0)
  assert.equal(check((t, x) => (x < 6 && t % 2 ? red : ink)).peak, 0)
  assert.equal(check((t) => (Math.floor(t / 12) % 2 ? red : ink)).red, 2)
  assert.equal(check((t) => (Math.floor(t / 6) % 2 ? white : ink)).red, 0)
})
