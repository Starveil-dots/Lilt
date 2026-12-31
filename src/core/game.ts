import { compactGame } from './compact'
import { type Project } from './model'
import { type Sink, encodePNG } from './png'
import { Zip, ZipPassThrough, strToU8 } from 'fflate'
import { render } from './render'
import { canvas } from './images'
import { sizeCanvas } from './deform'
import { floatContext } from './precision'
import { supportsScreenEffects, verifyPlane } from './production/frame-fx'
import { requireFrame } from './production/evaluate'
import { needMedia } from './production/media-state'

export type AtlasOptions = {
  w: number
  h: number
  fps: number
  frames: number
  pageSize: number
  pad: number
  columns: number
  sample: number
  background?: string | null
  compact?: boolean
  allActions?: boolean
  origin?: [number, number]
}
export function atlasSize(o: AtlasOptions) {
  const tw = o.w + o.pad * 2,
    th = o.h + o.pad * 2
  const maxCols = Math.floor(o.pageSize / tw),
    maxRows = Math.floor(o.pageSize / th)
  if (!maxCols || !maxRows) throw Error('单帧加留白大于图集边长，请增大图集边长或减小单帧')
  const cols = Math.max(1, Math.min(maxCols, o.columns || Math.ceil(Math.sqrt((o.frames * th) / tw)), o.frames))
  const per = cols * maxRows
  const total = Math.ceil(o.frames / per)
  return { tw, th, cols, per, total, width: cols * tw, height: Math.ceil(Math.min(o.frames, per) / cols) * th }
}
export function atlasLayout(o: AtlasOptions) {
  const { tw, th, cols, per, total } = atlasSize(o)
  const pages = Array.from({ length: total }, (_, i) => {
    const first = i * per,
      count = Math.min(per, o.frames - first)
    const rows = Math.ceil(count / cols)
    return {
      first,
      count,
      rows,
      cols,
      width: Math.min(cols, count) * tw,
      height: rows * th,
      file: `atlas_${i}.png`,
    }
  })
  const frames = Array.from({ length: o.frames }, (_, i) => {
    const page = Math.floor(i / per),
      idx = i % per
    return { page, x: (idx % cols) * tw + o.pad, y: Math.floor(idx / cols) * th + o.pad, w: o.w, h: o.h }
  })
  return { pages, frames, tw, th }
}
type Layout = ReturnType<typeof atlasLayout>
export function gameFiles(p: Project, o: AtlasOptions, { pages, frames }: Layout) {
  const root = 'lilt_clip/'
  const sprites = `[gd_resource type="SpriteFrames" load_steps=${frames.length + pages.length + 1} format=3]

${pages.map((page, i) => `[ext_resource type="Texture2D" path="res://${root}${page.file}" id="a${i}"]`).join('\n')}

${frames
  .map(
    (f, i) => `[sub_resource type="AtlasTexture" id="frame_${i}"]
atlas = ExtResource("a${f.page}")
region = Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})
filter_clip = true`,
  )
  .join('\n\n')}

[resource]
animations = [{
"frames": [${frames.map((_f, i) => `{"duration":1.0,"texture":SubResource("frame_${i}")}`).join(',\n')}],
"loop": ${p.loop},
"name": &"default",
"speed": ${o.fps}
}]
`
  const scene = `[gd_scene load_steps=2 format=3]

[ext_resource type="SpriteFrames" path="res://${root}clip.tres" id="sprite_resource"]

[node name="LiltPreview" type="AnimatedSprite2D"]
position = Vector2(${o.w / 2}, ${o.h / 2})
sprite_frames = ExtResource("sprite_resource")
autoplay = "default"
texture_filter = ${p.layers.every((l) => l.pixel) ? 1 : 2}
`
  const config = `config_version=5

[application]
config/name="Lilt Preview"
run/main_scene="res://${root}preview.tscn"

[display]
window/size/viewport_width=${o.w}
window/size/viewport_height=${o.h}
window/size/window_width_override=${Math.max(1, Math.round(o.w * Math.min(1, 850 / o.w, 700 / o.h)))}
window/size/window_height_override=${Math.max(1, Math.round(o.h * Math.min(1, 850 / o.w, 700 / o.h)))}
window/stretch/mode="canvas_items"

[rendering]
renderer/rendering_method="gl_compatibility"
textures/default_filters/use_nearest_mipmap_filter=false
environment/defaults/default_clear_color=Color(0.085, 0.117, 0.15, 1)
`
  const json = JSON.stringify(
    {
      format: 'lilt-1',
      name: p.name,
      fps: o.fps,
      loop: p.loop,
      origin: 'top-left',
      pivot: { x: 0.5, y: 0.5 },
      pages: pages.map(({ file, width, height }) => ({ file, width, height })),
      frames,
    },
    null,
    2,
  )
  const preview = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>绘动 · 游戏精灵</title>
