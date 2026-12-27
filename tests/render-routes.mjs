import { lab } from './production-harness.mjs'
import { request } from '../bridge/client.cjs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import sharp from 'sharp'
const h = await lab('review-routes')
process.env.LILT_PROFILE = h.dir
const { cli, render, edit, dest } = h
const client = new Client({ name: 'lilt-integration', version: '1' })
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args })
  assert(!r.isError, r.content[0]?.text)
  return r.content
}
const until = async (fn) => {
  for (let i = 0; i < 150; i++) {
    const r = await request({ cmd: 'status' })
    if (fn(r)) return r
    await delay(30)
  }
  throw Error('timeout')
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(h.ai, 'lilt-mcp.cjs')],
      env: { ...h.env },
    }),
  )
  const { tools } = await client.listTools()
  for (const name of ['lilt_frame', 'lilt_frames']) {
    const { region } = tools.find((t) => t.name === name).inputSchema.properties
    assert.equal(region.items.type, 'number')
    assert.equal(region.minItems, 4)
    assert.equal(region.maxItems, 4)
  }
  await cli('new', '核对', '--frames', 32, '--width', 320, '--height', 180, '--fps', 24)
  const code = (x) =>
    'function draw(c,f){ if(f<8||f>=24)return;c.circle(20+f*6+(f===11?' + x + ':0),80,16,"#ff6600")}'
  const layer = 'lead'
  const put = {
    op: 'program',
    layer,
    code: code(0),
    create: '画面',
    appearance: { ranges: [{ from: 8, to: 24 }], skipOutside: true },
  }
  await edit([
    put,
    ...[0, 1, 2, 3].map((i) => ({ op: 'shot', id: 's' + i, name: 'cut' + i, from: i * 8, to: i * 8 + 8 })),
  ])
  const s = await cli('status')
  const times = [5, 8, 11, 13, 14],
    opts = {
      times,
      action: 'main',
      film: true,
      language: 'none',
      width: 800,
      cols: 5,
      documentId: s.documentId,
      revision: s.revision,
    }
  for (const region of [undefined, [0, 10, 200, 140]]) {
    const [image, meta] = await call('lilt_frames', { ...opts, region })
    const info = JSON.parse(meta.text)
    assert.equal(info.documentId, s.documentId)
    assert.equal(info.revision, s.revision)
    for (const [i, t] of times.entries()) {
      const [tile] = await call('lilt_frame', { time: t, film: true, region, max: 160, language: 'none' })
      const a = await sharp(Buffer.from(tile.data, 'base64')).ensureAlpha().raw().toBuffer()
      const b = await sharp(Buffer.from(image.data, 'base64'))
        .extract({ left: 160 * i, top: 0, width: 160, height: info.cellHeight })
        .ensureAlpha()
        .raw()
        .toBuffer()
      assert(a.equals(b))
    }
  }
  for (const region of [
    [0, 0, 1],
    [0, 0, 1, 1, 2],
    [0, 0, 'x', 2],
  ])
    assert((await client.callTool({ name: 'lilt_frames', arguments: { ...opts, region } })).isError)
  const first = await cli('render', '--plan', '--film')
  assert.equal(first.plan.encodeFrames, 32)
  const stamp = { revision: s.revision, documentId: s.documentId, film: true }
  const toolPlan = JSON.parse((await call('lilt_render_plan', stamp))[0].text)
  assert.equal(toolPlan.plan.encodeFrames, 32)
  assert.equal(toolPlan.revision, s.revision)
  const stack = JSON.parse((await call('lilt_hit', { ...stamp, time: 11, x: 86, y: 80 }))[0].text)
  assert.equal(stack.hits[0].layer, layer)
  const check = await call('lilt_contacts', {
    ...stamp,
    rules: [{ kind: 'readable', id: 'first', from: 8, to: 12, a: { layer } }],
    montage: true,
  })
  assert.equal(JSON.parse(check.find((c) => c.type === 'text').text).total, 0)
  assert(check.some((c) => c.type === 'image'))
  await assert.rejects(
    cli('frame', '--sub', 'none', '--language', 'zh', '--out', dest('conflict.png')),
    /不一致/,
  )
  assert.equal((await cli('cache')).shots, 0)
  const cold = await render('a.mp4', '--film')
  assert.equal(cold.cache.emptySummary.skipped, 16)
  assert.equal(
    cold.cache.localPrograms.filter((r) => r.skipped).reduce((n, r) => n + r.calls, 0),
    0,
  )
  await edit({ op: 'program', layer, code: code(15) })
  const future = await cli('render', '--plan', '--film')
  assert.deepEqual(future.plan.encoded, ['s1'])
  assert.equal(future.plan.encodeFrames, 8)
  assert.deepEqual(future.plan.segments[1].reasons, ['program'])
  const hot = await render('b.mp4', '--film')
  assert.deepEqual(hot.cache.encoded, future.plan.encoded)
  const resize = await cli('render', '--plan', '--film', '--width', 640)
  assert(resize.plan.segments.every((item) => item.reasons.includes('settings')))
  const forced = await cli('render', '--plan', '--film', '--fresh')
  assert(forced.plan.segments.every((item) => item.reasons.includes('forced')))
  await edit({ op: 'camera', shot: 's2', frame: 0, x: 159, y: 95, zoom: 104 })
  const camera = await cli('render', '--plan', '--film')
  assert.deepEqual(camera.plan.encoded, ['s2'])
  assert(camera.plan.segments[2].reasons.includes('camera'))
  console.log('MCP, frame equality, visibility windows and shot-level reuse OK')
  await edit({
    op: 'program',
    layer,
    appearance: null,
    code: 'function draw(c,f){let a=0;for(let i=0;i<550000;i++)a+=Math.sin(i+f);c.circle(f+20,40,12+a*1e-8,"#f50")}',
  })
  const inspection = cli('check', '--flat')
  const job = await until((r) => r.task === 'check')
  const queued = request({ cmd: 'frames', payload: { times: [0] }, waitSeconds: 40 }).catch((e) => e)
  await until((r) => r.queuedReads === 1)
  const busy = await client.callTool({ name: 'lilt_frames', arguments: { times: [0], waitSeconds: 0 } })
  assert(busy.isError)
  const err = JSON.parse(busy.content[0].text)
  assert.equal(err.taskId, job.taskId)
  assert.equal(err.task, 'check')
  assert.equal(err.canQueue, true)
  await edit({ op: 'key', layer, channel: 'x', frame: 0, value: 16 })
  assert.equal((await queued).code, 'LILT_STALE')
  assert.equal((await inspection).revision, job.revision)
  const exp = render('fresh.mp4', '--fresh', '--width', 640)
  const now = await until((s) => s.task === 'render')
  const fail = await request({
    cmd: 'edit',
    payload: [{ op: 'key', layer, channel: 'x', value: 5 }],
    revision: now.revision,
  }).catch((e) => e)
  assert.equal(fail.details.taskId, now.taskId)
  assert.equal(fail.details.canQueue, false)
  const sheet = cli(
    'frames',
    '--sheet',
    dest('later.png'),
    '--times',
    '0,1',
    '--wait',
    40,
    '--language',
    'none',
  )
  const [receipt, pic] = await Promise.all([exp, sheet])
  assert.equal(receipt.frames, 32)
  assert.equal(pic.revision, now.revision)
  assert((await fs.stat(dest('later.png'))).size > 0)
  assert.equal((await cli('status')).queuedReads, 0)
  console.log('Structured busy, queued read, version conflict and independent render OK')
} finally {
  await client.close()
  await h.close()
}
