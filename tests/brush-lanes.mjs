import { lab } from './production-harness.mjs'
import fs from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { availableParallelism } from 'node:os'
import assert from 'node:assert/strict'

const h = await lab('brush-lanes')
const { cli, dest, render, edit } = h
const pixels = (file) =>
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', dest(file), '-map', '0:v:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
    { windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
  )
const program = (layer, code, options) => ({ op: 'program', layer, create: layer, code, ...options })
const code =
  'function draw(c,f){ c.point("end",f,20); c.fillStyle="#163245"; c.fillRect(0,0,320,180); for(let i=0;i<1800;i++){const k=(i*17+Math.floor(f*3))%317;c.fillStyle=i%2?"#43cda1":"#f98747"; c.fillRect(k,(i*23+f)%177,2,2)} }'
const renderArgs = ['--gpu', 'cpu', '--silent', '--jobs', 1, '--fresh']
const open = async (name, p) => {
  await fs.writeFile(dest(name), JSON.stringify(p))
  await cli('open', dest(name))
}
try {
  await cli('new', '逐帧验收', '--width', 320, '--height', 180, '--fps', 30, '--frames', 60)
  await edit([
    program('pen', code),
    program('follow', 'function draw(c){const u=c.anchor("tip"); c.circle(u.x,u.y,4,"#ffffff")}', {
      inputs: { tip: { layer: 'pen', point: 'end' } },
    }),
    { op: 'module', id: 'clock', code: 'let j=0' },
    program('stateful', 'function draw(c){c.circle(++j,107,3,"#ffff00")}', {
      sequence: true,
      modules: ['clock'],
    }),
    { op: 'timing', mode: 'expose', layers: ['pen'], step: 2, from: 14, to: 28 },
    { op: 'shot', id: 'out', from: 0, to: 30 },
    { op: 'shot', id: 'back', from: 30, to: 60, reverse: true },
  ])
  await cli('save', dest('master.lilt'))
  const master = JSON.parse(await fs.readFile(dest('master.lilt'), 'utf8'))
  await cli('open', dest('master.lilt'))
  const ref = await render('parallel.mp4', ...renderArgs)
  assert.equal(ref.frames, 60)
  if (availableParallelism() >= 4) assert(ref.cache.brushWorkers >= 1)
  assert.equal(ref.cache.localPrograms.find((r) => r.layer === 'pen').calls, 53)
  const same = await render('reuse.mp4', ...renderArgs)
  assert(pixels('reuse.mp4').equals(pixels('parallel.mp4')))
  const coldFilm=structuredClone(master)
  coldFilm.layers.find(l=>l.id==='pen').live.program.code+='\n'
  await open('cuts.lilt',coldFilm)
  const film = await render('film.mp4', ...renderArgs, '--film')
  if(availableParallelism()>=4)assert(film.cache.brushWorkers>=1)
  const linear = structuredClone(master)
  linear.layers.find((l) => l.id === 'pen').live.program.sequence = true
  await open('ordered.lilt', linear)
  const serial = await render('serial.mp4', ...renderArgs)
  assert.equal(serial.cache.brushWorkers, undefined)
  assert(pixels('parallel.mp4').equals(pixels('serial.mp4')))
  await render('ordered-film.mp4', ...renderArgs, '--film')
  assert(pixels('ordered-film.mp4').equals(pixels('film.mp4')))
  console.log(
    'Identical ordered/parallel pixels including holds, reverse shot, driven point and separate sequence;',
    ref.cache.brushWorkers,
    film.cache.brushWorkers,
  )
  // Publishing the serial take superseded the previous action by design.
  // A failed take must leave that most recent confirmed delivery reusable.
  const ready=async()=>(await cli('render','--plan','--gpu','cpu','--silent','--jobs',1)).plan.encodeFrames
  assert.equal(await ready(),0)
  const invalid = structuredClone(master)
  invalid.layers.find((l) => l.id === 'pen').live.program.code = code.replace(
    'c.point',
    'if(f===37)throw Error("test-stop");c.point',
  )
  await open('invalid.lilt', invalid)
  await assert.rejects(render('bad.mp4', ...renderArgs), /test-stop/)
  await assert.rejects(fs.stat(dest('bad.mp4')), { code: 'ENOENT' })
  assert(!(await cli('status')).busy)
  await cli('open',dest('ordered.lilt'))
  assert.equal(await ready(),0)
  console.log('Late brush failure publishes no bad file and preserves ready segments')
} finally {
  await h.close()
}
