import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, projectSpec, shapeSpec } from '../src/core/model'
import { execute } from '../src/core/production/edit'
import { requireFrame } from '../src/core/production/evaluate'
import { initPrograms, clearPrograms } from '../src/core/ink/program'
import { compatible, morphPath } from '../src/core/morph'
import { needsFloat, readPixels } from '../src/core/precision'
import { resolvePixels } from '../src/core/png'

test('QuickJS preserves fractional ink, independent stroke opacity, blend state and gradient stops through bake', async () => {
  await initPrograms()
  try {
    const p = execute(blank('釉彩', 120, 100, 3), {
      op: 'program',
      layer: 'glaze',
      create: '薄涂',
      code: `function draw(c, f) {
        c.save()
        c.globalCompositeOperation='multiply'
        c.globalAlpha=.4
        c.path("M0 0H80V64Z","rgba(20,80,55,0.008)","rgba(10,60,250,0.0023)",7)
        c.save()
        c.globalCompositeOperation='screen'
        const g=c.createLinearGradient(0,0,80,0)
        g.addColorStop(0,'rgba(60,200,100,0.001)')
        g.addColorStop(1,'#fff')
        c.fillStyle=g
        c.fillRect(0,0,80,30)
        c.restore()
        c.line([0,50],[40,50],'rgba(200,80,60,2e-4)',3)
        c.clearRect(70,0,10,10)
        c.restore()
        c.circle(65+f,40,2,'black')
      }`,
    }).p
    const frame = requireFrame(p, 0)
    assert(needsFloat(frame.p, frame.t))
    const paths = frame.p.layers[1].cells[0].paths
    assert.deepEqual(
      paths.map((s) => s.blend),
      ['multiply', 'screen', 'multiply', undefined, undefined],
    )
    assert.deepEqual(
      [paths[0].alpha, paths[0].fill, paths[0].fillAlpha, paths[0].stroke, paths[0].strokeAlpha],
      [0.4, '#145037', 0.008, '#0a3cfa', 0.0023],
    )
    assert.deepEqual(paths[1].gradient?.stops, [
      [0, '#3cc864', 0.001],
      [1, '#fff'],
    ])
    assert.equal(paths[2].strokeAlpha, 0.0002)
    assert.equal(paths[3].erase, true)
    assert.equal(paths[4].alpha, undefined)
    const baked = execute(p, { op: 'bake', layer: 'glaze' }).p
    const saved = projectSpec.parse(JSON.parse(JSON.stringify(baked)))
    assert.deepEqual(saved.layers[1].cells[0].paths, paths)
    assert(needsFloat(saved, 1))
    assert(!needsFloat(saved, 1, saved.layers[0].id))
    assert(!compatible(paths[0], { ...paths[0], blend: 'screen' }))
    assert.equal(morphPath(paths[0], { ...paths[0], fillAlpha: 0.012 }, 0.5).fillAlpha, 0.01)
    assert.equal(morphPath(paths[1], paths[1], 0.5).gradient?.stops[0][2], 0.001)
    assert.throws(() => shapeSpec.parse({ ...paths[0], blend: 'xor' }))
    assert.throws(() => shapeSpec.parse({ ...paths[0], erase: true }))
    assert.throws(() => shapeSpec.parse({ ...paths[0], fillAlpha: 2 }))
    assert.throws(() => shapeSpec.parse({ ...paths[0], strokeAlpha: -0.1 }))
    for (const src of ['c.globalCompositeOperation="xor"', 'c.path("M0 0H5V5Z",{fill:"red",blend:"xor"})']) {
      assert.throws(
        () => execute(p, { op: 'program', layer: 'glaze', code: 'function draw(c){' + src + '}' }),
        /xor|混合模式/,
      )
    }
  } finally {
    clearPrograms()
  }
})

test('high depth rejects 8-bit backing or readback, quantises only after premultiplied supersampling', () => {
  for (const [type, data] of [
    ['unorm8', new Float16Array(4)],
    ['float16', new Uint8ClampedArray(4)],
  ]) {
    const fake = { getContextAttributes: () => ({ colorType: type }), getImageData: () => ({ data }) }
    assert.throws(() => readPixels(fake as unknown as CanvasRenderingContext2D, 0, 0, 1, 1, true), /浮点/)
  }
  const data = new Float32Array([0.4, 0.5, 0.6, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.8, 0.9, 1])
  const raw = new Uint8Array(8)
  resolvePixels(raw, 8, 0, data, 1, 1, 2, 16, 0)
  const colour = new DataView(raw.buffer)
  for (const [i, n] of [0.6, 0.7, 0.8, 0.375].entries())
    assert(Math.abs(colour.getUint16(i * 2) - n * 65535) <= 1)
})

test('byte supersampling matches the original unassociation at transparent and fractional edges', () => {
  let seed = 12345
  const byte = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24
  const w = 73,
    h = 32,
    left = 5,
    stride = 4 * (w + left + 2) + 1
  for (const aa of [2, 4])
    for (const prefix of [0, 1]) {
      const src = Uint8ClampedArray.from({ length: w * h * aa * aa * 4 }, byte)
      const out = new Uint8Array(stride * h).fill(87)
      const expected = out.slice()
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          let alpha = 0
          const sums = [0, 0, 0]
          for (let j = 0; j < aa; j++)
            for (let i = 0; i < aa; i++) {
              const offset = ((y * aa + j) * w * aa + x * aa + i) * 4
              if (y < 8) src[offset + 3] = 0
              if (y > 15) src[offset + 3] = 255
              const a = src[offset + 3]
              alpha += a
              for (let k = 0; k < 3; k++) sums[k] += src[offset + k] * a
            }
          if (!alpha) continue
          const dest = y * stride + prefix + 4 * (x + left)
          for (let k = 0; k < 3; k++) expected[dest + k] = Math.round(sums[k] * (1 / alpha))
          expected[dest + 3] = Math.round(alpha / aa / aa)
        }
      resolvePixels(out, stride, left, src, w, h, aa, 8, prefix)
      assert.deepEqual(out, expected)
    }
})
