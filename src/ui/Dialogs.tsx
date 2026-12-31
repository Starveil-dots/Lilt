import { useEffect, useState, useRef } from 'react'
import {
  Check,
  FilePlus2,
  PanelTop,
  Paintbrush,
  Image,
  Layers3,
  ArrowRight,
  Grid3X3,
} from 'lucide-react'
import { resizer } from '../core/ink/resize'
import { trimNoteTimes } from '../core/note-time'
import { blank, type Project, type Layer, scaleTime, uid, pruneAssets } from '../core/model'
import { displayFrame as render } from '../core/render'
import {
  getImage,
  addImage,
  imageProject,
  type Sheet,
  single,
  tiles,
  canvas,
  colorAt,
  keepBitmap,
  dropImages,
} from '../core/images'
import { useStudio, modal, get, update, install, selectedLayer, edit, problem, notify } from '../studio'
import { resumeSwitch, switchProject } from '../io'
import { Btn, Dialog, Num, Select, Color, Slider } from './parts'
import { AIDialog, PlanDialog } from './Assistant'
import { KeyDialog } from './Timeline'
import { NoteDialog, SeeNote, CompareDialog } from './Review'
import { ParentDialog, FacesDialog, ClipsDialog } from './Actions'
import { AudioDialog } from './AudioTrack'
import { NativeDialog, TileDialog, QualityDialog, PaletteDialog } from './PixelPanel'
import { makePalette, blankBitmap, collectColors, appendColors, imageColors } from '../core/pixel'
import { VideoOptions, useVideoOptions } from './VideoOptions'
import { ExportDialog } from './ExportDialog'
import { resizeMotion } from '../core/production/relations'

