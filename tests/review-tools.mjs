import { lab } from './production-harness.mjs'
import { request } from '../bridge/client.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import sharp from 'sharp'
const h = await lab('lens-tools'),
  { edit, cli, dest, query } = h
process.env.LILT_PROFILE = h.dir
const preview = async (time, ...extra) => {
  await cli('frame', '--out', dest('test.png'), '--time', time, '--overwrite', ...extra)
  return sharp(dest('test.png')).ensureAlpha().raw().toBuffer()
}
const px = (bytes, x = 101, y = 75) => [...bytes.subarray((y * 240 + x) * 4, (y * 240 + x) * 4 + 4)]
const body = (change = '') =>
  'function draw(c,f){c.fillStyle="#ff33aa";c.fillRect(20,70,210,10);c.point("A",104,75);' + change + '}'
const cover =
  'function draw(c,f){c.part("guard",()=>{c.fillStyle="#1122ff";c.fillRect(40+20*f,66,12,20)});c.part("wrist",()=>{c.fillStyle="#00aa00";c.fillRect(170,68,18,18)});c.point("B",44+20*f,75)}'
try {
  await cli('new', '检查', '--width', 240, '--height', 140, '--frames', 7, '--fps', 24)
  const cmd = { op: 'program', layer: 'line' }
  await edit([
    { ...cmd, create: '线', code: body() },
    { op: 'program', layer: 'top', create: '上层', code: cover },
  ])
  const a = await cli('hit', '--x', 101, '--y', 75, '--time', 3)
  assert.equal(a.hits[0].layer, 'top')
  assert.equal(a.hits[0].part, 'guard')
  assert.equal(a.hits[0].order, 1)
  assert.equal(a.hits[1].layer, 'line')
  assert.equal(a.hits[0].lastEdit.revision, a.revision)
  const original = await preview(3)
  assert.deepEqual(px(original), [17, 34, 255, 255])
  const hidden = await preview(3, '--layer', 'top', '--part', 'guard', '--preview', 'hide')
  assert.deepEqual(px(hidden), [255, 51, 170, 255])
  assert.deepEqual(px(hidden, 175), [0, 170, 0, 255])
  assert.equal((await cli('status')).revision, a.revision)
  const face = await preview(3, '--layer', 'top', '--brush', 1)
  assert.equal(px(face)[3], 0)
  assert.equal(px(face, 175)[3], 255)
  const rules = [
    {
      id: 'touch',
      kind: 'touch',
      a: { layer: 'line', point: 'A' },
      b: { layer: 'top', point: 'B' },
      px: 1,
      from: 2,
      to: 5,
      except: [{ from: 2, to: 3, reason: 'passing' }],
    },
    { id: 'avoid', kind: 'separate', a: { layer: 'line' }, b: { layer: 'top', part: 'guard' }, from: 1, to: 5 },
    {
      id: 'air',
      kind: 'gap',
      a: { layer: 'top', part: 'wrist' },
      b: { layer: 'top', part: 'guard' },
      px: 5,
      from: 5,
      to: 7,
    },
    { id: 'text', kind: 'readable', a: { layer: 'line' }, from: 3, to: 4 },
  ]
  await fs.writeFile(dest('rules.json'), JSON.stringify(rules))
  const rep = await cli('check', '--contacts', dest('rules.json'), '--montage', dest('detail.png'))
  assert.equal(rep.rules[0].failed, 1)
  assert.equal(rep.rules[0].ignored, 1)
  assert.equal(rep.rules[0].worst.frame, 4)
  assert.equal(rep.rules[0].worst.distance, 20)
  assert.equal(rep.rules[1].failed, 4)
  assert.equal(rep.rules[2].failed, 1)
  assert.equal(rep.rules[3].worst.b.layer, 'top')
  assert((await fs.stat(dest('detail.png'))).size > 0)
  await edit({
    op: 'effect',
    type: 'mask',
    source: 'top',
    sourcePart: 'guard',
    layers: ['line'],
    inverted: true,
  })
  const at = await preview(3, '--layer', 'line')
  assert.equal(px(at)[3], 0)
  assert.equal(px(at, 175)[3], 255)
  assert.equal(px(await preview(2, '--layer', 'line'))[3], 255)
  assert.equal(px(await preview(4, '--layer', 'line'))[3], 255)
  await edit({ op: 'program', layer: 'top', code: cover.replaceAll('20*f', '20*(f-2)') })
  assert.equal(px(await preview(3, '--layer', 'line'))[3], 255)
  assert.equal(px(await preview(5, '--layer', 'line'))[3], 0)
  await cli('save', dest('base.lilt'))
  await cli('open', dest('base.lilt'))
  assert.equal(px(await preview(5, '--layer', 'line'))[3], 0)
  console.log('Stack, temporary isolation, contact rules and moving part matte OK')
  const start = await cli('state')
  const proposal = async (test) =>
    request({
      cmd: 'edit',
      revision: start.revision,
      documentId: start.documentId,
      guard: { layer: 'line', from: 3, to: 4 },
      payload: [{ ...cmd, code: body(test) }],
    })
  const blocked = await proposal('if(f>=3)c.circle(22,24,7,"#fff")').catch((e) => e)
  assert.equal(blocked.code, 'LILT_OUTSIDE_RANGE')
  assert.deepEqual(blocked.details.guard.outside, { count: 3, first: 4, last: 6 })
  assert.equal((await cli('state')).revision, start.revision)
  const clean = await proposal('if(f===3)c.circle(22,24,7,"#fff")')
  assert.equal(clean.guard.outside.count, 0)
  const diff = await cli(
    'compare',
    dest('base.lilt'),
    'current',
    '--allow',
    '3,4',
    '--layer',
    'line',
    '--region',
    '0,0,90,70',
  )
  assert(diff.changed > 0 && !diff.guard.outside.count)
  // A baseline provided as a separate file must protect the entire interval.
  const proposalFile = dest('change.json')
  const guarded = async (x) => {
    await fs.writeFile(proposalFile, JSON.stringify([{ ...cmd, code: body(x) }]))
    const state = await cli('status')
    return cli(
      'edit',
      proposalFile,
      '--layer',
      'line',
      '--allow',
      '3,4',
      '--baseline',
      dest('base.lilt'),
      '--revision',
      state.revision,
      '--document',
      state.documentId,
    )
  }
  await assert.rejects(guarded('if(f===4)c.circle(22,20,7,"#fff")'), /LILT_OUTSIDE_RANGE/)
  const drift = await guarded('c.fillStyle="#fff";c.fillRect(19,-100.000000001,1,1)')
  assert.equal(drift.guard.geometryOnly.count, 6)
  assert.equal(drift.guard.outside.count, 0)
  await edit({
    op: 'program',
    layer: 'chars',
    create: '文字',
    code: 'function draw(c,f){c.text("A",10,110,24,"#123")}',
    glyphs: { font: 'arial.ttf', text: 'A' },
  })
  const glyphs = async () => (await query('programs', '--layers', 'chars', '--full'))[0].program.glyphs.outlines
  const old = await glyphs()
  const r = await edit({
    op: 'program',
    layer: 'chars',
    appendGlyphs: true,
    glyphs: { font: 'arial.ttf', text: 'B字', fallback: 'msyh.ttc' },
  })
  const now = await glyphs()
  assert.deepEqual(old[0], now[0])
  assert.equal(now.length, 3)
  assert.equal(r.results[0].fallbacks[0].char, '字')
  await edit({ op: 'program', layer: 'chars', appendGlyphs: true, glyphs: { text: 'C' } })
  assert.deepEqual((await glyphs()).slice(0, 3), now)
  console.log('Guard refused out-of-window edits atomically; correct range and appended outlines OK')
  const text =
    'function draw(c,f){c.fillStyle="#cccccc";c.fillRect(0,0,200,140);c.text("OO",24,110,90,"#001122");c.part("cap",()=>{c.fillStyle="#ff6633";c.fillRect(f<2?50:27,72,10,6)})}'
  await edit({
    op: 'program',
    layer: 'plate',
    create: '读数',
    code: text,
    glyphs: { font: 'arial.ttf', text: 'O' },
  })
  const cell = await preview(0, '--layer', 'plate', '--glyph', 0)
  assert.equal(px(cell, 55, 75)[3], 0)
  assert.equal(px(cell, 33, 75)[3], 255)
  const atGlyph = await cli('hit', '--time', 0, '--x', 33, '--y', 75)
  assert.equal(atGlyph.hits[0].glyph, 0)
  const readRule = { id: 'glyph', kind: 'readable', a: { layer: 'plate', glyph: 0 }, from: 0, to: 4 }
  await fs.writeFile(dest('type.json'), JSON.stringify([readRule]))
  const review = (await cli('check', '--contacts', dest('type.json'))).rules[0]
  assert.equal(review.failed, 2)
  assert.equal(review.first, 2)
  assert.equal(review.worst.b.part, 'cap')
  assert.equal(review.worst.b.stroke, 3)
  console.log('Readability measures exact ink, excludes holes and reports same-layer occluders')
} finally {
  await h.close()
}
