import { lab } from './production-harness.mjs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const h = await lab('production-io')
const client = new Client({ name: 'lilt-production-io', version: '1' })
const test = async (name, args) => client.callTool({ name, arguments: args })
const call = async (name, args) => {
  const r = await test(name, args)
  assert(!r.isError, r.content[0]?.text)
  return r.content[0]?.text
}
const current = async () => {
  const { documentId, revision } = await h.cli('status')
  return { documentId, revision }
}
const media = h.dest('plate.mp4'),
  noise = h.dest('impact.mp3')
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(h.ai, 'lilt-mcp.cjs')],
      env: h.env,
    }),
  )
  assert.equal(client.getServerVersion().version, '1.13.0')
  const names = (await client.listTools()).tools.map((k) => k.name)
  for (const tool of ['lilt_frames', 'lilt_query', 'lilt_media', 'lilt_audio', 'lilt_flash', 'lilt_edit'])
    assert(names.includes(tool))
  await h.cli('new', '联调', '--width', 320, '--height', 180, '--fps', 60, '--frames', 60)
  const help = await call('lilt_query', {
    topic: 'protocol',
    brief: true,
    id: 'media,program,effect,sound,duck,panel,camera',
  })
  for (const k of [
    'sprite',
    'lighter',
    'gain',
    'duck',
    'split',
    'frame',
    'motion',
    'shutter',
    'hz',
    'freeze',
    'quad',
  ])
    assert(help.includes(k), k)
  assert(!help.includes('resolved?'))
  const run = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { windowsHide: true })
  run(
    '-f',
    'lavfi',
    '-i',
    'color=s=320x180:r=60:c=navy',
    '-frames:v',
    '490',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    media,
  )
  run('-f', 'lavfi', '-i', 'anoisesrc=r=48000:duration=0.2:amplitude=0.08:seed=23', noise)
  const stamp = await current()
  const report = JSON.parse(await call('lilt_flash', { file: media, from: 1, to: 486 }))
  assert.equal(report.frames, 485)
  assert(!report.partial)
  assert.equal(report.total, 0)
  assert.deepEqual(stamp, await current())
  await call('lilt_media', { ...stamp, file: media, layer: 'plate', create: '视频', start: 5 })
  assert((await test('lilt_audio', { ...stamp, file: noise, lane: 'sfx', id: 'stale' })).isError)
  await call('lilt_audio', { ...(await current()), file: noise, lane: 'sfx', start: 3, id: 'hit' })
  await call('lilt_edit', {
    ...(await current()),
    commands: [
      { op: 'sound', id: 'hit', frame: 5, gain: 0.7 },
      {
        op: 'program',
        layer: 'pen',
        create: '颤动',
        code: 'function draw(c,f){c.point("端点",f,30);c.fillStyle="#ff00ff";c.fillRect(f,30,5,5)}',
      },
      { op: 'effect', type: 'glow', target: 'frame', radius: 7 },
      { op: 'effect', type: 'motion', layers: ['plate'], shutter: 70, samples: 3 },
    ],
  })
  const query = async (topic, args = {}) => JSON.parse(await call('lilt_query', { topic, ...args })).data
  assert.equal((await query('media', { layers: ['plate'], time: 22 }))[0].sourceFrame, 17)
  assert.equal((await query('audio', { time: 5 })).clips.find((q) => q.id === 'hit').currentGain, 0.7)
  assert.equal(
    (await query('anchors', { layers: ['pen'], from: 9, to: 17, format: 'tsv' })).trim().split('\n').at(-1),
    '16\t16\t30',
  )
  assert((await test('lilt_query', { topic: 'effects', from: 0, to: 30 })).isError)
  assert(
    (
      await test('lilt_library', {
        ...(await current()),
        operation: 'publish',
        id: 'master',
        expected: 0,
        kind: 'shot',
      })
    ).isError,
  )
  const published = JSON.parse(
    await call('lilt_library', {
      ...(await current()),
      operation: 'publish',
      id: 'master',
      expected: 0,
      kind: 'shot',
      embed: true,
    }),
  )
  assert.equal(published.data.version, 1)
  const { content, isError } = await test('lilt_frames', {
    ...(await current()),
    times: [1, 7, 10],
    cols: 3,
    width: 960,
  })
  assert(!isError && content[0].type === 'image')
  console.log(
    'MCP',
    names.length,
    'tools: discovery, help, external flash, stale edit, clip, audio, anchors, embedded master, preview passed',
  )
} finally {
  await client.close()
  await h.close()
}
