import assert from 'node:assert/strict'
import test from 'node:test'
import { packScan, unpackScan } from '../src/core/ink/scan'
test('lossless preview: literal runs, long flat spans, alpha, short buffers and transitions', () => {
  for (const n of [1, 2, 3, 4, 31, 80, 20000]) {
    for (const spread of [0, 1, 9, 220, 90000]) {
      const words = Uint32Array.from({ length: n }, (_, i) =>
        spread ? Math.imul(Math.floor(i / spread) + 1, 123456789) : i % 4 === 3 ? 0x00ffffff : 0xf1e1d1c1,
      )
      const frame = packScan(words, new Uint32Array(n))
      const out = new Uint32Array(n)
      unpackScan(frame, out)
      assert.deepEqual(out, words)
      if (n > 2000 && spread >= 220) assert(frame.data.length < n * 0.02)
    }
  }
})