<style>body{margin:0;background:#12181f;color:#e7efff;display:grid;place-content:center;min-height:100dvh;font:14px system-ui;gap:10px;text-align:center}canvas{max-width:95vw;max-height:82vh;margin:auto;background:conic-gradient(#263141 25%,#293547 0 50%,#263141 0 75%,#293547 0) 0 0/24px 24px}button{margin:auto;padding:9px 15px;border:0;border-radius:6px;background:#8ce5c4;color:#182f28;cursor:pointer}</style>
<canvas width="${o.w}" height="${o.h}"></canvas><button>暂停</button>
<script>
const frames=${JSON.stringify(frames)}, files=${JSON.stringify(pages.map((p) => root + p.file))}, fps=${o.fps}, loop=${p.loop};
const c=document.querySelector('canvas').getContext('2d'),b=document.querySelector('button');
const images=files.map(file=>{const im=new Image(); im.src=file; return im});
let playing=true,index=0,previous=0;
function run(now){
  if(!previous)previous=now;
  if(playing){
    index+=(now-previous)*fps/1000;
    if(index>=frames.length){if(loop)index%=frames.length;else{index=frames.length-1;playing=false;b.textContent='重播'}}
    const {page,x,y,w,h}=frames[Math.floor(index)];
    c.clearRect(0,0,w,h);c.drawImage(images[page],x,y,w,h,0,0,w,h)
  }
  previous=now;
  requestAnimationFrame(run)
}
b.onclick=()=>{if(!loop&&index>=frames.length-1)index=0;playing=!playing;b.textContent=playing?'暂停':'播放'};
Promise.all(images.map(i=>i.decode())).then(()=>requestAnimationFrame(run))
</script></html>`
  return {
    [root + 'clip.tres']: sprites,
    [root + 'clip.json']: json,
    [root + 'preview.tscn']: scene,
    'project.godot': config,
    'preview.html': preview,
    '使用说明.txt':
      '解压后双击 preview.html 查看效果。Godot 4：导入 project.godot 可直接运行；已有工程请复制整个 lilt_clip 到 res:// 下，将 clip.tres 拖至 AnimatedSprite2D 的 Sprite Frames。其他引擎可读 clip.json，page 从 0 起，区域单位为像素。',
  }
}
export async function game(p: Project, o: AtlasOptions, write: Sink, report: (ratio: number) => void) {
  if (o.compact) {
    const config = gameFiles(p, o, { frames: [], pages: [], tw: o.w, th: o.h })['project.godot']
    return compactGame(p, o, write, report, config)
  }
  const layout = atlasLayout(o)
  const queue: Uint8Array[] = []
  let failure: Error | null = null
  const zip = new Zip((err, data) => {
    if (err) failure = err
    else queue.push(data)
  })
  let bytes = 0
  async function flush() {
    if (failure) throw failure
    for (const d of queue) {
      bytes += d.length
      if (bytes >= 0xffffffff) throw Error('精灵包超过 ZIP 单包限制。请分段导出或使用 PNG 序列。')
      await write(d)
    }
    queue.length = 0
  }
  const high = !p.pixel && o.sample > 1
  const scratch = canvas(1, 1),
    c = high ? floatContext(scratch) : scratch.getContext('2d')!
  for (const page of layout.pages) {
    const entry = new ZipPassThrough('lilt_clip/' + page.file)
    zip.add(entry)
    await encodePNG(
      page.width,
      page.height,
      8,
      o.sample,
      async (ctx, { x, y, w, h, sample: aa }) => {
        const col = Math.max(0, Math.floor(x / layout.tw)),
          row = Math.max(0, Math.floor(y / layout.th))
        const right = Math.min(page.cols, Math.ceil((x + w) / layout.tw)),
          bottom = Math.min(page.rows, Math.ceil((y + h) / layout.th))
        for (let r = row; r < bottom; r++)
          for (let a = col; a < right; a++) {
            const i = page.first + r * page.cols + a
            if (i >= page.first + page.count) break
            const f = layout.frames[i]
            const x0 = Math.max(x, f.x),
              y0 = Math.max(y, f.y),
              x1 = Math.min(x + w, f.x + o.w),
              y1 = Math.min(y + h, f.y + o.h)
            if (x1 <= x0 || y1 <= y0) continue
            const wait = needMedia(p, (i * p.fps) / o.fps)
            if (wait) await wait
            const scene = requireFrame(p, (i * p.fps) / o.fps)
            if (supportsScreenEffects(scene.p)) {
              verifyPlane(o.w, o.h, aa)
              sizeCanvas(scratch, o.w * aa, o.h * aa)
              render(c, scene.p, scene.t, { background: o.background })
              ctx.drawImage(scratch, (f.x - x) * aa, (f.y - y) * aa)
              continue
            }
            sizeCanvas(scratch, (x1 - x0) * aa, (y1 - y0) * aa)
            render(c, scene.p, scene.t, {
              view: [(o.w / p.width) * aa, 0, 0, (o.h / p.height) * aa, (f.x - x0) * aa, (f.y - y0) * aa],
              background: o.background,
            })
            ctx.drawImage(scratch, (x0 - x) * aa, (y0 - y) * aa)
          }
      },
      async (data) => {
        entry.push(data)
        await flush()
      },
      (r) => report((page.first + page.count * r) / o.frames),
      high,
    )
    entry.push(new Uint8Array(), true)
    await flush()
  }
  for (const [file, text] of Object.entries(gameFiles(p, o, layout))) {
    const entry = new ZipPassThrough(file)
    zip.add(entry)
    entry.push(strToU8(text), true)
  }
  zip.end()
  await flush()
}
