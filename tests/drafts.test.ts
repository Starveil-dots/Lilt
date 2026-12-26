import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import test from 'node:test'
import { blank, projectSpec, track } from '../src/core/model'
import { DraftWriter } from '../src/core/drafts'
const { SessionStore } = createRequire(import.meta.url)('../desktop/draft.cjs')
test('changed-only session draft: large audio and untouched ink stay in place, interrupted transaction remains readable', async () => {
  const root = await fs.mkdtempDisposable(join(tmpdir(), 'Lilt-incremental-'))
  try {
    const db = new SessionStore(root.path)
    const p = blank('新建 🎬', 1920, 1080, 80, 24)
    const legacy = JSON.stringify(p)
    await fs.writeFile(db.legacy, legacy, { flag: 'wx' })
    assert.equal(await db.resume(), legacy)
    const bank = Buffer.alloc(18 * 1024 * 1024)
    bank.write('RIFF')
    bank.writeUInt32LE(bank.length - 8, 4)
    bank.write('WAVEfmt ', 8)
    bank.writeUInt32LE(16, 16)
    bank.writeUInt16LE(1, 20)
    bank.writeUInt16LE(1, 22)
    bank.writeUInt32LE(48000, 24)
    bank.writeUInt32LE(96000, 28)
    bank.writeUInt16LE(2, 32)
    bank.writeUInt16LE(16, 34)
    bank.write('data', 36)
    bank.writeUInt32LE(bank.length - 44, 40)
    p.sounds = { take: 'data:audio/wav;base64,' + bank.toString('base64') }
    const l = p.layers[0]
    l.cells = [
      { t: 0, paths: [{ d: 'M3 2L8 9', stroke: '#1a1533' }] },
      { t: 7, paths: [{ d: 'M2 2H8V7Z', fill: '#131613' }] },
    ]
    const writer = new DraftWriter()
    const send = (parts: string, schema: string) => db.save(parts, schema)
    const first = (await writer.write(p, true, send)) as { chars: number; changed: number }
    assert.equal(first.changed, 3)
    const q = { ...p, layers: [{ ...l, x: track(400.12123456789) }] }
    const r = performance.now()
    let renderer = 0
    const second = (await writer.write(q, true, (changed, index) => {
      renderer = performance.now() - r
      return send(changed, index)
    })) as typeof first
    assert.equal(second.changed, 0)
    assert(second.chars < 2000)
    const right = JSON.stringify({ ...q, unsaved: true })
    assert.equal(await db.resume(), right)
    const a = {
      ...q,
      layers: [{ ...l, cells: [l.cells[0], { t: 7, paths: [{ d: 'M1 2H5', stroke: '#bad' }] }] }],
    }
    await assert.rejects(
      writer.write(a, false, (text, index) => {
        const broken = JSON.parse(index)
        broken.links[0] = 123456
        return send(text, JSON.stringify(broken))
      }),
      /缺少引用块/,
    )
    assert.equal(await db.resume(), right)
    const edited = (await writer.write(a, false, send)) as typeof first
    assert.equal(edited.changed, 1)
    assert.equal(await fs.readFile(db.legacy, 'utf8'), legacy)
    const recovered = JSON.parse(await db.resume())
    assert.equal(recovered.unsaved, false)
    assert.deepEqual(projectSpec.parse(recovered), projectSpec.parse(a))
    console.log(
      'First draft chars:',
      first.chars,
      'after motion change:',
      second.chars,
      'renderer:',
      renderer.toFixed(2),
      'ms',
    )
  } finally {
    await root.remove()
  }
})
