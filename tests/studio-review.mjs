import { session } from './harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
const h = await session('studio-review', 1392, 858)
const { ready, profile, cli, page, click, field, setField, shot } = h
const file = (n) => path.join(profile, n)
const edit = async (commands) => {
  const state = await cli('state')
  await fs.writeFile(file('ops.json'), JSON.stringify(commands))
  return cli(
    'edit',
    file('ops.json'),
    '--revision',
    String(state.revision),
    '--document',
    state.documentId,
    '--agent',
    '动画',
  )
}
const actor = (height) => ({
  op: 'program',
  layer: 'actor',
  code:
    'function draw(c,f){' +
    'let x=150+f*11,y=218-Math.sin((f/24)*Math.PI)*' +
    height +
    ';' +
    'c.part("手臂",()=>{c.line([x-10,y-35],[x+61,y-56],"#e2734c",16)});' +
    'c.part("外套",()=>{c.line([x+12,y-43],[x,y+12],"#ed9362",40)});' +
    'c.circle(x+18,y-81,21,"#f3d6ad");c.line([x,y+8],[x+25,y+73],"#7ad5b0",19);' +
    'c.line([x-8,y+8],[x-42,y+65],"#69b0b9",18);c.point("肩",x+12,y-43);c.point("髋",x,y+8);c.point("足",x+25,y+73)}',
})
try {
  await ready()
  await cli('new', '滑步', '--width', '640', '--height', '360', '--frames', '24', '--fps', '24')
  await edit([
    {
      op: 'program',
      layer: '图层 1',
      code: 'function draw(c){c.fillStyle="#182636";c.fillRect(0,0,640,360);c.fillStyle="#344e64";c.fillRect(0,293,640,70);c.line([0,292],[640,292],"#789cbd",3)}',
    },
    { ...actor(12), create: '动作层' },
    { op: 'shot', id: 'take', name: '落地', from: 0, to: 24 },
  ])
  await cli('save', file('old.lilt'))
  await edit([actor(45)])
  await cli('seek', '12')
  const base = await cli('status')
  await click('批注')
  await click('两版对比')
  page.setDefaultTimeout(5500)
  await page.locator('.sideB canvas[data-frame]').waitFor()
  await page.locator('.reviewToolbar input[type=file]').setInputFiles(file('old.lilt'))
  await page.locator('.sideA figcaption').getByText('old.lilt').waitFor()
  await field('联看范围').selectOption('film')
  await setField('联看末帧', 22)
  await setField('联看起帧', 3)
  await setField('前后各留帧数', 1)
  await setField('对照帧编号', 12)
  await click('肩髋足轨迹')
  await fs.writeFile(
    file('points.tsv'),
    'F\t肩X\t肩Y\t脚X\t脚Y\n' +
      Array.from({ length: 20 }, (_, n) => [n + 3, 195 + n * 11, 175, 208 + n * 11, 287].join('\t')).join('\n'),
  )
  await field('A 轨迹表').setInputFiles(file('points.tsv'))
  await page.getByTitle('points.tsv · 定位到表内区间').waitFor()
  await click('支撑线')
  const pane = page.locator('.sideB canvas')
  const coords = async (x, y) => {
    const box = await pane.boundingBox()
    return [box.x + (box.width * x) / 640, box.y + (box.height * y) / 360]
  }
  const tap = async (x, y) => page.mouse.click(...(await coords(x, y)))
  await tap(30, 292)
  await tap(585, 292)
  await page.waitForTimeout(200)
  await tap(290, 130)
  await shot('pick')
  await page.locator('.strokeHits li').first().waitFor()
  const first = page.locator('.strokeHits li').first()
  assert((await first.innerText()).includes('外套'))
  await first.getByRole('button', { name: '目标', exact: true }).click()
  await first.getByRole('button', { name: '参照', exact: true }).click()
  const hide = first.locator('[aria-label^="按住隐藏"]').first()
  const box = await hide.boundingBox()
  const pixel = () => pane.evaluate((e) => [...e.getContext('2d').getImageData(564, 310, 1, 1).data])
  const before = await pixel()
  await page.mouse.move(box.x + 8, box.y + 9)
  await page.mouse.down()
  await page.waitForTimeout(160)
  const hidden = await pixel()
  if (JSON.stringify(hidden) === JSON.stringify(before)) await shot('held')
  await page.mouse.up()
  await page.waitForTimeout(120)
  assert.notDeepEqual(before, hidden)
  assert.deepEqual(await pixel(), before)
  await page.mouse.move(...(await coords(140, 40)))
  await page.mouse.down()
  await page.mouse.move(...(await coords(454, 312)), { steps: 8 })
  await page.mouse.up()
  await shot('sync')
  const dims = await page
    .locator('.reviewPane canvas')
    .evaluateAll((xs) => xs.map((el) => [el.width, el.height, el.dataset.frame]))
  assert.equal(dims.length, 2)
  assert.deepEqual(dims[0], dims[1])
  assert(dims[0][1] > 900)
  await click('循环联看')
  await page.waitForTimeout(450)
  await click('暂停联看')
  await page.waitForTimeout(150)
  const pair = await page.locator('.reviewPane canvas').evaluateAll((xs) => xs.map((el) => el.dataset.frame))
  assert.equal(pair[0], pair[1])
  assert.notEqual(pair[1], '12')
  await click('遮画盲听')
  await page
    .getByText(/盲听 · 画面/)
    .first()
    .waitFor()
  assert.equal(await page.locator('.reviewPane canvas').count(), 0)
  await click('开画')
  await h.size(1000, 660)
  await shot('narrow')
  await field('目标接点').fill('肩')
  await field('参照接点').fill('髋')
  await setField('距离限制', 80)
  await click('检查区间')
  await field('例外原因').fill('复核此姿势')
  await click('记为例外并复查')
  await page.locator('.reviewResult').filter({ hasText: '已放行 1 帧' }).waitFor()
  await shot('condition')
  await page.keyboard.press('Escape')
  await page.locator('.playbackReview').waitFor({ state: 'hidden' })
  await h.size(1320, 854)
  await click('导出')
  await click('MP4 视频')
  await click('预估重渲')
  await page.locator('.shotEstimate').waitFor()
  await shot('plan')
  await click('取消')
  const after = await cli('status')
  assert.equal(base.revision, after.revision)
  assert.equal(base.documentId, after.documentId)
  assert.deepEqual(
    h.messages.filter((v) => v.includes('Error')),
    [],
  )
  console.log(
    'Hit preview released; support line, paths, crop and playback in sync',
    pair,
    dims,
    'non-destructive',
  )
} catch (e) {
  await shot('error').catch(() => {})
  throw e
} finally {
  await h.close()
}
