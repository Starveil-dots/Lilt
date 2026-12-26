import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { blank } from '../src/core/model'
import { beginDrawing, extendDrawing, drawingFrame, drawingEnd } from '../src/core/drawing'
import { applyPlan, planSpec } from '../src/core/plan'

const { operationReader, readStream } = createRequire(import.meta.url)('../desktop/stream.cjs')
test('replaying paths, pixels and decimal frames never mutates the final project', () => {
  const p = blank('原画', 400, 400, 96)
  const focus = { selected: p.layers[0].id, time: 3.75 }
  const op = planSpec.parse({
    title: '树',
    operations: [
      {
        op: 'layer',
        name: '树',
        id: 'tree',
        paths: [
          { d: 'M2 2L33 8L44 3Z', fill: '#ffccee' },
          { d: 'M2 2L4 9L64 2Z', fill: '#224466' },
        ],
      },
      {
        op: 'draw',
        layer: 'tree',
        frame: 4.625,
        paths: [
          { d: 'M222.1472 42L277 81L44 36Z', fill: '#ffccee' },
          { d: 'M256 267L499 77L64 266Z', fill: '#224466' },
        ],
      },
      {
        op: 'pixels',
        layer: 'tree',
        frame: 0,
        x: 1,
        y: 1,
        unit: 1,
        rows: ['aa.', 'ba.', 'aa.'],
        palette: { a: '#816377', b: '#639865' },
      },
      {
        op: 'keys',
        layer: 'tree',
        tracks: {
          rotation: [
            [2.3, 0],
            [14.1, 8.4],
          ],
        },
      },
    ],
  })
  const d = extendDrawing(beginDrawing(p, focus), op)
  assert.equal(d.count, 8)
  assert.equal(drawingFrame(d, 0).p, p)
  assert.equal(drawingFrame(d, 1).p.layers[1].cells[0].paths.length, 1)
  assert.equal(drawingFrame(d, 3).p.layers[1].cells[1].paths.length, 3)
  assert.equal(drawingFrame(d, 3).time, 4.625)
  assert.equal(drawingFrame(d, 5).p.layers[1].cells[0].paths.length, 3)
  assert.equal(drawingFrame(d, 6).p.layers[1].cells[0].paths.length, 4)
  assert.equal(drawingFrame(d, 8).p, drawingEnd(d).p)
  assert.deepEqual(drawingEnd(d).p, applyPlan(p, focus, op).p)
  assert.equal(p.layers.length, 1)
  assert.throws(
    () => extendDrawing(d, { operations: [{ op: 'edit', layer: 'missing', name: 'bad' }] }),
    /第 5 步/,
  )
  assert.equal(d.steps.length, 4)
})
test('stream parser waits for complete JSON including nested strings and operation arrays', () => {
  const received: unknown[] = []
  const feed = operationReader((ops: unknown[]) => received.push(...ops))
  const ops = [
    { op: 'layer', paths: [{ d: 'name ] { " \\ …' }] },
    { op: 'ellipse', x: 0.100002 },
  ]
  const text = '```json\n' + JSON.stringify({ title: '层 "operations" [{}', operations: ops }) + '\n```'
  let all = ''
  for (const c of text) all = feed(c)
  assert.equal(all, text)
  assert.deepEqual(received, ops)
})
test('only public drawing operations are emitted on SSE, including split UTF-8; rejects truncation', async () => {
  const text = '{"operations":[{"op":"layer","name":"新层"}]}'
  const ops: unknown[] = []
  const data =
    ': comment\r\n\r\n' +
    ['{"operations":[', text.slice(15)]
      .map(
        (content) =>
          'data: ' +
          JSON.stringify({
            choices: [{ delta: { content, role: 'assistant', other: 'not part of output' } }],
          }) +
          '\n\n',
      )
      .join('')
  const chunks = async function* (s: string) {
    for (const byte of Buffer.from(s)) yield Buffer.from([byte])
  }
  assert.equal(await readStream(chunks(data + 'data: [DONE]\n\n'), (a: unknown[]) => ops.push(...a)), text)
  assert.deepEqual(ops, [{ op: 'layer', name: '新层' }])
  await assert.rejects(
    readStream(chunks(data), () => {}),
    /不完整/,
  )
})
