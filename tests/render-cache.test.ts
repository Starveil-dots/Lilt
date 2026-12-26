import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import fs from 'node:fs/promises'
import { join, dirname } from 'node:path'
import test from 'node:test'
const require = createRequire(import.meta.url)
const { RenderCache } = require('../desktop/render-cache.cjs')
const { sweepEmpty } = require('../desktop/render-temp.cjs')

const shot = (c: string) => c.repeat(96) + '.mp4'
const vector = (c: string) => c.repeat(96) + '.0000000000000000.vec'
const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  )
const scratch = '01234567-1234-1234-1234-123456789abc'
async function folder() {
  const path = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'Lilt-cache-unit-')))
  assert.equal(dirname(path), await fs.realpath(tmpdir()))
  return {
    path,
    async remove() {
      // On Windows an unlinked cache file can briefly delay directory removal.
      assert.equal(await fs.realpath(path), path)
      await fs.rm(path, { recursive: true, maxRetries: 5, retryDelay: 80 })
    },
  }
}
async function seed(cache: InstanceType<typeof RenderCache>, name: string, bytes = 100) {
  const video = name.endsWith('.mp4')
  const file = join(video ? cache.shots : cache.vectors, name)
  await fs.writeFile(file, 'x', { flag: 'wx' })
  await fs.truncate(file, bytes)
  if (video) await fs.writeFile(file + '.meta', '{}')
  cache.track(name, file, bytes + (video ? 2 : 0), Date.now(), video)
  return file
}

test('after delivery: release old edits without losing interrupted, pinned or alternate outputs', async () => {
  const dir = await folder()
  try {
    const first = new RenderCache(dir.path)
    await first.ready()
    const old = await seed(first, shot('a'))
    const alternate = await seed(first, shot('b'))
    const partial = await seed(first, shot('c'))
    await first.complete('mp4:none:film', [shot('a')])
    await first.complete('mp4:zh:film', [shot('b')])
    const cache = new RenderCache(dir.path)
    await cache.ready()
    const current = await seed(cache, shot('d'))
    const stats = await cache.complete('mp4:none:film', [shot('d')])
    assert.equal(stats.reclaimed, 102)
    assert.equal(await exists(old), false)
    assert.equal(await exists(old + '.meta'), false)
    await cache.complete('mp4:none:shot', [shot('b')])
    for (const file of [alternate, partial, current]) assert(await exists(file))
    await cache.manage({ afterRender: 'clear' })
    cache.use(shot('b'), true)
    await cache.complete('mp4:none:film', [shot('d')])
    assert.equal(await exists(current), false)
    assert(await exists(alternate))
    cache.pinned.clear()
    const reopened = new RenderCache(dir.path)
    assert.equal((await reopened.manage()).afterRender, 'clear')
    await reopened.complete('mp4:zh:film', [shot('b')])
    assert.equal(await exists(alternate), false)
    assert(await exists(partial))
    assert.equal((await reopened.manage()).shots, 1)
  } finally {
    await dir.remove()
  }
})

test('hot budget is separate from working limit; transient reads do not disable video reuse', async () => {
  const dir = await folder()
  try {
    const cache = new RenderCache(dir.path)
    await fs.writeFile(cache.file, '{"limitMB":512}')
    const info = await cache.manage()
    assert.equal(info.afterRender, 'auto')
    assert.equal(info.limitMB, 512)
    assert.equal(info.retainMB, 128)
    const a = await seed(cache, vector('1'), 128 * 1024 * 1024)
    const film = await seed(cache, shot('a'))
    assert((await cache.manage()).bytes > info.retainMB * 1024 * 1024)
    await cache.complete('mp4:none:action', [shot('a')])
    assert.equal(await exists(a), false)
    assert(await exists(film))
    const preview = await seed(cache, vector('2'), 128 * 1024 * 1024)
    assert.equal(await cache.vector('vector-settle'), 128 * 1024 * 1024)
    assert.equal(await exists(preview), false)
    assert(await exists(film))
    const key = () => cache.vector('vector-key', 'transient', 'test')
    assert.equal((await key()).writable, false)
    await cache.manage({ afterRender: 'keep' })
    assert.equal((await key()).writable, true)
    await seed(cache, shot('b'))
    await cache.complete('mp4:none:action', [shot('b')])
    assert.equal((await cache.manage()).shots, 2)
    await assert.rejects(cache.manage({ afterRender: 'oops' }))
    assert.equal((await cache.manage({ limitMB: 256 })).afterRender, 'keep')
    assert.equal((await cache.manage({ action: 'clear' })).bytes, 0)
    assert.equal((await new RenderCache(dir.path).manage()).limitMB, 256)
  } finally {
    await dir.remove()
  }
})

test('startup and transport cleanup: ignore unknown, nonempty, fresh and linked files; never cross a junction', async () => {
  const dir = await folder()
  try {
    const cache = new RenderCache(dir.path)
    await fs.mkdir(cache.shots)
    const names = ['.tmp.mp4', '.final.mov', '.ffconcat', '.wav', '.partial'].map((ext) => scratch + ext)
    for (const name of [...names, 'leave.mov', 'review.lilt']) await fs.writeFile(join(cache.shots, name), 'x')
    await cache.ready()
    assert.deepEqual((await fs.readdir(cache.shots)).sort(), ['leave.mov', 'review.lilt'])
    const tmp = (ext: string) => join(dir.path, '.lilt-' + scratch + '.' + ext)
    const stale = tmp('partial'),
      live = tmp('mp4'),
      recover = tmp('mov'),
      target = tmp('gif')
    for (const file of [stale, live, recover, target]) {
      await fs.writeFile(file, file === recover ? 'recover me' : '')
      if (file !== live) await fs.utimes(file, new Date(0), new Date(0))
    }
    await sweepEmpty(dir.path, target)
    assert.equal(await exists(stale), false)
    assert(await exists(live))
    assert(await exists(target))
    assert.equal(await fs.readFile(recover, 'utf8'), 'recover me')
    const unsafe = new RenderCache(join(dir.path, 'other'))
    await fs.mkdir(join(dir.path, 'other'))
    await fs.symlink(cache.shots, unsafe.shots, 'junction')
    const outside = join(cache.shots, names[0])
    await fs.writeFile(outside, 'untouched')
    await assert.rejects(unsafe.manage({ action: 'clear' }), /链接/)
    assert.equal(await fs.readFile(outside, 'utf8'), 'untouched')
    await fs.unlink(unsafe.shots)
  } finally {
    await dir.remove()
  }
})