function resizeLayer(l: Layer, sx: number, sy: number) {
  l.pivotX *= sx
  l.pivotY *= sy
  for (const [tr, k] of [
    [l.x, sx],
    [l.y, sy],
  ] as const) {
    tr.base *= k
    for (const a of tr.keys) a.v *= k
  }
  if (l.image) {
    l.image.w *= sx
    l.image.x *= sx
    l.image.h *= sy
    l.image.y *= sy
  }
  for (const q of l.pins) {
    q.x *= sx
    q.y *= sy
    q.rx *= sx
    q.ry *= sy
    for (const [tr, k] of [
      [q.dx, sx],
      [q.dy, sy],
    ] as const) {
      tr.base *= k
      for (const a of tr.keys) a.v *= k
    }
  }
  resizer(sx, sy).layer(l)
}
function Settings({ create }: { create: boolean }) {
  const base = get().p
  const devices = useVideoOptions()
  const [data, patch] = useState<Project>(() => (create ? blank() : base))
  const set = (v: Partial<Project>) => patch({ ...data, ...v })
  const [pixel, asPixel] = useState(!!base.pixel && !create)
  const [stretch, setStretch] = useState(true),
    [resize, setResize] = useState(true)
  const changeSize = data.width !== base.width || data.height !== base.height
  const run = () => {
    if (!data.name.trim()) {
      notify('输入作品名称', true)
      return
    }
    if (create) {
      const p = blank(data.name.trim(), data.width, data.height, data.frames, data.fps)
      p.background = data.background
      p.loop = data.loop
      if (data.origin) p.origin = data.origin
      if (pixel) {
        if (p.version === 1) p.version = 2
        p.pixel = makePalette()
        p.origin = data.origin ?? [Math.floor(p.width / 2), p.height]
        try {
          p.layers = [blankBitmap(p, '像素层 1')]
        } catch (e) {
          problem(e)
          return
        }
      }
      switchProject(() => {
        install(p, undefined, false, true)
        update({ tool: pixel ? 'pixel' : 'brush' })
      })
    } else {
      if (devices.changed) void devices.save().catch(problem)
      edit(
        '工程设置',
        (p) => {
          if (p.frames !== data.frames && stretch) scaleTime(p, data.frames)
          else if (data.frames < p.frames) trimNoteTimes(p, data.frames)
          if (changeSize && resize) {
            const sx = data.width / p.width,
              sy = data.height / p.height
            for (const a of [p, ...(p.clips ?? [])]) for (const l of a.layers) resizeLayer(l, sx, sy)
            resizeMotion(p, sx, sy)
            resizer(sx, sy).scene(p)
            if (p.origin) p.origin = [p.origin[0] * sx, p.origin[1] * sy]
            for (const n of p.notes ?? []) {
              n.rect.x *= sx
              n.rect.w *= sx
              n.rect.y *= sy
              n.rect.h *= sy
            }
          }
          if (pixel && !p.pixel) {
            if (p.version === 1) p.version = 2
            p.pixel = makePalette(collectColors(base), true)
          }
          if (!pixel) p.pixel = undefined
          if (p.range && p.range[1] > data.frames) p.range = undefined
          Object.assign(p, {
            width: data.width,
            height: data.height,
            name: data.name.trim(),
            fps: data.fps,
            frames: data.frames,
            loop: data.loop,
            origin: data.origin !== base.origin ? data.origin : p.origin,
            background: data.background,
          })
        },
        { modal: undefined, view: { zoom: 0, x: 0, y: 0 }, time: 0 },
        true,
      )
      modal()
    }
  }
  return (
    <Dialog title={create ? '新建工程' : '工程设置'}>
      <div className="dialogBody">
        <div className="tabs modeTabs">
          <Btn
            active={!pixel}
            onClick={() => {
              asPixel(false)
              if (create) set({ width: 1920, height: 1080 })
            }}
          >
            <Paintbrush />
            高精度
          </Btn>
          <Btn
            active={pixel}
            onClick={() => {
              asPixel(true)
              if (create) set({ width: 640, height: 360 })
            }}
          >
            <Grid3X3 />
            像素
          </Btn>
        </div>
        {pixel && <p className="muted">整格移动，先在原始分辨率合成，再按整数倍输出。原图和高精度轨道保留。</p>}
        <label className="form">
          作品名称
          <input
            autoFocus={create}
            value={data.name}
            onChange={(e) => set({ name: e.target.value })}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        <div className="row wrap chips">
          {(
            [
              ...(pixel
                ? ([
                    ['小像素', 320, 180],
                    ['标准像素', 640, 360],
                    ['精灵', 128, 128],
                  ] as const)
                : []),
              ['方形', 1024, 1024],
              ['竖屏', 1080, 1920],
              ['高清', 1920, 1080],
              ['4K', 3840, 2160],
              ['8K', 7680, 4320],
              ['16K', 15360, 8640],
            ] as const
          ).map(([label, w, h]) => (
            <Btn
              key={label}
              active={data.width === w && data.height === h}
              onClick={() => set({ width: w, height: h })}
            >
              {label}
            </Btn>
          ))}
        </div>
        <div className="pair">
          <Num
            label="画布宽度"
            prefix="宽"
            suffix="px"
            integer
            min={1}
            value={data.width}
            onChange={(width) => set({ width })}
          />
          <Num
            label="画布高度"
            prefix="高"
            suffix="px"
            integer
            min={1}
            value={data.height}
            onChange={(height) => set({ height })}
          />
        </div>
        {!create && changeSize && (
          <label className="check">
            <input type="checkbox" checked={resize} onChange={(e) => setResize(e.currentTarget.checked)} />
            同步缩放图层、笔画与控制点
          </label>
        )}
        <div className="fieldRow">
          <span>背景</span>
          <Select
            label="画布背景"
            value={data.background ? 'solid' : 'none'}
            options={[
              ['none', '透明'],
              ['solid', '纯色'],
            ]}
            onChange={(v) => set({ background: v === 'solid' ? '#24323f' : undefined })}
          />
          {data.background && (
            <Color color={data.background} label="背景颜色" onChange={(background) => set({ background })} />
          )}
        </div>
        <hr />
        <div className="three">
          <Num
            label="帧率"
            prefix="帧率"
            suffix="fps"
            min={0.000001}
            value={data.fps}
            onChange={(fps) => set({ fps })}
          />
          <Num
            label="总帧数"
            prefix="总帧"
            min={1}
            integer
            value={data.frames}
            onChange={(frames) => set({ frames })}
          />
          <Num
            label="时长"
            prefix="时长"
            suffix="秒"
            min={0.000001}
            step={0.1}
            value={data.frames / data.fps}
            onChange={(sec) => set({ frames: Math.max(1, Math.round(data.fps * sec)) })}
          />
        </div>
        {(pixel || data.origin) && (
          <div className="pair">
            <Num
              label="工程挂点 X"
              prefix="脚底 X"
              value={data.origin?.[0] ?? data.width / 2}
              onChange={(x) => set({ origin: [x, data.origin?.[1] ?? data.height] })}
            />
            <Num
              label="工程挂点 Y"
              prefix="脚底 Y"
              value={data.origin?.[1] ?? data.height}
              onChange={(y) => set({ origin: [data.origin?.[0] ?? data.width / 2, y] })}
            />
          </div>
        )}
        {!create && base.frames !== data.frames && (
          <label className="check">
            <input type="checkbox" checked={stretch} onChange={(e) => setStretch(e.currentTarget.checked)} />
            按新时长同比例移动关键帧和画格
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={data.loop} onChange={(e) => set({ loop: e.target.checked })} />
          循环播放，末尾与开头连续补间
        </label>
        {!create && window.lilt && <VideoOptions {...devices} remember />}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" onClick={run} disabled={!data.name.trim()}>
          {create ? (
            <>
              <FilePlus2 />
              新建画布
            </>
          ) : (
            <>
              <Check />
              保存设置
            </>
          )}
        </Btn>
      </div>
    </Dialog>
  )
}
function VectorImport({ source }: { source: Project }) {
  const [fit, setFit] = useState(false)
  const ref = useRef<HTMLCanvasElement>(null)
  const factor = Math.min(440 / source.width, 270 / source.height)
  useEffect(() => {
    render(ref.current!.getContext('2d')!, source, 0)
  }, [source])
  const add = () => {
    const layers = structuredClone(source.layers),
      p = get().p
    const k = fit ? Math.min(p.width / source.width, p.height / source.height) : 1
    for (const l of layers) {
      resizeLayer(l, k, k)
      l.x.base = (p.width - source.width * k) / 2
      l.y.base = (p.height - source.height * k) / 2
    }
    edit(
      '导入 SVG',
      (dest) => {
        dest.layers.push(...layers)
        Object.assign(dest.assets, source.assets)
      },
      {
        selected: layers.at(-1)!.id,
        pinId: undefined,
        tool: 'node',
        time: 0,
        channel: 'x',
        modal: undefined,
        vectorFile: undefined,
        shape: -1,
        node: -1,
      },
      true,
    )
  }
  return (
    <Dialog title="导入可编辑 SVG" cls="importDialog">
      <div className="dialogBody">
        <div className="row split">
          <strong className="filename">{source.name}</strong>
          <span>
            {source.width} × {source.height}
          </span>
        </div>
        <div className="importPreview checker">
          <canvas
            ref={ref}
            width={Math.max(1, Math.round(source.width * factor))}
            height={Math.max(1, Math.round(source.height * factor))}
          />
        </div>
        <p>
          {source.layers.length} 个图层 · {source.layers.reduce((n, l) => n + l.cells[0].paths.length, 0)}{' '}
          条矢量路径
        </p>
        <label className="check">
          <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
          加入时等比适应当前画布
        </label>
        <p className="muted">默认保留原尺寸。按 A 可逐点调整轮廓。</p>
      </div>
      <div className="dialogFoot">
        <Btn className="secondary" onClick={() => switchProject(() => install(source, undefined, false, true))}>
          以原尺寸新建
        </Btn>
        <Btn className="primary" onClick={add}>
          加入当前工程
        </Btn>
      </div>
    </Dialog>
  )
}
function Import() {
  const { file, p } = get(),
    { src, id, name } = file!,
    im = getImage(id),
    w = im.width,
    h = im.height
  const [sheet, setSheet] = useState<Sheet>({ ...single, cols: 2, rows: 2, hold: 4 })
  const [cells, setCells] = useState(false),
    [make, setMake] = useState(false),
    [fit, setFit] = useState(false),
    [pixel, asPixel] = useState(!!p.pixel)
  const patch = (obj: Partial<Sheet>) => setSheet({ ...sheet, ...obj })
  const settings = cells ? sheet : single
  const count =
    settings.order === 'singleCol'
      ? settings.rows
      : settings.order === 'singleRow'
        ? settings.cols
        : settings.rows * settings.cols
  const tooMany = count > w * h
  const width = Math.round(w / settings.cols) - 2 * settings.inset,
    height = Math.round(h / settings.rows) - 2 * settings.inset
  const invalid = tooMany || Math.min(width, height) < 1
  const run = () => {
    if (invalid) return
    if (make) {
      switchProject(async () => {
        try {
          const scene = await imageProject(name, src, settings, id)
          if (pixel) {
            if (scene.version === 1) scene.version = 2
            scene.pixel = makePalette(imageColors(im), true)
            scene.layers[0].pixel = true
          }
          install(scene, undefined, cells, true)
        } catch (e) {
          problem(e)
        }
      })
    } else {
      const layerId = uid()
      edit(
        '导入图片',
        (p) => {
          const l = addImage(p, name, id, src, settings, fit)
          l.id = layerId
          if (p.pixel) {
            l.pixel = true
            if (l.image) {
              l.image.x = Math.round(l.image.x)
              l.image.y = Math.round(l.image.y)
            }
            appendColors(p.pixel, imageColors(im))
          }
          if (cells) p.frames = Math.max(p.frames, Math.ceil(count * settings.hold))
        },
        {
          selected: layerId,
          pinId: undefined,
          channel: 'x',
          tool: 'move',
          time: 0,
          modal: undefined,
          file: undefined,
          shape: -1,
          node: -1,
        },
        true,
      )
    }
  }
  return (
    <Dialog title="导入图片" cls="importDialog">
      <div className="dialogBody">
        <div className="row split">
          <div className="row">
            <Image size={18} />
            <strong className="filename">{name}</strong>
          </div>
          <span>
            {w} × {h} px
          </span>
        </div>
        <div className="importPreview checker">
          <div className="previewBox" style={{ aspectRatio: w / h, width: Math.min((w / h) * 236, 440) }}>
            <img src={src} alt="待导入图片" />
            {cells && (
              <div
                className="sheetGuide"
                style={{ backgroundSize: 100 / sheet.cols + '% ' + 100 / sheet.rows + '%' }}
              >
                {!invalid &&
                  count < 256 &&
                  tiles(settings).map((i, n) => (
                    <span
                      key={i}
                      style={{
                        left: (100 * (i % sheet.cols)) / sheet.cols + '%',
                        top: (100 * Math.floor(i / sheet.cols)) / sheet.rows + '%',
                        width: 100 / sheet.cols + '%',
                        height: 100 / sheet.rows + '%',
                      }}
                    >
                      <b>{n + 1}</b>
                    </span>
                  ))}
              </div>
            )}
          </div>
        </div>
        <div className="tabs">
          <Btn active={!cells} onClick={() => setCells(false)}>
            <Image />
            单张图片
          </Btn>
          <Btn active={cells} onClick={() => setCells(true)}>
            <Grid3X3 />
            切分精灵表
          </Btn>
        </div>
        {cells && (
          <>
            <div className="three">
              <Num
                prefix="列"
                label="精灵表列数"
                value={sheet.cols}
                integer
                min={1}
                max={w}
                onChange={(cols) => patch({ cols, index: 0 })}
              />
              <Num
                prefix="行"
                label="精灵表行数"
                value={sheet.rows}
                integer
                min={1}
                max={h}
                onChange={(rows) => patch({ rows, index: 0 })}
              />
              <Num
                prefix="内缩"
                suffix="px"
                label="每格内缩"
                min={0}
                integer
                value={sheet.inset}
                onChange={(inset) => patch({ inset })}
              />
            </div>
            <div className="row">
              <Select
                label="播放顺序"
                options={[
                  ['row', '逐行'],
                  ['col', '逐列'],
                  ['singleCol', '只播一列'],
                  ['singleRow', '只播一行'],
                ]}
                value={sheet.order}
                onChange={(order) => patch({ order, index: 0 })}
              />
              {sheet.order.startsWith('single') && (
                <Num
                  prefix="第"
                  suffix={sheet.order === 'singleCol' ? '列' : '行'}
                  label="选择行列"
                  min={1}
                  integer
                  max={sheet.order === 'singleCol' ? sheet.cols : sheet.rows}
                  value={sheet.index + 1}
                  onChange={(v) => patch({ index: v - 1 })}
                />
              )}
              <Num
                prefix="每格"
                suffix="帧"
                label="画格时长"
                min={0.000001}
                value={sheet.hold}
                onChange={(hold) => patch({ hold })}
              />
            </div>
            {invalid ? (
              <span className="error">请减小内缩、行列数或分批切分。</span>
            ) : (
              <p className="muted">
                {count} 个画格 · 单格约 {width} × {height} px · {count * sheet.hold} 帧
              </p>
            )}
          </>
        )}
        <div className="tabs">
          <Btn active={!make} onClick={() => setMake(false)}>
            <Layers3 />
            加入当前工程
          </Btn>
          <Btn active={make} onClick={() => setMake(true)}>
            <PanelTop />
            以原尺寸新建
          </Btn>
        </div>
        {make && (
          <label className="check">
            <input type="checkbox" checked={pixel} onChange={(e) => asPixel(e.target.checked)} />
            像素工程 · 从图片提取色表
          </label>
        )}
        {!make && (
          <label className="check">
            <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
            等比适应画布（{p.width} × {p.height}）
          </label>
        )}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" disabled={invalid} onClick={run}>
          导入
          <ArrowRight />
        </Btn>
      </div>
    </Dialog>
  )
}
function keyed(
  c: HTMLCanvasElement,
  im: import('../core/images').Bitmap,
  color: string,
  tolerance: number,
  feather: number,
) {
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.clearRect(0, 0, c.width, c.height)
  ctx.drawImage(im, 0, 0, c.width, c.height)
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  const image = ctx.getImageData(0, 0, c.width, c.height),
    a = image.data
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.sqrt((r - a[i]) ** 2 + (g - a[i + 1]) ** 2 + (b - a[i + 2]) ** 2)
    if (d <= tolerance) a[i + 3] = 0
    else if (d < tolerance + feather) a[i + 3] *= (d - tolerance) / feather
  }
  ctx.putImageData(image, 0, 0)
}
function Chroma() {
  const l = selectedLayer(get()),
    im = getImage(l.image!.asset)
  const ref = useRef<HTMLCanvasElement>(null),
    k = Math.min(430 / im.width, 300 / im.height, 1)
  const [tol, setTol] = useState(30),
    [feather, setFeather] = useState(10),
    [busy, setBusy] = useState(false)
  const sample = (u: number, v: number) => {
    const c = canvas(1, 1).getContext('2d')!
    c.drawImage(im, Math.floor(u * im.width), Math.floor(v * im.height), 1, 1, 0, 0, 1, 1)
    return colorAt(c, 0, 0)
  }
  const [color, setColor] = useState(() => sample(0, 0))
  useEffect(() => keyed(ref.current!, im, color, tol, feather), [color, im, tol, feather])
  const execute = async () => {
    setBusy(true)
    try {
      const out = canvas(im.width, im.height)
      keyed(out, im, color, tol, feather)
      const src = out.toDataURL('image/png')
      if (src === 'data:,') throw Error('该位图过大，无法抠图')
      const asset = uid()
      keepBitmap(asset, out)
      const changed = edit('按颜色抠图', (p, l) => {
        p.assets[asset] = src
        l.image!.asset = asset
        pruneAssets(p)
      })
      if (changed) modal()
      else dropImages([asset])
    } catch (e) {
      problem(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title="按颜色抠图" locked={busy}>
      <div className="dialogBody">
        <canvas
          ref={ref}
          className="keyed checker"
          width={Math.max(1, im.width * k)}
          height={Math.max(1, im.height * k)}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setColor(sample((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height))
          }}
        />
        <div className="row">
          <Color color={color} label="移除颜色" onChange={setColor} />
          {color} · 点击图片取色，同色区域一起移除
        </div>
        <div className="fieldRow">
          <span>容差</span>
          <Slider value={tol} max={300} label="抠图容差" onChange={setTol} />
          <Num label="容差值" value={tol} min={0} max={440} onChange={setTol} />
        </div>
        <div className="fieldRow">
          <span>羽化</span>
          <Slider value={feather} max={120} label="抠图羽化" onChange={setFeather} />
          <Num value={feather} label="羽化值" min={0} onChange={setFeather} />
        </div>
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()} disabled={busy}>
          取消
        </Btn>
        <Btn className="primary" onClick={execute} disabled={busy}>
          应用
        </Btn>
      </div>
    </Dialog>
  )
}
function Help() {
  return (
    <Dialog title={'绘动 Lilt ' + (get().info?.version ?? '') + ' · 快速上手'} cls="helpDialog">
      <div className="dialogBody">
        <h2>从空白画布开始</h2>
        <p>
          按 <kbd>Ctrl + N</kbd> 新建工程，或按 <kbd>Ctrl + I</kbd> 导入图片。要让 AI 操作绘动，可把软件目录里的
          「AI → 先读我.md」交给它。
        </p>
        <h2>演出 · F3</h2>
        <p>
          选矢量图层，点「画稿与接点 →
          存为画稿」。给不同姿势标同名的脚和手，按脚放置画稿，在「线与飘带」把两端交给手。按 F3 返回画布。
        </p>
        <p>
          「程序图层」里可修改 AI
          的绘图代码、参数和关键帧。「逐拍表」可让多个动作共用一首歌。用「缓存播放」看复杂镜头；「平涂检查」里点问题可定位到帧。
        </p>
        <p>
          在「外观」勾选人物部件，开启「自动亮边」，调光向即可。细处自动收窄，局部用「框选避光区」排除。试好后点「添加外观」。
        </p>
        <p>
          导入中英文字幕后，在视频导出的「字幕版本」选「中、英、无字幕 + SRT」。大工程可用「文件 →
          另存压缩工程」。
        </p>
        <h2>动画制作台 · F2</h2>
        <p>
          打开「制作台」，在摄影表框选多层调整节奏。在「镜头」中加入动作，记录起止机位，再点「整片预览」。
          <kbd>Ctrl + E</kbd> 可导出当前动作、镜头或整片。滚轮只改变预览倍率，按中键平移。
        </p>
        <p>
          在「资产与角度」里引用角色、切换朝向。先建骨、绑部件，再存姿势和混合动作。移动到别的电脑前点「另存内嵌副本」。
        </p>
        <h2>贴图、画面特效和外部片段</h2>
        <p>
          <kbd>F3</kbd> 程序图层绑定贴图后，用 c.sprite 盖印。平涂检查可直接预检外部成片的闪光。
          <kbd>F2</kbd> 在「合成与特效」设置表演层或整幅特效。分窗可拖角做透视；「素材片段」可链接视频或 PNG
          序列。 旧工程先另存；1.12.0 不能打开带新数据的格式 5 工程。
        </p>
        <h2>圈选与返修</h2>
        <p>
          暂停后按 <kbd>N</kbd> 圈出问题。想标一整段就填起止帧（含首尾），或选「用播放区间」。写完按{' '}
          <kbd>Ctrl + Enter</kbd>。点批注卡可回看该段局部。本机 AI
          默认可立即读到批注和局部图，不必另存或导出。AI
          提交修改后仍在待办中。点「等你确认」核对后可确认或退回。
        </p>
        <h2>像素原画</h2>
        <p>
          新建时选「像素」。<kbd>X</kbd> 像素笔、<kbd>E</kbd> 橡皮、<kbd>K</kbd> 油漆桶、
          <kbd>M</kbd>{' '}
          框选后拖动，直接修改所有引用当前图块的画格。只改一处时先点图块名，选择「独立副本」。用「像素检查」找到异常帧。
        </p>
        <h2>动作与音乐</h2>
        <p>
          左上切换动作，旁边的加号可以合并另一份 .lilt，笑脸可套用表情。时间轴音符可导入 WAV、MP3 等音频和歌词；
          <kbd>Shift + B</kbd> 标落点，<kbd>[</kbd> 和 <kbd>]</kbd>{' '}
          标循环区间。区间只用于试听。多段对白、音效与音乐请用制作台的「混音与口型」。
        </p>
        <h2>让单张图动起来</h2>
        <p>
          导入图片，选「以原尺寸新建」。按 <kbd>D</kbd>{' '}
          从发梢中心向外拖出范围，在不同帧拖动控制点，或点「生成风吹」。用 <kbd>F</kbd> 固定不应变形的位置。按{' '}
          <kbd>J</kbd> 框住眼睛，校对肤色、角度和半径。
        </p>
        <h2>和 AI 一起画</h2>
        <p>
          左下角「蜂群总览」查看各成员的分工和合成预览；点击成员跟看单路绘制。<kbd>Ctrl + Z</kbd>{' '}
          可撤销最近一次操作。点「提交历史」可以只撤一名成员的修改。点「作画过程」看代码和每一笔。文件菜单里的「转到后台」会隐藏窗口，
          再次打开「绘动.exe」即可回来。
        </p>
        <h2>矢量精绘与动画</h2>
        <p>
          用 <kbd>P</kbd> 逐点落笔，按下拖动拉出手柄，点起点闭合，回车完成。<kbd>A</kbd>{' '}
          选路径再点节点，可精确输入坐标。滚轮跟随鼠标缩放，按住中键平移，<kbd>0</kbd> 适应，<kbd>1</kbd> 原大。
        </p>
        <p>
          时间和位置可输入小数。数值框中按上下键微调，Alt 缩小步长，Shift 放大。时间轴上 Alt 拖动到小数帧，Shift
          拖动复制关键帧。双击菱形编辑贝塞尔曲线。关闭自动关键帧，数值改变会作用于整条轨道。
        </p>
        <p>
          做连续形变：先画一条路径，跳到稍后的帧，点「复制画格」并调整节点，再在右侧「形状补间」选「平滑形变」。中间任意小数帧都能继续修形。
        </p>
        <h2>常用键位</h2>
        <div className="shortcuts">
          {[
            ['F2', '制作台 / 画布'],
            ['N', '画面批注'],
            ['空格', '播放 / 暂停'],
            ['← →', '逐帧'],
            ['B / E', '画笔 / 擦除'],
            ['V / H', '移动 / 平移'],
            ['Tab', '专注预览'],
            ['G', '切换网格'],
            ['Shift N / D', '空白 / 复制画格'],
            ['Ctrl Z / Y', '撤销 / 重做'],
            ['Ctrl S', '保存工程'],
            ['Ctrl E', '导出作品'],
          ].map(([k, v]) => (
            <div key={k}>
              <kbd>{k}</kbd>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="dialogFoot">
        <Btn className="primary" onClick={() => modal()}>
          回到画布
        </Btn>
      </div>
    </Dialog>
  )
}
export function Dialogs() {
  const id = useStudio((s) => s.modal)
  switch (id) {
    case 'audio':
      return <AudioDialog />
    case 'newNote':
      return <NoteDialog />
    case 'seeNote':
      return <SeeNote />
    case 'compare':
      return <CompareDialog />
    case 'parents':
      return <ParentDialog />
    case 'faces':
      return <FacesDialog />
    case 'clips':
      return <ClipsDialog />
    case 'palette':
      return <PaletteDialog />
    case 'qc':
      return <QualityDialog />
    case 'preview1':
      return <NativeDialog />
    case 'tilePicker':
      return <TileDialog />
    case 'new':
    case 'settings':
      return <Settings create={id === 'new'} />
    case 'import':
      return get().vectorFile ? <VectorImport source={get().vectorFile!} /> : <Import />
    case 'key':
      return <KeyDialog />
    case 'ai':
      return <AIDialog />
    case 'chroma':
      return <Chroma />
    case 'help':
      return <Help />
    case 'plan':
      return <PlanDialog />
    case 'export':
      return <ExportDialog />
    case 'saveFirst':
      return (
        <Dialog title="保存当前工程？">
          <div className="dialogBody">
            <p>「{get().p.name}」有未保存的修改。切换后，当前自动草稿会被新工程替换。</p>
          </div>
          <div className="dialogFoot">
            <Btn className="danger" onClick={() => resumeSwitch(false)}>
              放弃修改
            </Btn>
            <span className="grow" />
            <Btn autoFocus onClick={() => modal()}>
              取消
            </Btn>
            <Btn className="primary" onClick={() => resumeSwitch(true)}>
              保存并继续
            </Btn>
          </div>
        </Dialog>
      )
    default:
      return null
  }
}
