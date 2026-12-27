import { session } from './harness.mjs'
import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
const h = await session('studio-panels', 1320, 820)
const { ready, profile, cli, page, click, field, setField, shot } = h
const file = (n) => path.join(profile, n)
const edit = async (commands) => {
  const state = await cli('state')
  await fs.writeFile(file('ops.json'), JSON.stringify(commands))
  return cli('edit', file('ops.json'), '--revision', String(state.revision), '--document', state.documentId)
}
const rows = async () => (await cli('query', 'panels')).data
try {
  await ready()
  await cli('new', '日落', '--width', '320', '--height', '360', '--fps', '24', '--frames', '72')
  await edit({
    op: 'program',
    layer: 'sky',
    create: '天际',
    code: 'function draw(c,f){c.fillStyle="#25374e";c.fillRect(0,0,320,360);c.circle(177,96+f*1.8,55,"#ffbd7e");c.fillStyle="#275560";c.fillRect(0,219,320,141);for(let i=0;i<12;i++){let a=100*Math.abs(Math.cos(i*f/181));c.line([177-a*.5,225+i*6],[177+a*.5,225+i*6],"#de996c",2.5)}}',
  })
  await cli('save', file('sky.lilt'))
  await cli('new', '双窗', '--width', '640', '--height', '360', '--fps', '24', '--frames', '72')
  page.setDefaultTimeout(4400)
  await page.keyboard.press('F2')
  await click('分窗')
  await field('分窗源工程').setInputFiles(file('sky.lilt'))
  await page.locator('.pTools strong').filter({ hasText: '日落' }).waitFor()
  await click('左')
  await click('添加矢量分窗')
  await click('同源另开')
  await click('右')
  await click('添加矢量分窗')
  await setField('源帧', '59')
  await setField('分窗机位缩放 %', '120')
  assert.equal((await rows())[1].timeKeys[0].source, 59)
  assert.equal((await rows())[1].camera[0].zoom, 120)
  await shot('desk')
  await click('启用')
  await click('侧立')
  assert.equal((await rows())[1].paper.keys[0].turn, 0.5)
  await click('正面')
  await setField('纸张卷曲', 55)
  assert.equal((await rows())[1].paper.keys[0].curl, 0.55)
  await shot('curl')
  await h.size(1012, 680)
  await shot('compact')
  await page.keyboard.press('Escape')
  await page.locator('.production').waitFor({ state: 'hidden' })
  assert.deepEqual(
    h.messages.filter((v) => v.includes('Error')),
    [],
  )
  console.log('F2 split from file + shared source, placement, key, camera and paper OK')
} catch (e) {
  await shot('error').catch(() => {})
  throw e
} finally {
  await h.close()
}
