import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { lab } from './production-harness.mjs'
import { session } from './harness.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import sharp from 'sharp'

const frames = 6
const probe = (file) =>
  JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,nb_frames,avg_frame_rate',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8', windowsHide: true },
    ),
  ).streams[0]
const validate = (file) => {
  const v = probe(file)
  assert.deepEqual([v.width, v.height, v.nb_frames, v.avg_frame_rate], [320, 180, String(frames), '24/1'])
}
const program = (color) => ({
  op: 'program',
  layer: '图层 1',
  code:
    'function draw(c,f){let a=0;for(let i=0;i<550000;i++)a+=Math.sin(i+f);c.fillStyle="#184562";c.fillRect(0,0,320,180);c.circle(38+f*23,80,23+a*1e-7,"' +
    color +
    '")}',
})
async function idle(profile) {
  for (const part of ['', 'shot-cache', 'vector-cache', 'frames']) {
    const entries = await fs.readdir(path.join(profile, part)).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    assert.deepEqual(
      entries.filter((n) => /^\.lilt-|\.(tmp|final)\.|\.ffconcat$|\.partial$|\.wav$/.test(n)),
      [],
    )
  }
}
async function background() {
  const h = await lab('cleanup-output')
  const { cli, render, edit, dest } = h
  const cache = (...args) => cli('cache', ...args)
  try {
    await cli('new', '缓存与续渲', '--width', 320, '--height', 180, '--fps', 24, '--frames', frames)
    await edit(program('#fab'))
    await cli('note', '--text', '检查运动', '--frame', 2, '--from', 1, '--to', 4, '--region', '15,35,125,100')
    const project = dest('edit.lilt')
    await cli('save', project)
    const before = await fs.readFile(project)
    const c = await cache()
    assert.equal(c.afterRender, 'auto')
    await render('still.png', '--time', 2)
    await cli('sequence', '--out', dest('frames'))
    assert.equal((await fs.readdir(dest('frames'))).length, frames)
    const pixels = async (file) => sharp(dest(file)).ensureAlpha().raw().toBuffer()
    assert((await pixels('still.png')).equals(await pixels('frames/frame_000002.png')))
    assert.equal((await cache()).vectors, c.vectors)
    const first = await cli('render', '--out', dest('movie.mp4'))
    assert.equal(first.cache.encoded.length, 1)
    validate(dest('movie.mp4'))
    assert.equal((await fs.stat(dest('movie.mp4'))).nlink, 1)
    const warm = await cache()
    assert(warm.vectors > 0 && warm.shots === 1 && warm.lastCleanup)
    await assert.rejects(cli('render', '--out', dest('movie.mp4')), /已存在/)
    assert.equal((await render('repeat.mp4')).cache.reused.length, 1)
    await edit(program('#fd4'))
    await render('new.mp4')
    const changed = await cache()
    assert.equal(changed.shots, 1)
    assert(changed.lastCleanup.reclaimed > 0)
    assert.equal((await cli('notes', '--summary')).notes[0].text, '检查运动')
    assert(before.equals(await fs.readFile(project)))
    await idle(h.dir)
    await cache('--after', 'clear')
    await edit(program('#fff'))
    // Destination publication fails after receiving all bytes. Nothing
    // should have acknowledged the new segment yet.
    await fs.mkdir(dest('collision.mp4'))
    await assert.rejects(render('collision.mp4'), /EPERM|EISDIR|EACCES|ENOTEMPTY|EEXIST/)
    const failed = await cache()
    assert(failed.shots >= 2)
    await idle(h.dir)
    const resumed = await render('retry.mp4')
    assert.equal(resumed.cache.reused.length, 1)
    const empty = await cache()
    assert.equal(empty.bytes, 0)
    assert(empty.lastCleanup.reclaimed > 0)
    validate(dest('retry.mp4'))
    await render('alpha.mov')
    validate(dest('alpha.mov'))
    assert.equal((await cache()).bytes, 0)
    await idle(h.dir)
    await cli('save', dest('edited.lilt'))
    await h.close()
    await delay(500)
    await cli('start')
    assert.equal((await cache()).afterRender, 'clear')
    await cli('open', project)
    const note = (await cli('notes', '--summary')).notes[0]
    assert.deepEqual([note.text, note.from, note.to], ['检查运动', 1, 4])
    await cache('--after', 'keep')
    await cli('sequence', '--out', dest('second'))
    assert((await cache()).vectors > 0)
    assert((await pixels('still.png')).equals(await pixels('second/frame_000002.png')))
    await cache('clear', '--after', 'auto')
    const dirs = await fs.readdir(h.dir)
    const bulky = ['Cache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GPUCache', 'GrShaderCache', 'ShaderCache']
    assert.deepEqual(
      dirs.filter((d) => bulky.includes(d)),
      [],
    )
    console.log(
      'CLI: PNG and sequence pixels match, no new vectors; video reuse and replacement; failed delivery resumed, then clear =',
      empty.bytes,
      'B. Projects and ranged notes intact. GPU:',
      first.video.canvas,
      first.video.encoder,
    )
  } finally {
    await h.close()
  }
}

async function desktop() {
  const h = await session('cache-ui', 1320, 850)
  const f = (name) => path.join(h.profile, name)
  try {
    await h.ready()
    const { cli, page, app, click } = h
    await cli('new', '桌面验证', '--width', '320', '--height', '180', '--frames', String(frames), '--fps', '24')
    const s = await cli('status')
    await fs.writeFile(f('stroke.json'), JSON.stringify([program('#fe9')]))
    await cli('edit', f('stroke.json'), '--revision', String(s.revision), '--document', s.documentId)
    await cli('cache', '--after', 'clear')
    await app.evaluate(({ dialog }, dest) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest })
    }, f('ui.mp4'))
    await click('导出')
    await click('MP4 视频')
    await click('导出 MP4')
    await page.waitForFunction(
      () => !document.querySelector('.exportDialog') || document.querySelector('.exportDialog .error'),
      null,
      { timeout: 60000 },
    )
    assert.equal(await page.locator('.exportDialog .error').count(), 0)
    validate(f('ui.mp4'))
    const c = await cli('cache')
    assert(c.lastCleanup.reclaimed > 0)
    assert.equal(c.bytes, 0)
    await idle(h.profile)
    await cli('save', f('reopen.lilt'))
    await cli('open', f('reopen.lilt'))
    await cli('render', '--out', f('still.png'), '--time', '4')
    const pixel = await sharp(f('still.png'))
      .extract({ left: 130, top: 80, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer()
    assert.deepEqual([...pixel], [255, 238, 153])
    assert.deepEqual(
      h.messages.filter((m) => /Error/.test(m)),
      [],
    )
    console.log(
      'Desktop: confirmed file before eviction; 24 fps, 6 frames; editable drawing restored with expected pixel',
    )
  } finally {
    await h.close()
  }
}
if (process.argv.includes('--desktop')) await desktop()
else await background()
