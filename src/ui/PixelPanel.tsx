import { useEffect, useState, useRef, useLayoutEffect } from 'react'
import {
  Brush,
  Grid2X2,
  PaintBucket,
  BoxSelect,
  Eraser,
  Palette,
  ScanSearch,
  LockKeyhole,
  LockKeyholeOpen,
  Plus,
  ImageDown,
  Copy,
  ChevronRight,
  ChevronDown,
  Expand,
  FileUp,
  Focus,
  Check,
  ChevronLeft,
  Sun,
  Moon,
} from 'lucide-react'
import { type Project, type Layer, activeCell, clamp, fmt } from '../core/model'
import { nativePixels } from '../core/render'
import { canvas, getImage, imageCrop, fileOf, rememberPath } from '../core/images'
import { appendColors, baseInk, extraTile, outputColors } from '../core/pixel'
import { inspectScene, type AuditReport } from '../core/inspection'
import { renameTile, setTile, tileName } from '../core/clips'
import { noteView } from '../core/review'
import { download } from '../io'
import {
  get,
  useStudio,
  tool,
  update,
  modal,
  selectedLayer,
  edit,
  notify,
  problem,
  brush,
  fitView,
} from '../studio'
import { Btn, Dialog, Num, Color, Select } from './parts'

function NativeView({ big = false }: { big?: boolean }) {
  const p = useStudio((s) => s.p),
    t = useStudio((s) => s.time),
    silhouette = useStudio((s) => s.silhouette)
  const c = useRef<HTMLCanvasElement>(null),
    wrap = useRef<HTMLDivElement>(null)
  const [pos, set] = useState({ x: 0, y: 0 })
  const [ratio, setRatio] = useState(devicePixelRatio)
  const drag = useRef({ startX: 0, startY: 0, ox: 0, oy: 0 })
  useLayoutEffect(() => {
    const el = c.current!
    nativePixels(p, t, { silhouette }, el)
  }, [p, t, silhouette])
  useEffect(() => {
    const resized = () => setRatio(devicePixelRatio)
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])
  return (
    <div
      className={'nativeView checker ' + (big ? 'big' : '') + (silhouette ? ' shadowView' : '')}
      ref={wrap}
      style={big ? undefined : { height: 'clamp(86px, ' + p.height / ratio + 'px, clamp(210px, 28dvh, 320px))' }}
      title="原始像素 1:1 · 拖动查看，双击居中"
      onDoubleClick={() => set({ x: 0, y: 0 })}
      onPointerDown={(e) => {
        drag.current = { startX: e.clientX, startY: e.clientY, ox: pos.x, oy: pos.y }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const d = drag.current,
          dx = Math.max(0, (p.width / ratio - e.currentTarget.clientWidth) / 2),
          dy = Math.max(0, (p.height / ratio - e.currentTarget.clientHeight) / 2)
        set({ x: clamp(d.ox + e.clientX - d.startX, -dx, dx), y: clamp(d.oy + e.clientY - d.startY, -dy, dy) })
      }}
    >
      <canvas
        ref={c}
        width={p.width}
        height={p.height}
        aria-label="原大预览"
        style={{
          width: p.width / ratio,
          height: p.height / ratio,
          transform: `translate(${Math.round(pos.x * ratio) / ratio}px,${Math.round(pos.y * ratio) / ratio}px)`,
        }}
      />
    </div>
  )
}
function Silhouette() {
  const v = useStudio((s) => s.silhouette)
  return (
    <label className="check">
      <input type="checkbox" checked={v} onChange={(e) => update({ silhouette: e.target.checked })} />
      纯黑剪影
    </label>
  )
}
export function MiniPreview() {
  const open = useStudio((s) => s.showMini)
  return (
    <div className="miniPreview">
      <div className="row">
        <Btn title="折叠或展开原大预览" onClick={() => update({ showMini: !open })}>
          {open ? <ChevronDown /> : <ChevronRight />}原大 1:1
        </Btn>
        <span className="grow" />
        <Silhouette />
        <Btn icon title="放大预览窗口" onClick={() => modal('preview1')}>
          <Expand />
        </Btn>
      </div>
      {open && <NativeView />}
    </div>
  )
}
export function NativeDialog() {
  return (
    <Dialog title="原大 1:1" cls="nativeDialog">
      <div className="dialogBody">
        <NativeView big />
        <Silhouette />
      </div>
    </Dialog>
  )
}
function CellThumb({ layer: l, tile }: { layer: Layer; tile: number }) {
  const el = useRef<HTMLCanvasElement>(null)
  const r = l.image!,
    im = getImage(r.asset),
    [x, y, w, h] = imageCrop(im, r, tile)
  const k = Math.min(120 / w, 120 / h, 1)
  useLayoutEffect(() => {
    const c = el.current!,
      ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(im, x, y, w, h, 0, 0, c.width, c.height)
  }, [x, y, w, h, im])
  return (
    <canvas
      ref={el}
      width={Math.max(1, Math.round(w * k))}
      height={Math.max(1, Math.round(h * k))}
      style={{ aspectRatio: w / h }}
    />
  )
}
function assign(index: number, t: number) {
  edit('设置图块', (p, l) => setTile(p, l, t, index), { selection: undefined })
}
export async function saveBitmap(l: Layer, t: number, one = false) {
  if (!l.image) return
  const im = getImage(l.image.asset),
    tile = activeCell(l, t).tile ?? 0
  const [x, y, w, h] = one ? imageCrop(im, l.image, tile) : [0, 0, im.width, im.height]
  const out = canvas(w, h),
    c = out.getContext('2d')!
  c.drawImage(im, x, y, w, h, 0, 0, w, h)
  const url = out.toDataURL(),
    name = one ? tileName(get().p, l, tile) : l.name
  if (!window.lilt) {
    download(await (await fetch(url)).blob(), name + '.png')
    return
  }
  const res = await window.lilt.saveBitmap(url, name, one ? undefined : fileOf(im))
  if (!res) return
  if (!one) rememberPath(im, res.path)
  notify((res.backup ? '已备份旧图并写入 · ' : '已保存 · ') + res.name, false, true)
}
export function TileControls({ l }: { l: Layer }) {
  const p = useStudio((s) => s.p),
    t = useStudio((s) => s.time)
  if (!l.image) return null
  const tile = activeCell(l, t).tile ?? 0,
    n = l.image.rows * l.image.cols
  return (
    <div className="tileSummary">
      <div className="row">
        <Btn icon title="前一图块" disabled={n < 2} onClick={() => assign((tile + n - 1) % n, t)}>
          <ChevronLeft />
        </Btn>
        <button
          className="tilePick"
          aria-label="选择或命名图块"
          title="选择或命名图块"
          onClick={() => modal('tilePicker')}
        >
          <span className="checker">
            <CellThumb layer={l} tile={tile} />
          </span>
          <strong>{tileName(p, l, tile)}</strong>
          <small>
            {tile + 1}/{n}
          </small>
        </button>
        <Btn icon title="后一图块" disabled={n < 2} onClick={() => assign((tile + 1) % n, t)}>
          <ChevronRight />
        </Btn>
      </div>
    </div>
  )
}
export function TileDialog() {
  const p = useStudio((s) => s.p),
    l = useStudio(selectedLayer),
    t = useStudio((s) => s.time)
  const tile = activeCell(l, t).tile ?? 0,
    n = l.image!.rows * l.image!.cols
  const [name, setName] = useState(p.tileNames?.[l.image!.asset]?.[tile] ?? ''),
    [err, error] = useState('')
  const [page, setPage] = useState(Math.floor(tile / 60))
  return (
    <Dialog title={l.name + ' · 选择图块'} cls="tileDialog">
      <div className="dialogBody">
        <p className="muted">点击图块，在第 {fmt(t)} 帧切换。编辑图块的像素，会同步到所有引用它的帧。</p>
        <div className="tileGrid">
          {Array.from({ length: Math.min(60, n - page * 60) }, (_, i) => i + page * 60).map((i) => (
            <button
              key={i}
              className={i === tile ? 'chosen' : ''}
              title={tileName(p, l, i)}
              onClick={() => {
                assign(i, t)
                modal()
              }}
            >
              <span className="checker">
                <CellThumb layer={l} tile={i} />
              </span>
              <small>
                {i + 1} · {tileName(p, l, i)}
              </small>
            </button>
          ))}
        </div>
        {n > 60 && (
          <div className="row">
            <Btn disabled={page === 0} onClick={() => setPage(page - 1)}>
              上一页
            </Btn>
            {page + 1} / {Math.ceil(n / 60)}
            <Btn disabled={(page + 1) * 60 >= n} onClick={() => setPage(page + 1)}>
              下一页
            </Btn>
          </div>
        )}
        <div className="row">
          <span className="nowrap">第 {tile + 1} 块</span>
          <input
            aria-label="图块名称"
            placeholder="例如：眼_闭"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Btn
            className="secondary"
            onClick={() => {
              if (
                name.trim() &&
                p.tileNames?.[l.image!.asset]?.some((v, i) => v === name.trim() && i !== tile)
              ) {
                error('名称重复')
                return
              }
              edit('命名图块', (p, l) => renameTile(p, l, tile, name))
              modal()
            }}
          >
            保存名称
          </Btn>
        </div>
        {err && <span className="error">{err}</span>}
      </div>
      <div className="dialogFoot">
        <Btn
          title="从当前像素创建独立图块"
          onClick={() => {
            edit('图块另存为副本', (p, l) => extraTile(p, l, t, true))
            modal()
          }}
        >
          <Copy />
          独立副本
        </Btn>
        <Btn
          onClick={() => {
            edit('新空图块', (p, l) => extraTile(p, l, t, false))
            modal()
          }}
        >
          <Plus />
          空白图块
        </Btn>
        <span className="grow" />
        <Btn className="primary" onClick={() => modal()}>
          完成
        </Btn>
      </div>
    </Dialog>
  )
}
function paletteChange(active: number) {
  const p = get().p,
    m = p.pixel!,
    idx = outputColors(m).indexOf(get().brush.color)
  edit(
    '切换色表',
    (p) => {
      p.pixel!.active = active
    },
    {},
    true,
  )
  if (idx >= 0) brush({ color: outputColors(get().p.pixel!)[idx] })
}
function lockPalette() {
  edit(
    '锁定色表',
    (p) => {
      p.pixel!.locked = !p.pixel!.locked
    },
    {},
    true,
  )
}
function chooseInk(c: string) {
  brush({ color: c })
  if (!['pixel', 'bucket'].includes(get().tool)) tool('pixel')
}
function Swatches({
  colors,
  active,
  pick,
  big = false,
}: {
  colors: string[]
  active: number
  pick: (index: number) => void
  big?: boolean
}) {
  const count = big ? 144 : 90
  const [page, setPage] = useState(0),
    pages = Math.max(1, Math.ceil(colors.length / count))
  const offset = Math.min(page, pages - 1) * count
  return (
    <>
      <div className="chipMatrix">
        {colors.slice(offset, offset + count).map((c, i) => (
          <button
            key={i}
            title={c}
            aria-label={big ? '色表项 ' + (i + offset + 1) : '像素色 ' + c}
            className={i + offset === active ? 'selectedColor' : ''}
            style={{ backgroundColor: c }}
            onClick={() => pick(i + offset)}
          />
        ))}
      </div>
      {pages > 1 && (
        <div className="row split">
          <Btn icon title="上一页颜色" disabled={offset === 0} onClick={() => setPage(offset / count - 1)}>
            <ChevronLeft />
          </Btn>
          <small>
            {offset + 1}–{Math.min(offset + count, colors.length)} / {colors.length}
          </small>
          <Btn
            icon
            title="下一页颜色"
            disabled={offset / count + 1 >= pages}
            onClick={() => setPage(offset / count + 1)}
          >
            <ChevronRight />
          </Btn>
        </div>
      )}
    </>
  )
}
export function PaletteSection() {
  const m = useStudio((s) => s.p.pixel),
    b = useStudio((s) => s.brush)
  if (!m) return null
  const colors = outputColors(m)
  return (
    <section className="section paletteSection">
      <div className="heading">
        <h2>
          色表 <span className="count">{colors.length}</span>
        </h2>
        <div className="row">
          <Btn icon active={m.locked} title={m.locked ? '解锁色表' : '锁定色表'} onClick={lockPalette}>
            {m.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
          </Btn>
          <Btn icon title="管理色表" onClick={() => modal('palette')}>
            <Palette />
          </Btn>
        </div>
      </div>
      <div className="row">
        <Select
          label="色表版本"
          value={String(m.active)}
          options={[['0', '原色 · 白天'], ...m.variants.map((v, i) => [String(i + 1), v.name] as const)]}
          onChange={(v) => paletteChange(Number(v))}
        />
        <Btn className="secondary" title="检查像素和接缝" onClick={() => modal('qc')}>
          <ScanSearch />
          像素检查
        </Btn>
      </div>
      <Swatches colors={colors} active={colors.indexOf(b.color)} pick={(i) => chooseInk(colors[i])} />
    </section>
  )
}
export function PixelPanel() {
  const l = useStudio(selectedLayer),
    mode = useStudio((s) => s.tool),
    t = useStudio((s) => s.time),
    nib = useStudio((s) => s.nib)
  const b = useStudio((s) => s.brush),
    m = useStudio((s) => s.p.pixel),
    onion = useStudio((s) => s.onion)
  return (
    <>
      <section className="section pixEdit">
        <div className="heading">
          <h2>图块原画</h2>
          <span className="muted">{l.name}</span>
        </div>
        {l.image ? (
          <>
            <TileControls l={l} />
            <div className="pixelTools">
              {(
                [
                  ['pixel', '像素笔', Grid2X2],
                  ['erase', '橡皮', Eraser],
                  ['bucket', '油漆桶', PaintBucket],
                  ['marquee', '框选', BoxSelect],
                ] as const
              ).map(([id, label, Icon]) => (
                <Btn key={id} active={mode === id} onClick={() => tool(id)}>
                  <Icon />
                  {label}
                </Btn>
              ))}
            </div>
            <div className="row">
              <Color
                label="像素颜色"
                color={b.color}
                onChange={(c) => {
                  const ink = m?.locked ? baseInk(m, c) : c
                  chooseInk(m?.locked ? outputColors(m)[m.colors.indexOf(ink)] : c)
                }}
              />
              <span className="hexLabel">{b.color}</span>
              <Num
                prefix="笔宽"
                suffix="格"
                integer
                min={1}
                max={Math.max(l.image.w, l.image.h)}
                label="像素笔宽度"
                value={nib}
                onChange={(nib) => update({ nib })}
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={onion}
                onChange={() => update({ onion: !onion, playing: false })}
              />
              洋葱皮 · 前格红 / 后格蓝
            </label>
            <div className="row">
              <Btn
                className="accentGhost"
                title="保存整张原始尺寸的 PNG 精灵表"
                onClick={() => saveBitmap(l, t).catch(problem)}
              >
                <ImageDown />
                存回 PNG
              </Btn>
              <Btn title="单独导出当前图块" onClick={() => saveBitmap(l, t, true).catch(problem)}>
                另存此块
              </Btn>
            </div>
          </>
        ) : (
          <p>这是矢量层。选择位图层或新建像素层后，再修改图块。</p>
        )}
      </section>
      <PaletteSection />
      <section className="section">
        <Btn className="secondary" onClick={() => tool('brush')}>
          <Brush />
          转到矢量画笔
        </Btn>
      </section>
    </>
  )
}
function foreignColors(p: Project) {
  if (!p.pixel) return []
  const allowed = new Set(p.pixel.colors.map((c) => c.toLowerCase())),
    found = new Set<string>()
  const refs = new Set(p.layers.filter((l) => l.image).map((l) => l.image!.asset))
  for (const id of refs) {
    const im = getImage(id)
    for (const c of imageColors(im)) if (!allowed.has(c)) found.add(c)
  }
  return [...found]
}
import { imageColors } from '../core/pixel'
export function PaletteDialog() {
  const p = useStudio((s) => s.p),
    m = p.pixel!,
    colors = outputColors(m),
    foreign = foreignColors(p)
  const [err, fail] = useState(''),
    [selected, select] = useState(0)
  const [name, rename] = useState('自定义')
  const input = useRef<HTMLInputElement>(null)
  const add = (source: string[], label: string) => {
    if (!label.trim() || m.variants.some((a) => a.name === label.trim())) throw Error('请为色表起一个新名字')
    if (source.length !== m.colors.length || !source.every((c) => /^#[a-f0-9]{6}$/i.test(c)))
      throw Error('需要 ' + m.colors.length + ' 个 #RRGGBB 颜色，顺序与原色表对应')
    edit(
      '新增色表',
      (p) => {
        const m = p.pixel!
        m.variants.push({ name: label.trim(), colors: source.slice() })
        m.active = m.variants.length
      },
      {},
      true,
    )
    fail('')
    rename('色表 ' + (m.variants.length + 2))
  }
  const open = async (f: File) => {
    try {
      const text = (await f.text()).trim().replace(/^\uFEFF/, '')
      const list = /^[{[]/.test(text) ? JSON.parse(text) : text.split(/[\s,]+/)
      add(Array.isArray(list) ? list : (list.colors ?? list.palette ?? []), f.name.replace(/\.[^.]+$/, ''))
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <Dialog title="工程色表" cls="paletteDialog">
      <div className="dialogBody">
        <div className="row wrap">
          <Btn active={m.active === 0} onClick={() => paletteChange(0)}>
            <Sun />
            白天
          </Btn>
          {m.variants.map((v, i) => (
            <Btn key={i} active={m.active === i + 1} onClick={() => paletteChange(i + 1)}>
              <Moon />
              {v.name}
            </Btn>
          ))}
          <span className="grow" />
          <Btn active={m.locked} onClick={lockPalette}>
            {m.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
            {m.locked ? '已锁定' : '可加色'}
          </Btn>
        </div>
        <Swatches colors={colors} active={selected} pick={select} big />
        <div className="row">
          <span>
            第 {selected + 1} 色 · {m.colors[selected]} → {colors[selected]}
          </span>
          {m.active > 0 && (
            <Color
              label="替换颜色"
              color={colors[selected]}
              onChange={(color) =>
                edit(
                  '更换色表颜色',
                  (p) => {
                    p.pixel!.variants[m.active - 1].colors[selected] = color
                  },
                  {},
                  true,
                )
              }
            />
          )}
          <span className="grow" />
          <Btn
            className="secondary"
            onClick={() => {
              chooseInk(colors[selected])
              modal()
            }}
          >
            用此色绘制
          </Btn>
        </div>
        <div className="row">
          <input aria-label="新色表名称" value={name} onChange={(e) => rename(e.target.value)} />
          <Btn
            className="secondary"
            onClick={() => {
              try {
                add(colors, name)
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          >
            <Copy />
            复制当前色表
          </Btn>
        </div>
        <div className="row">
          <input
            ref={input}
            hidden
            type="file"
            accept=".json,.txt,.hex"
            onChange={(e) => {
              if (e.target.files?.[0]) void open(e.target.files[0])
            }}
          />
          <Btn onClick={() => input.current?.click()}>
            <FileUp />
            导入替换色表
          </Btn>
          <Btn
            onClick={() =>
              download(
                new Blob([JSON.stringify(colors, null, 2)], { type: 'application/json' }),
                'palette.json',
              )
            }
          >
            导出色表 JSON
          </Btn>
        </div>
        <p className="muted">
          锁定后，画笔取最近的色表色。复制或导入替换色表，再单击色块调整映射。整部作品同步预览，原始 PNG 不变。
        </p>
        {foreign.length > 0 && (
          <div className="paletteWarn">
            <strong>原图有 {foreign.length} 个表外色</strong>
            <div className="chipMatrix">
              {foreign.slice(0, 72).map((c) => (
                <button key={c} title={c} style={{ backgroundColor: c }} onClick={() => chooseInk(c)} />
              ))}
            </div>
            <Btn
              disabled={m.locked}
              onClick={() => edit('纳入表外色', (p) => appendColors(p.pixel!, foreign), {}, true)}
            >
              加入原色表
            </Btn>
          </div>
        )}
        {err && <p className="error">{err}</p>}
      </div>
      <div className="dialogFoot">
        <Btn className="primary" onClick={() => modal()}>
          完成
        </Btn>
      </div>
    </Dialog>
  )
}
export function QualityDialog() {
  const p = useStudio((s) => s.p)
  const [report, done] = useState<AuditReport>(),
    [n, progress] = useState(0),
    [err, fail] = useState('')
  useEffect(() => {
    let alive = true
    inspectScene(p, (i) => {
      if (!alive) throw Error('中止')
      progress(i)
    })
      .then((v) => {
        if (alive) done(v)
      })
      .catch((e) => {
        if (alive) fail(e.message)
      })
    return () => {
      alive = false
    }
  }, [p])
  const jump = (time: number, pt?: { x: number; y: number }) => {
    update({
      time,
      playing: false,
      modal: undefined,
      inspectPoint: pt,
      view: pt ? noteView(p, { ...pt, w: 8, h: 8 }) : fitView,
    })
  }
  return (
    <Dialog title="像素检查">
      <div className="dialogBody">
        {!report && !err && (
          <>
            <span>
              {n} / {p.frames} 帧
            </span>
            <progress max={p.frames} value={n} />
          </>
        )}
        {err && <span className="error">{err}</span>}
        {report && (
          <>
            <strong>
              {report.frames} 帧 · {report.issues.length} 项待核对
            </strong>
            <div className="row split">
              首尾差 {report.seam} 格 · 最大相邻差 {report.maxStep} 格
              <Btn className="secondary" onClick={() => jump(0)}>
                首帧
              </Btn>
              <Btn className="secondary" onClick={() => jump(p.frames - 1)}>
                末帧
              </Btn>
            </div>
            <p className="muted">
              半透明与表外色在颜色归位前检查。漏底只提示被多个可见部件包围的 1–4
              格透明洞，第一帧原有的洞只列一次。
            </p>
            {!report.issues.length && (
              <div className="row">
                <Check />
                未发现异常
              </div>
            )}
            <div className="issues">
              {report.issues.map((item, i) => (
                <button key={i} onClick={() => jump(item.frame, item.point)}>
                  <Focus />第 {item.frame} 帧 · {item.kind}
                  <span className="grow" />
                  {item.amount} 格 <ChevronRight />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>关闭</Btn>
      </div>
    </Dialog>
  )
}
