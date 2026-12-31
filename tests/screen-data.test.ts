import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, projectSpec } from '../src/core/model'
import { cameraPose } from '../src/core/production/cuts'
import { execute } from '../src/core/production/edit'
import { serializeProject } from '../src/core/production/references'
import { materialIndex, type Material } from '../src/core/ink/media-data'

test('camera impulses use the output clock, preserve deterministic direction and recover the moving pose', () => {
  const sample = (fps: number, seed = 0, angle = 0) => {
    const original = blank('camera', 320, 180, fps * 2, fps)
    const p = execute(original, {
      op: 'camera',
      frame: 4,
      shake: { strength: 20, hz: 6, rotation: 4, zoom: 6, decay: fps, seed, angle },
    }).p
    const cam = p.production!.cameras.main
    const f = (i: number) => cameraPose(cam, p, i)
    for (const i of [0, 3, 4 + fps, 4 + fps + 1])
      assert.deepEqual(f(i), { x: 160, y: 90, rotation: 0, zoom: 100, follow: undefined, shot: undefined })
    assert.notEqual(f(4).zoom, 100)
    assert.notEqual(f(4).rotation, 0)
    const x = Array.from({ length: fps }, (_, i) => f(i + 4).x - 160)
    return { wave: x, pose: f }
  }
  const a = sample(24, 11)
  const b = sample(60, 11)
  const crossings = (values: number[]) =>
    values.filter((n, i) => n > 0 && values[(i + values.length - 1) % values.length] < 0).length
  assert.equal(crossings(a.wave), 6)
  assert.equal(crossings(b.wave), 6)
  assert.deepEqual(b.wave, sample(60, 11).wave)
  assert.notDeepEqual(b.wave, sample(60, 12).wave)
  for (let i = 0; i < 12; i++) assert(Math.abs(a.wave[i * 2] - b.wave[i * 5]) < 1e-10)
  assert.equal(sample(60, 0, 90).pose(4).y, 110)
  const source = execute(blank('return', 320, 180, 96, 24), [
    {
      op: 'camera',
      frame: 0,
      x: 100,
      y: 125,
      rotation: -20,
      zoom: 98,
      ease: 'bezier',
      curve: [0.12, 0.28, 0.85, 0.7],
    },
    { op: 'camera', frame: 80, x: 250, y: 200, rotation: 33, zoom: 200 },
  ]).p
  assert.throws(() => execute(source, { op: 'camera', shake: { strength: 2, decay: 12, hz: 12 } }), /频率/)
  const result = execute(source, {
    op: 'camera',
    frame: 12,
    shake: { strength: 30, hz: 7, decay: 15, seed: 27, rotation: 4, zoom: 3 },
  }).p
  for (const i of [0, 1, 5, 11, 27, 28, 49, 73, 80, 85]) {
    const before = cameraPose(source.production!.cameras.main, source, i)
    const after = cameraPose(result.production!.cameras.main, result, i)
    for (const key of ['x', 'y', 'rotation', 'zoom'] as const)
      assert(
        Math.abs(after[key] - before[key]) < 1e-4,
        'return ' + key + ' F' + i + ' ' + after[key] + ' ' + before[key],
      )
  }
  const film = execute(source, [
    { op: 'film', fps: 60 },
    { op: 'shot', id: 'single', from: 0, to: 96 },
    { op: 'camera', shot: 'single', frame: 0, shake: { strength: 4, decay: 60, hz: 15 } },
  ]).p
  assert.equal(film.production!.shots[0].camera!.x.keys.filter((k) => k.t < 60).length, 60)
})

test('only projects with incompatible authored features require the new file reader', () => {
  const old = execute(blank('old', 320, 180, 96, 24), {
    op: 'camera',
    frame: 12,
    shake: { strength: 30, hz: 7, decay: 15, seed: 27 },
  }).p
  assert.equal(JSON.parse(serializeProject(old)).version, old.version)
  const modern = execute(old, { op: 'effect', target: 'frame', type: 'split', distance: 5 }).p
  const json = JSON.parse(serializeProject(modern))
  assert.equal(json.version, 5)
  assert.equal(projectSpec.parse(json).production!.effects![0].type, 'split')
  assert.throws(() => projectSpec.parse({ ...json, version: 6 }))
})

test('material sampling uses absolute source time, including fractional cinema rates and gaps', () => {
  const v: Material = {
    source: { kind: 'video', file: 'a.mov', fps: 24000 / 1001, width: 1920, height: 1080, frames: 36000 },
    speed: 1,
    offset: 0,
    start: 4,
    rect: { x: 0, y: 0, w: 320, h: 180 },
    holdLast: false,
  }
  assert.equal(materialIndex(v, 3, 60), undefined)
  for (let i = 0; i < 85000; i++) assert.equal(materialIndex(v, i + 4, 60), Math.floor((i * 400) / 1001))
  assert.equal(materialIndex(v, 90094, 60), undefined)
  assert.equal(materialIndex({ ...v, holdLast: true }, 90094, 60), 35999)
})
