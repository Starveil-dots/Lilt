import type { Project } from './model'
import { current, actions, clipProject } from './clips'
import { render } from './render'
import { canvas } from './images'
import { waitFrame, type Sink, encodePNG } from './png'
import { needMedia } from './production/media-state'
import type { AtlasOptions } from './game'
import { strToU8, Zip, ZipPassThrough } from 'fflate'

type Region = { x: number; y: number; w: number; h: number; page: number }
type Image = Region & { data: Uint32Array; bitmap?: HTMLCanvasElement }
type Run = { image: number; left: number; top: number; ticks: number; at: number; duration: number }
type Tag = { id: string; name: string; from: number; to: number; loop: boolean; ticks: number; fps: number }
type Page = { width: number; height: number; file: string; indices: number[] }
export function cropPixels(data: Uint32Array, w: number, h: number) {
  let l = w,
    r = -1,
    t = h,
    b = -1
  for (let i = 0; i < data.length; i++) {
    if (!(data[i] >>> 24)) continue
    const x = i % w,
      y = Math.floor(i / w)
    l = Math.min(l, x)
    r = Math.max(r, x)
    t = Math.min(t, y)
    b = Math.max(b, y)
  }
  if (r < 0) return { left: 0, top: 0, w: 1, h: 1, raw: new Uint32Array(1) }
  const cw = r - l + 1,
    ch = b - t + 1,
    raw = new Uint32Array(cw * ch)
  for (let y = 0; y < ch; y++) raw.set(data.subarray((t + y) * w + l, (t + y) * w + r + 1), y * cw)
  return { left: l, top: t, w: cw, h: ch, raw }
}
export function pack(images: Region[], o: AtlasOptions) {
  const pages: Page[] = []
  let x = 0,
    y = 0,
    rowH = 0,
    col = 0
  const fresh = () => {
    const item = { width: 0, height: 0, file: 'atlas_' + pages.length + '.png', indices: [] as number[] }
    pages.push(item)
    x = 0
    y = 0
    rowH = 0
    col = 0
    return item
  }
  const order = images.map((_, i) => i).sort((a, b) => images[b].h - images[a].h || images[b].w - images[a].w)
  const widest = Math.max(...images.map((a) => a.w)) + o.pad * 2
  const maxWidth = o.columns
    ? o.pageSize
    : Math.min(
        o.pageSize,
        Math.max(
          widest,
          Math.ceil(Math.sqrt(images.reduce((n, r) => n + (r.w + 2 * o.pad) * (r.h + 2 * o.pad), 0))),
        ),
      )
  let page = fresh()
  for (const i of order) {
    const im = images[i],
      w = im.w + o.pad * 2,
      h = im.h + o.pad * 2
    if (w > o.pageSize || h > o.pageSize) throw Error('裁边后的单帧超过图集边长，请增大边长')
    if (x + w > maxWidth || (o.columns && col >= o.columns)) {
      x = 0
      y += rowH
      rowH = 0
      col = 0
    }
    if (y + h > o.pageSize) page = fresh()
    im.x = x + o.pad
    im.y = y + o.pad
    im.page = pages.length - 1
    page.indices.push(i)
    page.width = Math.max(page.width, x + w)
    page.height = Math.max(page.height, y + h)
    x += w
    col++
    rowH = Math.max(rowH, h)
  }
  return pages
}
function sprite(bitmap: Image, k: number) {
  if (bitmap.bitmap) return bitmap.bitmap
  const w = bitmap.w / k,
    h = bitmap.h / k
  const cell = canvas(w, h)
  cell
    .getContext('2d')!
    .putImageData(new ImageData(new Uint8ClampedArray(bitmap.data.buffer as ArrayBuffer), w, h), 0, 0)
  bitmap.bitmap = cell
  return cell
}
const json = (a: unknown) => JSON.stringify(a).replaceAll('<', '\\u003c')
function resources(p: Project, o: AtlasOptions, images: Image[], pages: Page[], runs: Run[], tags: Tag[]) {
  const scaleX = o.w / p.width,
    scaleY = o.h / p.height
  const origin = o.origin ?? p.origin ?? [p.width / 2, p.height / 2]
  const px = origin[0] * scaleX,
    py = origin[1] * scaleY
  const regions = images.map(({ x, y, w, h, page }) => ({ x, y, w, h, page }))
  const frames = runs.map((r, i) => {
    const image = regions[r.image],
      tag = tags.find((q) => q.from <= i && q.to >= i)!
    return {
      ...image,
      ...r,
      action: tag.name,
      frame: { x: image.x, y: image.y, w: image.w, h: image.h },
      trimmed: true,
      spriteSourceSize: { x: r.left, y: r.top, w: image.w, h: image.h },
      sourceSize: { w: o.w, h: o.h },
      pivot: { x: px - r.left, y: py - r.top },
    }
  })
  const pivot = { x: px, y: py },
    pageList = pages.map(({ file, width, height }) => ({ file, width, height }))
  const data = {
    format: 'lilt-2',
    name: p.name,
    fps: o.fps,
    loop: tags[0].loop,
    origin: 'top-left',
    pivot,
    pages: pageList,
    frames,
    images: regions,
    actions: tags,
    meta: { size: { w: o.w, h: o.h }, frameTags: tags.map((a) => ({ ...a, direction: 'forward' })), pivot },
  }
  const names = new Set<string>()
  const namesForGodot = tags.map((tag) => {
    let name = tag.name.replace(/[\u0000-\u001f\\/:]/g, '_')
    while (names.has(name)) name += '_'
    names.add(name)
    return name
  })
  const tres = `[gd_resource type="SpriteFrames" load_steps=${pages.length + frames.length + 1} format=3]

${pages.map((page, i) => `[ext_resource type="Texture2D" path="res://lilt_clip/${page.file}" id="a${i}"]`).join('\n')}

${frames
  .map(
    (f, i) => `[sub_resource type="AtlasTexture" id="frame_${i}"]
atlas = ExtResource("a${f.page}")
region = Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})
margin = Rect2(${f.left}, ${f.top}, ${o.w - f.w}, ${o.h - f.h})
filter_clip = true`,
  )
  .join('\n\n')}

[resource]
animations = [${tags
    .map(
      (a, i) => `{
"frames": [${runs
        .slice(a.from, a.to + 1)
        .flatMap((run, j) =>
          Array.from(
            { length: run.ticks },
            () => `{"duration":1.0,"texture":SubResource("frame_${j + a.from}")}`,
          ),
        )
        .join(',\n')}],
"loop": ${a.loop},
"name": &${json(namesForGodot[i])},
"speed": ${a.fps}
}`,
    )
    .join(',\n')}]
`
  const tscn = `[gd_scene load_steps=2 format=3]
[ext_resource type="SpriteFrames" path="res://lilt_clip/clip.tres" id="anim"]
[node name="LiltCharacter" type="AnimatedSprite2D"]
position = Vector2(${px}, ${py})
centered = false
offset = Vector2(${-px}, ${-py})
texture_filter = ${p.pixel ? 1 : 2}
sprite_frames = ExtResource("anim")
animation = &${json(namesForGodot[0])}
autoplay = ${json(namesForGodot[0])}
`
  const preview = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>绘动 · 多动作精灵</title>
