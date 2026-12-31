import { session } from './harness.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import sharp from 'sharp'

const ff = (...args) => promisify(execFile)('ffmpeg', ['-v', 'error', ...args], { windowsHide: true })
const h = await session('studio-composite', 1384, 850)
const { page, profile, field, setField, click, shot, cli } = h
const f = (s) => path.join(profile, s)
const query = async (topic, ...args) => (await cli('query', topic, ...args)).data
const edit = async (data) => {
  const s = await cli('status')
  await fs.writeFile(f('edit.json'), JSON.stringify(data))
  await cli('edit', f('edit.json'), '--revision', String(s.revision), '--document', s.documentId)
}
const back = async () => {
  await page
    .locator('.pViewBar')
    .first()
    .click({ position: { x: 3, y: 4 } })
  await page.keyboard.press('Escape')
  await page.locator('.production').waitFor({ state: 'hidden' })
}
const desk = async (key = 'F2') => {
  await page.keyboard.press(key)
  await page.locator('.production').waitFor()
}
const fit = async () => {
  const widths = await page.evaluate(() =>
    [...document.querySelectorAll('.pTools,.pNav,.pViewBar,.production')]
      .filter((n) => n.scrollWidth > n.clientWidth + 2)
      .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
  )
  if (widths.length) console.log('Scrollable pane', widths)
  assert(!widths.some((n) => n[0].includes('pTools') || n[0].includes('production')))
}
const code =
  'function draw(c,f){\n  for(let i=0;i<100;i++){\n    const a=i*2.39996+f*.005\n    const r=53+Math.sqrt(i)*24\n    const x=339+Math.cos(a)*r\n    const y=185+Math.sin(a)*r*.55\n    c.sprite("星芒",x,y,{rotation:a,scale:.36+.09*(i%5)})\n  }\n}'
