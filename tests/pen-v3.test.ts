import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Project, projectSpec } from '../src/core/model'
import { execute } from '../src/core/production/edit'
import { clearPrograms, initPrograms } from '../src/core/ink/program'
import { requireFrame } from '../src/core/production/evaluate'
import { looks } from '../src/core/production/look'
import { partFrames, paintResults } from '../src/core/ink/stage'
import { windowFlash } from '../src/core/ink/window-flash'
import { startMachine } from '../src/core/ink/machine'

function base(n = 24) {
  const p = blank('笔', 400, 300, n, 24)
  p.layers[0].id = 'pen'
  return p
}
const pen = (code: string, settings = {}) => ({ op: 'program', layer: 'pen', code, ...settings })
const at = (p: Project, t = 0) => requireFrame(p, t).p.layers[0]
const result = (p: Project, t = 0) => paintResults.get(at(p, t))!
test('authoring a layer opts into v3; saving or replacing existing code preserves 1 and 2 unless explicitly upgraded', async () => {
  await initPrograms()
  const code = 'function draw(c){c.beginPath();c.arc(25,25,15,2.7,2.7+Math.PI*2,true);c.fill()}'
  const p = execute(base(), pen(code)).p
  assert.equal(p.layers[0].live?.program?.api, 3)
  assert.equal((result(p).all[0].d.match(/A/g) ?? []).length, 4)
  for (const api of [undefined, 2] as const) {
    const old = structuredClone(p)
    old.layers[0].live!.program!.api = api
    const legacy = execute(old, pen(code + '\n// 保持原版')).p
    assert.equal(legacy.layers[0].live?.program?.api, api)
    assert.deepEqual(result(old).all, result(legacy).all)
    const q = execute(legacy, { op: 'program', layer: 'pen', api: 3 }).p
    assert.deepEqual(result(p).all, result(q).all)
  }
})
test('CTM and clip are captured on path construction; strokes, miter and dashes follow paint state', async () => {
  await initPrograms()
  const p = execute(
    base(),
    pen(`function draw(c){
    c.save();c.translate(64,40);c.beginPath();c.rect(0,0,80,50);c.restore();c.clip()
    c.lineCap="butt";c.lineCap="wrong";c.lineJoin="miter";c.miterLimit=1.3
    c.setLineDash([3,4,5]);c.lineDashOffset=4
    c.save();c.setLineDash([3,9]);c.restore()
    c.globalAlpha=.4;c.globalAlpha=2;c.globalAlpha=NaN
    c.lineWidth=7;c.stroke()
    c.beginPath();c.moveTo(0,0);c.arcTo(30,0,30,30,9);c.stroke()
    const p=new Path2D("M1 1L2 2");p.addPath(p,{e:4,f:4});c.translate(4,6);c.stroke(p)
  }`),
  ).p
  const [a, b, c] = result(p).all
  assert.match(a.d, /^M64 40/)
  assert.equal(a.clips![0].d, a.d)
  assert.deepEqual([a.cap, a.miterLimit, a.dashOffset, a.alpha, a.width], ['butt', 1.3, 4, 0.4, 7])
  assert.deepEqual(a.dash, [3, 4, 5, 3, 4, 5])
  assert.match(b.d, /L21 0A9 9 0 0 1 30 9/)
  assert.match(c.d, /M5 5/)
  assert.deepEqual(c.matrix, [1, 0, 0, 1, 4, 6])
  assert.throws(() => execute(base(), pen('function draw(c){c.rect(1,1,4,4,"#fff")}')), /c.rect.*fillRect/)
})
test('module replacement, location diagnostics, explicit static layers and deterministic once', async () => {
  await initPrograms()
  const kit = {
    op: 'module',
    name: 'kit',
    id: 'kit',
    code: 'function foot(c){c.mark("foot",1)}\nfunction man(c){foot(c)}',
  }
  const code = 'function foot(c){c.mark("foot",2)}\nfunction draw(c){man(c)}'
  const a = execute(base(), [kit, pen(code, { modules: ['kit'] })])
  assert.match(a.brushWarnings[0].label, /foot.*kit/)
  assert.equal(result(a.p).stats.foot, 1)
  const b = execute(a.p, { op: 'program', layer: 'pen', override: ['foot'] })
  assert.equal(result(b.p).stats.foot, 2)
  assert.throws(
    () =>
      execute(base(), [
        { ...kit, code: 'const foot=c=>{};function man(c){foot(c)}' },
        pen(code, { modules: ['kit'], override: ['foot'] }),
      ]),
    /const.*foot/,
  )
  assert.throws(
    () =>
      execute(base(), [
        kit,
        { ...kit, id: 'hand', name: 'hand', code: 'function broken(c){\n  c.drawImage?.(123)\n}' },
        pen('function draw(c){broken(c)}', { modules: ['kit', 'hand'] }),
      ]),
    /模块 hand 第 2 行第 \d+ 列.*drawImage/,
  )
  const bad = execute(base(), [
    kit,
    pen('function draw(c,t){c.mark("read",t)}', { modules: ['kit'], static: true }),
  ])
  assert.match(bad.brushWarnings[0].label, /static/)
  assert.equal(result(bad.p, 12).stats.read, 0)
  const memo = execute(base(), [
    {
      ...kit,
      code: `const k=once("山",()=>{globalThis.count=(globalThis.count||0)+1;return c.width+Math.random()})`,
    },
    pen(`function draw(c,f){c.mark('count',globalThis.count);c.fillRect(f,k,c.random(),4)}`, {
      modules: ['kit'],
    }),
  ])
  const before = result(memo.p, 7).all
  assert.equal(result(memo.p, 7).stats.count, 1)
  assert.equal(result(memo.p, 8).stats.count, 1)
  clearPrograms()
  const again = projectSpec.parse(JSON.parse(JSON.stringify(memo.p)))
  for (let i = 0; i < 7; i++) result(again, i)
  assert.deepEqual(result(again, 7).all, before)
  assert.equal(result(again, 7).stats.count, 1)
  assert.throws(() => execute(base(), pen('function draw(c){state=0}')), /is not defined/)
  assert.throws(() => execute(base(), pen('function draw(c){ops=[]}')), /is not defined/)
  assert.equal(partFrames.get(at(memo.p, 8))!.stats!.count, 1)
})
test('VM limit and dictionary do not depend on preceding frames; partial reuse still compresses stamps', async () => {
  const engine = await startMachine()
  const fixed = JSON.stringify({ width: 400, height: 200, fps: 60, api: 3, seed: 7 })
  const stamp = `const ban="M0 0"+"L0 1L2 2".repeat(1300)
   function draw(c,f){
    for(let i=0;i<(f===1?75:45);i++)c.path("M0 0"+"L0 0L2 2".repeat(4000)+"L"+i+" "+f,"#fff")
    for(let j=0;j<850;j++)c.path(ban,"#fff")
   }`
  const single = engine(stamp, '', fixed),
    series = engine(stamp, '', fixed)
  try {
    const call = (n: number) => JSON.stringify({ frame: n, params: {} })
    const bytes = single.packet(call(1)).bytes!
    series.packet(call(0))
    assert(series.packet(call(1)).bytes! <= bytes * 1.05)
    assert(bytes < 3 * 1048576)
    assert(series.packet(call(0)).bytes! < 100000)
  } finally {
    single.close()
    series.close()
  }
})
test('blur retimes from the beat sheet, duplicate scope does not affect other layers', async () => {
  await initPrograms()
  const p = execute(base(48), [
    { op: 'beats', beats: [0, 0.5, 1, 1.5] },
    { op: 'effect', type: 'blur', id: 'soft', layers: ['pen'], radius: 12 },
    { op: 'effect', id: 'soft', frame: 0, radius: 0, ease: 'linear' },
    { op: 'effect', id: 'soft', frame: { beat: 1 }, radius: 12 },
  ]).p
  assert.equal(looks.get(at(p, 6))?.blur, 6)
  const q = execute(p, { op: 'beats', index: 1, seconds: 0.75 }).p
  assert.equal(looks.get(at(q, 9))?.blur, 6)
  assert.equal(q.production!.effects![0].radius!.keys[1].t, 18)
})
test('sliding window catches gradual extrema and local red without charging translating bars', () => {
  const scan = (fn: (x: number, y: number, t: number) => number[]) => {
    const m = windowFlash(96, 54, 60)
    for (let f = 0; f < 60; f++) {
      const data = new Uint8ClampedArray(96 * 54 * 4)
      for (let y = 0; y < 54; y++) for (let x = 0; x < 96; x++) data.set(fn(x, y, f), (y * 96 + x) * 4)
      m.push(data, f)
    }
    return m.summary()
  }
  const gradual = scan((_x, _y, t) => {
    const v = Math.round(255 * (1.055 * Math.pow(0.25 - 0.15 * Math.cos((t * Math.PI) / 6), 1 / 2.4) - 0.055))
    return [v, v, v, 255]
  })
  assert.equal(gradual.peak, 5)
  const red = scan((x, y, t) => [x >= 32 && x < 64 && y >= 18 && y < 36 && t % 12 >= 6 ? 255 : 0, 0, 0, 255])
  assert.equal(red.red, 4)
  const bars = scan((x, _y, t) => ((x - 2 * t + 240) % 24 < 12 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
  assert(bars.peak <= 1)
})