<style>body{margin:0;background:#15171c;color:#dce9ee;font:14px "Microsoft YaHei",sans-serif;display:grid;place-content:center;min-height:100vh;gap:18px}canvas{background:conic-gradient(#272737 25%,#2f3041 0 50%,#272737 0 75%,#2f3041 0) 0 0/24px 24px;image-rendering:${p.pixel ? 'pixelated' : 'auto'};width:min(92vw,${o.w * Math.max(1, Math.floor(1250 / o.w))}px);height:auto;max-height:75vh;object-fit:contain}div{display:flex;align-items:center;justify-content:center;gap:10px}button,select{font:inherit;padding:7px 15px;border-radius:6px;border:0;background:#86e5c3;color:#132821}</style>
<canvas width="${o.w}" height="${o.h}"></canvas><div><select aria-label="动作"></select><button>暂停</button><label><input type="checkbox">脚底挂点</label><span></span></div>
<script>
const tags=${json(tags)},frames=${json(frames)},files=${json(pageList)},pivot=${json(pivot)};
const get=s=>document.querySelector(s),ctx=get('canvas').getContext('2d'),select=get('select'),btn=get('button');
const pages=files.map(file=>{let a=new Image();a.src='lilt_clip/'+file.file;return a});
tags.forEach((t,i)=>select.add(new Option(t.name,i)));
let t=0,prev=0,play=true;
select.onchange=()=>{t=0;play=true;btn.textContent='暂停'};
btn.onclick=()=>{const tag=tags[select.value];if(!play&&!tag.loop&&t>=tag.ticks-1)t=0;play=!play;btn.textContent=play?'暂停':'播放'};
function draw(now){
  const tag=tags[select.value];
  if(play&&prev)t+=(now-prev)*tag.fps/1000;
  if(t>=tag.ticks){if(tag.loop)t%=tag.ticks;else{t=tag.ticks-1;play=false;btn.textContent='重播'}}
  let i=tag.from;while(i<tag.to&&frames[i+1].at<=t)i++;
  const f=frames[i];ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);ctx.drawImage(pages[f.page],f.x,f.y,f.w,f.h,f.left,f.top,f.w,f.h);
  if(get('input').checked){ctx.fillStyle='#fe9872';ctx.fillRect(pivot.x-6,pivot.y,13,1);ctx.fillRect(pivot.x,pivot.y-6,1,13)}
  get('span').textContent=(Math.floor(t)+1)+' / '+tag.ticks+' 帧';
  prev=now;requestAnimationFrame(draw)
}
Promise.all(pages.map(p=>p.decode())).then(()=>requestAnimationFrame(draw))
</script></html>`
  return {
    'lilt_clip/clip.json': JSON.stringify(data, null, 2),
    'lilt_clip/clip.tres': tres,
    'lilt_clip/preview.tscn': tscn,
    'preview.html': preview,
    '使用说明.txt':
      `亮点：${tags.length} 段动作，${runs.length} 个画格共用 ${images.length} 张独立图，${pages.length} 页。\\n解压后双击 preview.html，或用 Godot 4 导入 project.godot。已有项目复制 lilt_clip 到 res:// 后实例化 preview.tscn，原点为工程挂点 (${px}, ${py})。\\nclip.json 的 images 记录去重后的图，frames 按播放顺序记录每格引用、原画偏移及 ticks，duration 单位为毫秒。actions 与 meta.frameTags 标记动作区间。`.replaceAll(
        '\\n',
        '\n',
      ),
  }
}
export async function compactGame(
  p: Project,
  o: AtlasOptions,
  write: Sink,
  report: (ratio: number) => void,
  config: string,
) {
  const scenes = o.allActions ? actions(p) : [current(p)]
  const images: Image[] = [],
    runs: Run[] = [],
    tags: Tag[] = []
  const scale = p.pixel ? o.w / p.width : 1
  if (o.sample !== 1) throw Error('裁边图集使用原生采样，请将抗锯齿设为原生')
  const w = p.pixel ? p.width : o.w,
    h = p.pixel ? p.height : o.h
  const board = canvas(w, h),
    ctx = board.getContext('2d', { willReadFrequently: true })!
  const durations = scenes.map((s) => Math.max(1, Math.round((s.frames * o.fps) / s.fps)))
  const total = durations.reduce((sum, n) => sum + n, 0)
  let tick = 0
  for (const [i, clip] of scenes.entries()) {
    const q = clipProject(p, clip.action.id)
    const from = runs.length
    for (let t = 0; t < durations[i]; t++) {
      const wait = needMedia(q, (t * q.fps) / o.fps)
      if (wait) await wait
      render(ctx, q, (t * q.fps) / o.fps, { background: o.background })
      const c = cropPixels(new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer), w, h)
      const sw = c.w * scale,
        sh = c.h * scale,
        left = c.left * scale,
        top = c.top * scale
      let image = images.findIndex(
        (im) => im.w === sw && im.h === sh && im.data.every((a, j) => a === c.raw[j]),
      )
      if (image < 0) {
        image = images.length
        images.push({ page: 0, x: 0, y: 0, w: sw, h: sh, data: c.raw })
      }
      const prev = runs.at(-1)
      if (prev && runs.length > from && prev.image === image && prev.left === left && prev.top === top) {
        prev.ticks++
        prev.duration = Math.round(((t + 1) * 1000) / o.fps) - Math.round((prev.at * 1000) / o.fps)
      } else
        runs.push({
          left,
          top,
          image,
          ticks: 1,
          at: t,
          duration: Math.round(((t + 1) * 1000) / o.fps) - Math.round((t * 1000) / o.fps),
        })
      if (++tick % 5 === 0) {
        report((0.65 * tick) / total)
        await waitFrame()
      }
    }
    tags.push({
      id: clip.action.id,
      name: clip.action.name,
      from,
      to: runs.length - 1,
      ticks: durations[i],
      fps: o.fps,
      loop: clip.loop,
    })
  }
  const pages = pack(images, o)
  let error: Error | undefined,
    size = 0
  const chunks: Uint8Array[] = []
  const zip = new Zip((err, bytes) => {
    if (err) error = err
    else chunks.push(bytes)
  })
  const flush = async () => {
    if (error) throw error
    for (const a of chunks) {
      size += a.length
      if (size >= 0xffffffff) throw Error('精灵包超过 ZIP 上限，请按动作分开导出')
      await write(a)
    }
    chunks.length = 0
  }
  for (const [i, page] of pages.entries()) {
    const file = new ZipPassThrough('lilt_clip/' + page.file)
    zip.add(file)
    await encodePNG(
      page.width,
      page.height,
      8,
      1,
      (ctx, { x, y, w, h }) => {
        ctx.imageSmoothingEnabled = false
        for (const index of page.indices) {
          const im = images[index]
          if (im.x >= x + w || im.y >= y + h || im.x + im.w <= x || im.y + im.h <= y) continue
          ctx.drawImage(sprite(im, scale), im.x - x, im.y - y, im.w, im.h)
        }
      },
      async (bytes) => {
        file.push(bytes)
        await flush()
      },
      (f) => report(0.65 + (0.35 * (i + f)) / pages.length),
    )
    file.push(new Uint8Array(), true)
    await flush()
  }
  for (const [name, str] of Object.entries({
    ...resources(p, o, images, pages, runs, tags),
    'project.godot': config,
  })) {
    const file = new ZipPassThrough(name)
    zip.add(file)
    file.push(strToU8(str), true)
  }
  zip.end()
  await flush()
}