try {
  await h.ready()
  page.setDefaultTimeout(5200)
  await cli('new', '轨道', '--width', '640', '--height', '360', '--frames', '90', '--fps', '30')
  await sharp(
    Buffer.from(
      '<svg width="36" height="54" xmlns="http://www.w3.org/2000/svg"><path fill="#ff9e7c" d="M18 2L22 21 36 27 22 33 18 52 14 33 0 27 14 21Z"/><path fill="#ffeed0" d="M18 11L20 24 28 27 20 30 18 42 16 30 8 27 16 24Z"/></svg>',
    ),
  )
    .png()
    .toFile(f('spark.png'))
  await cli('image', f('spark.png'), '--name', '星芒原图', '--native')
  await edit([
    { op: 'beats', beats: [0, 0.5, 1, 1.5, 2, 2.5, 3] },
    {
      op: 'program',
      layer: 'sky',
      create: '轨道',
      code: 'function draw(c,f){c.fillStyle="#0e2039";c.fillRect(0,0,640,360); for(let i=0;i<12;i++) c.circle(339,187,210-i*14,["#112540","#142947","#162d4b","#1b3552"][Math.floor(i/3)]);c.circle(339,185,39,"#ffcda4");c.circle(355,173,35,"#1b3552");c.fillStyle="#ffcda4";c.fillRect(14,18,30,1);c.fillRect(14,18,1,25);c.fillRect(596,342,30,1);c.fillRect(625,317,1,25)}',
    },
  ])
  await ff(
    '-f',
    'lavfi',
    '-i',
    'anoisesrc=sample_rate=48000:amplitude=0.1:duration=3:seed=111',
    '-c:a',
    'libmp3lame',
    f('bed.mp3'),
  )
  await ff('-f', 'lavfi', '-i', 'anoisesrc=sample_rate=48000:amplitude=0.5:duration=0.2:seed=112', f('hit.wav'))
  await cli('audio', f('bed.mp3'), '--track', 'music', '--id', 'm')
  await cli('audio', f('hit.wav'), '--track', 'sfx', '--id', 'fx', '--frame', '34')
  await desk('F3')
  await click('程序图层')
  await field('程序层').selectOption('')
  await field('程序层名称').fill('星群')
  await field('绘图程序').fill(code)
  await page.getByText('程序贴图 · 0', { exact: true }).click()
  await field('贴图别名').fill('星芒')
  await click('绑定贴图')
  await shot('bindings')
  await click('试画并应用')
  await page
    .locator('select[aria-label="程序层"] option:checked')
    .filter({ hasText: '星群' })
    .waitFor({ state: 'attached' })
  await fit()
  await back()
  await desk()
  await click('合成与特效')
  await click('画面特效')
  await field('画面特效').selectOption('glow')
  await setField('辉光 · 发光半径', '9')
  await click('添加效果')
  assert.equal((await query('effects'))[0].target, 'frame')
  await click('写入键')
  await setField('预览帧号', 30)
  await setField('辉光 · 发光半径', 23)
  await field('特效落点单位').selectOption('beat')
  await setField('特效落点拍号', 4)
  await click('写入键')
  const keys = (await query('effects'))[0].parameters.radius.keys
  console.log('Screen keys', keys)
  assert.deepEqual(
    keys.map((k) => [k.t, k.v]),
    [
      [0, 9],
      [30, 23],
      [60, 23],
    ],
  )
  await field('特效落点单位').scrollIntoViewIfNeeded()
  await shot('glow')
  await fit()
  await h.size(1024, 684)
  await shot('compact')
  await fit()
  await h.size(1384, 850)
  await click('镜头')
  await setField('震动频率', '4')
  await setField('震动旋转', '3')
  await setField('震动种子', '7')
  await click('从当前帧写入震动键')
  assert((await query('camera')).rotation.keys.length >= 8)
  await shot('camera')
  await click('混音与口型')
  await field('声音片段').selectOption('m')
  await field('音量落点单位').selectOption('beat')
  await setField('音量落点拍号', 1)
  await setField('关键帧音量', 80)
  await click('写入音量键')
  const gain = async () => (await query('audio')).clips.find((k) => k.id === 'm')
  assert.equal((await gain()).gainKeys.at(-1).t, 15)
  await page.getByText('音效响起时压低音乐', { exact: true }).click()
  await click('生成避让键')
  await page.getByText('已为音乐写入可编辑的音量键', { exact: true }).waitFor()
  assert((await gain()).gainKeys.some((k) => k.t === 34))
  await shot('dip')
  await fit()
  await back()
  await cli('save', f('scene.lilt'))
  await cli('render', '--out', f('preview.mp4'), '--silent')
  await desk('F3')
  await click('平涂检查')
  await field('外部成片文件').setInputFiles(f('preview.mp4'))
  await h.by('保存预检报告').waitFor({ timeout: 9000 })
  await h.by('保存预检报告').scrollIntoViewIfNeeded()
  await shot('flash')
  await fit()
  await back()
  await cli('new', '片段', '--width', '640', '--height', '360', '--frames', '35', '--fps', '30')
  await desk()
  await click('分窗')
  await click('素材片段')
  await field('视频文件').setInputFiles(f('preview.mp4'))
  await field('素材取帧方式').waitFor()
  await setField('素材速度', '1.5')
  await setField('预览帧号', 22)
  assert.equal((await query('media', '--time', '22'))[0].sourceFrame, 33)
  await field('素材取帧方式').selectOption('still')
  assert.equal((await query('media', '--time', '1'))[0].sourceFrame, 33)
  await page.waitForFunction(() => {
    const c = document.querySelector('.pScreen canvas')
    return c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[0] > 100
  })
  await shot('movie')
  await fit()
  await click('矢量分窗')
  await field('分窗源工程').setInputFiles(f('scene.lilt'))
  await page.locator('.pTools strong').filter({ hasText: '轨道' }).waitFor()
  await click('添加矢量分窗')
  await click('启用透视')
  await setField('透视左上 X', 60)
  await setField('透视右上 X', 570)
  await setField('透视左上 Y', 64)
  await setField('透视右上 Y', 30)
  const q = async () => (await query('panels'))[0].quad
  const canvas = await field('制作合成画面').boundingBox()
  const { x, y, width } = canvas,
    r = width / 640
  await page.mouse.move(x + 60 * r, y + 64 * r)
  await page.mouse.down()
  await page.mouse.move(x + 122 * r, y + 88 * r, { steps: 6 })
  await page.mouse.up()
  assert(Math.abs((await q())[0].points[0][0] - 122) < 2)
  await shot('quad')
  await fit()
  await setField('预览帧号', 50)
  await click('此帧还原矩形')
  assert.equal((await q()).length, 2)
  await h.size(1024, 684)
  await fit()
  await shot('quad-compact')
  await back()
  assert.deepEqual(
    h.messages.filter((s) => /Error|Warning/.test(s)),
    [],
  )
  console.log(
    'Inspector: stamps, cues, gain, duck, camera, flash, plate, projection and live corner gesture OK',
  )
} catch (e) {
  await shot('error').catch(() => {})
  throw e
} finally {
  await h.close()
}
