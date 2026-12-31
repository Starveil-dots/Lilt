import { useEffect, useRef, useState, memo, lazy, Suspense } from 'react'
import {
  FilePlus2,
  FileArchive,
  FolderOpen,
  Save,
  SaveAll,
  Undo2,
  Redo2,
  ChevronDown,
  ImagePlus,
  Download,
  HelpCircle,
  Plus,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  LockKeyhole,
  LockKeyholeOpen,
  Trash2,
  Copy,
  Settings2,
  Layers3,
  Folder,
  X,
  CheckCircle2,
  CircleAlert,
  FileJson2,
  Clapperboard,
  MonitorDown,
  Link2,
} from 'lucide-react'
import { type Layer, type Project, clamp, mod, activeCell } from '../core/model'
import { displayFrame as render } from '../core/render'
import { getImage, imageCrop } from '../core/images'
import { handles } from '../core/art'
import { point, transform } from '../core/motion'
import {
  type Tool,
  useStudio,
  get,
  update,
  selectedLayer,
  selectLayer,
  edit,
  modal,
  scrub,
  play,
  step,
  history,
  addLayer,
  deleteLayer,
  reorder,
  duplicate,
  tool,
  removeSelected,
  confirmPlan,
  watchDrawing,
} from '../studio'
import { save, openProject, pick, loadFile } from '../io'
import { Music2 } from 'lucide-react'
import { soundtrack, stopCue } from '../core/audio'
import { beat, bound } from './AudioTrack'
import { problem } from '../studio'
import { Btn, Separator } from './parts'
import { Stage } from './Stage'
import { Inspector } from './Inspector'
import { Timeline, celAction } from './Timeline'
import { Assistant } from './Assistant'
import { DrawingView } from './DrawingView'
const Workspace = lazy(() => import('./production/Workspace').then((module) => ({ default: module.Workspace })))
import { readyPreview, afterPresentation, nextPresented } from './PreviewButton'
import { primeSequence } from './sequence'
import { canPresent, pauseStream } from './sequence-stream'
import { openDesk, openMainDesk, openInk } from '../production'
import { audioGroup, soundView } from '../core/production/audio'
import { Dialogs } from './Dialogs'
import { ActionBar, ParentButton } from './Actions'
import { Columns2, MessageSquarePlus, Waypoints } from 'lucide-react'

function Header() {
  const desk = useStudio((s) => s.desk)
  const ink = useStudio((s) => !!s.deskPage && s.deskPage !== 'history')
  const name = useStudio((s) => s.p.name),
    past = useStudio((s) => s.past),
    future = useStudio((s) => s.future)
  const dirty = useStudio((s) => s.p !== s.saved),
    status = useStudio((s) => s.status)
  const menu = useRef<HTMLDivElement>(null)
  const items = [
    [FilePlus2, '新建工程', 'Ctrl N', () => modal('new')],
    [FolderOpen, '打开工程', 'Ctrl O', openProject],
    [ImagePlus, '导入图片', 'Ctrl I', () => pick()],
    [Save, '保存工程', 'Ctrl S', () => save()],
    [SaveAll, '另存为', 'Ctrl Shift S', () => save(true)],
    [FileArchive, '另存压缩工程', 'gzip', () => save(true, false, true)],
    [Settings2, '工程设置', '', () => modal('settings')],
    [MessageSquarePlus, '画面批注', 'N', () => tool('note')],
    [Columns2, '两版对比', '', () => modal('compare')],
    [Music2, '音轨与歌词', '', () => modal('audio')],
    [FileJson2, '导入 AI 画稿', '', () => pick('.json')],
    [MonitorDown, '转到后台', '', () => window.lilt?.windowMode('hide').catch(problem)],
    [Download, '导出作品', 'Ctrl E', () => modal('export')],
  ] as const
  return (
    <header className="titlebar">
      <div className="brand">
        <img src="./lilt.svg" alt="" />
        <h1>
          绘动 <b>Lilt</b>
        </h1>
      </div>
      <Separator />
      <Btn className="fileButton" popoverTarget="fileOptions">
        文件
        <ChevronDown />
      </Btn>
      <div className="fileOptions" ref={menu} id="fileOptions" popover="auto">
        {items
          .filter(([Icon]) => Icon !== MonitorDown || window.lilt)
          .map(([Icon, label, key, doIt]) => (
            <button
              key={label}
              onClick={() => {
                menu.current?.hidePopover()
                doIt()
              }}
            >
              <Icon />
              <span>{label}</span>
              <small>{key}</small>
            </button>
          ))}
      </div>
      <Btn title="新建工程  Ctrl + N" onClick={() => modal('new')}>
        <FilePlus2 />
        <span>新建</span>
      </Btn>
      <Btn icon title="打开工程  Ctrl + O" className="wideTop" onClick={openProject}>
        <FolderOpen />
      </Btn>
      <Btn title="导入图片  Ctrl + I" onClick={() => pick()}>
        <ImagePlus />
        <span className="wideTop">导入</span>
      </Btn>
      <Btn icon title="保存工程  Ctrl + S" onClick={() => save()}>
        <Save />
      </Btn>
      <Separator />
      <Btn
        icon
        title={'撤销  Ctrl + Z' + (past.length ? ' · ' + past.at(-1)!.label : '')}
        disabled={!past.length}
        onClick={() => {
          if (get().watching) watchDrawing(false)
          history()
        }}
      >
        <Undo2 />
      </Btn>
      <Btn
        icon
        title={'重做  Ctrl + Y' + (future.length ? ' · ' + future.at(-1)!.label : '')}
        disabled={!future.length}
        onClick={() => {
          if (get().watching) watchDrawing(false)
          history(true)
        }}
      >
        <Redo2 />
      </Btn>
      <div className="documentName">
        <Btn title="作品名称与工程设置" onClick={() => modal('settings')}>
          <span>{name}</span>
          <ChevronDown />
        </Btn>
        {dirty && (
          <i
            className={status}
            title={
              status === 'error'
                ? '草稿保存失败'
                : status === 'saved'
                  ? '已保存本机草稿，Ctrl + S 保存工程文件'
                  : '有未保存的修改'
            }
          />
        )}
      </div>
      <span className="grow" />
      <Btn title="动画制作台  F2" active={!!desk && !ink} className="deskTrigger" onClick={openMainDesk}>
        <Clapperboard />
        <span>制作台</span>
      </Btn>
      <Btn title="演出与平涂  F3" active={!!desk && ink} className="deskTrigger" onClick={() => openInk()}>
        <Waypoints />
        <span>演出</span>
      </Btn>
      <Btn icon title="帮助与快捷键  F1" onClick={() => modal('help')}>
        <HelpCircle />
      </Btn>
      <Btn className="primary export" title="导出作品  Ctrl + E" onClick={() => modal('export')}>
        <Download size={16} />
        导出
      </Btn>
    </header>
  )
}
const Thumbnail = memo(function Thumbnail({
  layer: l,
  width,
  height,
  assetTime,
}: {
  layer: Layer
  width: number
  height: number
  assetTime: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!.getContext('2d', { willReadFrequently: true })!
    const k = 78 / Math.max(width, height)
    const p = get().p
    if (p.pixel && l.image) {
      const src = getImage(l.image.asset)
      const [x, y, w, h] = imageCrop(src, l.image, activeCell(l, assetTime).tile ?? 0)
      const factor = 69 / Math.max(w, h)
      c.clearRect(0, 0, 80, 80)
      c.imageSmoothingEnabled = false
      c.drawImage(src, x, y, w, h, 40 - (w * factor) / 2, 40 - (h * factor) / 2, w * factor, h * factor)
      return
    }
    render(c, p, assetTime, {
      view: [k, 0, 0, k, (80 - width * k) / 2, (80 - height * k) / 2],
      background: null,
      layerOnly: l.id,
    })
    // Fit small accent layers to their thumbnails for recognisable silhouettes.
    const a = c.getImageData(0, 0, 80, 80).data
    let minX = 80,
      minY = 80,
      maxX = 0,
      maxY = 0,
      pixels = 0
    for (let j = 0; j < 6400; j++)
      if (a[j * 4 + 3] > 20) {
        pixels++
        const x = j % 80,
          y = Math.floor(j / 80)
        minX = Math.min(x, minX)
        maxX = Math.max(maxX, x)
        minY = Math.min(y, minY)
        maxY = Math.max(maxY, y)
      }
    const extent = Math.max(maxX - minX, maxY - minY) + 4
    if (pixels < 100 && !l.image && activeCell(l, assetTime).paths.length) {
      let best = { diameter: 0, x: 0, y: 0 }
      const m = transform(l, p, assetTime)
      for (const path of activeCell(l, assetTime).paths) {
        if (path.d.length > 2500 || path.erase) continue
        const arr = handles(path.d).map((pt) => point(m, pt.x, pt.y))
        const x = arr.map((p) => p.x),
          y = arr.map((p) => p.y)
        const diameter = Math.max(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y))
        if (diameter > best.diameter)
          best = {
            diameter,
            x: (Math.min(...x) + Math.max(...x)) / 2,
            y: (Math.min(...y) + Math.max(...y)) / 2,
          }
      }
      if (best.diameter > 0) {
        const z = 50 / best.diameter
        render(c, p, assetTime, {
          view: [z, 0, 0, z, 40 - best.x * z, 40 - best.y * z],
          background: null,
          layerOnly: l.id,
        })
      }
    } else if (extent > 4 && extent < 66) {
      const scale = 72 / extent
      render(c, p, assetTime, {
        view: [
          k * scale,
          0,
          0,
          k * scale,
          40 - ((minX + maxX) / 2 - (80 - width * k) / 2) * scale,
          40 - ((minY + maxY) / 2 - (80 - height * k) / 2) * scale,
        ],
        background: null,
        layerOnly: l.id,
      })
    }
  }, [l, width, height, assetTime])
  return <canvas ref={ref} className="thumb checker" width="80" height="80" aria-hidden="true" />
})
function LayerItem({ p, l, selected }: { p: Project; l: Layer; selected: boolean }) {
  const owner = useStudio(
    (s) =>
      s.team.find(
        (w) =>
          w.drawing.live &&
          w.locks.some((c) => c.layer === '*' || (c.clip === (p.action?.id ?? 'main') && c.layer === l.id)),
      )?.agent,
  )
  const el = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (selected) el.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  const [editing, rename] = useState(false),
    [label, setLabel] = useState(l.name)
  const t = useStudio((s) => (selected && s.p === p ? activeCell(l, s.time).t : 0))
  const paths = activeCell(l, t).paths.length
  const children = p.layers.filter((o) => o.parent === l.id).length
  const detail = [
    l.live?.program?.enabled
      ? '程序'
      : l.live?.part
        ? '分件'
        : l.live?.cord
          ? l.live.cord.end
            ? '连线'
            : '飘带'
          : l.live?.text
            ? '文字'
            : l.live?.cards
              ? l.live.cards.length + ' 个换画键'
              : '',
    l.pins.length ? l.pins.length + ' 个控制点' : '',
    l.cells.length > 1 ? l.cells.length + ' 个画格' : '',
    !l.image && paths ? paths + ' 条路径' : '',
    !paths && children ? children + ' 个子层' : '',
  ].filter(Boolean)
  const toggle = (key: 'visible' | 'locked') =>
    edit(
      key === 'visible' ? '切换显隐' : '切换锁定',
      (p) => {
        p.layers.find((a) => a.id === l.id)![key] = !l[key]
      },
      {},
      true,
    )
  const begin = () => {
    setLabel(l.name)
    rename(true)
  }
  const finish = () => {
    if (label.trim() && l.name !== label.trim())
      edit(
        '重命名图层',
        (p) => {
          p.layers.find((a) => a.id === l.id)!.name = label.trim()
        },
        {},
        true,
      )
    rename(false)
  }
  return (
    <li ref={el} className={'layerItem ' + (selected ? 'selected ' : '') + (!l.visible ? 'invisible' : '')}>
      <Btn
        className="visibleBtn"
        icon
        title={(l.visible ? '隐藏' : '显示') + l.name}
        onClick={() => toggle('visible')}
      >
        {l.visible ? <Eye /> : <EyeOff />}
      </Btn>
      {editing ? (
        <input
          value={label}
          aria-label="图层名称"
          autoFocus
          onFocus={(e) => e.target.select()}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Enter') finish()
            if (e.key === 'Escape') rename(false)
          }}
          onChange={(e) => setLabel(e.target.value)}
        />
      ) : (
        <button
          className="selectLayer"
          aria-pressed={selected}
          title={l.name + ' · 双击重命名'}
          onClick={() => {
            selectLayer(l.id)
            if (['pin', 'anchor', 'blink'].includes(get().tool)) tool('move')
          }}
          onDoubleClick={begin}
        >
          {children > 0 && !l.image && !paths ? (
            <span className="thumb groupIcon">
              <Folder />
            </span>
          ) : (
            <Thumbnail layer={l} width={p.width} height={p.height} assetTime={t} />
          )}
          <span className="layerLabel">
            <strong>
              {l.parent && <Link2 size={12} />}
              {l.name}
            </strong>
            {owner ? (
              <small className="layerWorker">{owner} · 绘制中</small>
            ) : (
              <small>{detail.join(' · ') || (l.image ? '位图' : '空白图层')}</small>
            )}
          </span>
        </button>
      )}
      <Btn
        icon
        className={'lockBtn ' + (l.locked ? '' : 'unlocked')}
        title={(l.locked ? '解锁' : '锁定') + l.name}
        onClick={() => toggle('locked')}
      >
        {l.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
      </Btn>
    </li>
  )
}
function Left() {
  const p = useStudio((s) => s.p),
    l = useStudio(selectedLayer),
    i = p.layers.indexOf(l)
  return (
    <aside className="left" aria-label="图层与 AI 协作">
      <ActionBar />
      <div className="layersHead heading">
        <h2>
          <Layers3 />
          图层<span className="count">{p.layers.length}</span>
        </h2>
        <div className="row">
          <ParentButton />
          <Btn icon title="导入图层" onClick={() => pick()}>
            <ImagePlus />
          </Btn>
          <Btn icon title="新建绘图层" onClick={addLayer}>
            <Plus />
          </Btn>
        </div>
      </div>
      <ol className="layerStack">
        {p.layers
          .slice()
          .reverse()
          .map((o) => (
            <LayerItem key={o.id} l={o} p={p} selected={o.id === l.id} />
          ))}
      </ol>
      <div className="layerActions">
        <Btn icon title="上移一层" disabled={i === p.layers.length - 1} onClick={() => reorder(1)}>
          <ArrowUp />
        </Btn>
        <Btn icon title="下移一层" disabled={i === 0} onClick={() => reorder(-1)}>
          <ArrowDown />
        </Btn>
        <Separator />
        <Btn icon title="复制图层" onClick={duplicate}>
          <Copy />
        </Btn>
        <Btn icon title="新建绘图层  Ctrl + Shift + N" onClick={addLayer}>
          <Plus />
        </Btn>
        <span className="grow" />
        <Btn
          className="trash"
          icon
          title="删除图层"
          disabled={l.locked || p.layers.length < 2}
          onClick={deleteLayer}
        >
          <Trash2 />
        </Btn>
      </div>
      <Assistant />
    </aside>
  )
}
const shortcuts: Record<string, Tool> = {
  v: 'move',
  h: 'hand',
  b: 'brush',
  p: 'pen',
  e: 'erase',
  l: 'line',
  r: 'box',
  o: 'oval',
  x: 'pixel',
  k: 'bucket',
  m: 'marquee',
  n: 'note',
  i: 'dropper',
  a: 'node',
  d: 'pin',
  j: 'blink',
  f: 'anchor',
}
function hotkey(e: KeyboardEvent) {
  const s = get(),
    el = e.target as HTMLElement
  if (
    s.modal ||
    s.busy ||
    e.isComposing ||
    el.matches('textarea,input,select,[contenteditable=true]') ||
    document.querySelector(':popover-open')
  )
    return
  const k = e.key.toLowerCase()
  if (e.key === ' ' && el.matches('button:focus-visible') && el.closest('.aiSettings,.fileOptions')) return
  const run = (fn: () => unknown) => {
    e.preventDefault()
    fn()
  }
  if (k === 'f1' && s.desk) return run(() => modal('help'))
  if (k === 'f2' && !s.preview) return run(openMainDesk)
  if (k === 'f3' && !s.preview) return run(() => openInk())
  if (s.desk && !s.watching && !(e.ctrlKey || e.metaKey)) {
    if (k === 'escape')
      return run(() => {
        const wide = document.querySelector<HTMLButtonElement>(
          '.production.theater .pTransport button[title="退出大图预览"]',
        )
        if (wide) wide.click()
        else openDesk()
      })
    return
  }
  if (s.watching) {
    if (k === 'escape')
      return run(() => (s.watchId && s.watchId !== '*' ? watchDrawing(true, '*') : watchDrawing(false)))
    if ((e.ctrlKey || e.metaKey) && k === 'z' && !s.preview)
      return run(() => {
        watchDrawing(false)
        history(e.shiftKey)
      })
    return
  }
  if (s.preview) {
    if (k === 'escape') return run(() => confirmPlan(false))
    if (k === 'enter') return run(() => confirmPlan(true))
    if (k === ' ') return run(play)
    return
  }
  if (e.ctrlKey || e.metaKey) {
    if (k === 's') return run(() => save(e.shiftKey))
    if (k === 'n') return run(e.shiftKey ? addLayer : () => modal('new'))
    if (k === 'o') return run(openProject)
    if (k === 'i') return run(() => pick())
    if (k === 'e') return run(() => modal('export'))
    if (k === 'z') return run(() => history(e.shiftKey))
    if (k === 'y') return run(() => history(true))
    if (k === 'd') return run(duplicate)
    return
  }
  if (e.shiftKey && k === 'b') return run(beat)
  if (k === '[' || k === ']') return run(() => bound(k === '['))
  if (e.shiftKey && k === 'n') return run(() => celAction('blank'))
  if (e.shiftKey && k === 'd') return run(() => celAction('copy'))
  if (k === ' ') return run(play)
  if (k === 'arrowleft') return run(() => step(e.shiftKey ? -10 : -1))
  if (k === 'arrowright') return run(() => step(e.shiftKey ? 10 : 1))
  if (k === 'home') return run(() => scrub(0))
  if (k === 'end') return run(() => scrub(s.p.frames - 1))
  if (k === 'delete') return run(removeSelected)
  if (k === 'g') return run(() => update({ grid: !s.grid }))
  if (k === 'f1') return run(() => modal('help'))
  if (k === 'tab' && (!s.hud || el === document.body || el.tagName === 'CANVAS'))
    return run(() => update({ hud: !s.hud }))
  if (k === 'escape' && !s.hud) return run(() => update({ hud: true }))
  if (k === 'escape' && s.selection) return run(() => update({ selection: undefined }))
  if (k === 'escape' && s.tool !== 'pen') return run(() => tool('move'))
  if (shortcuts[k]) return run(() => tool(shortcuts[k]))
}
function playback() {
  const { time, p } = get()
  const buffered = !!readyPreview(p)
  let origin = 0
  const [a, b] = p.range ?? [0, p.frames]
  const from = time < a || time >= b ? a : time
  stopCue()
  let sound: ReturnType<typeof soundtrack>,
    id = 0,
    cancelled = false
  let lastIndex = Math.floor(from) - 1,
    warmed = false
  const draw = (now: number) => {
    if (cancelled || !get().playing) return
    origin ||= performance.now()
    const passed = (sound ? sound.current() : Math.max(0, now - origin) / 1000) * p.fps
    const wanted = Math.floor(from + passed + 1e-8)
    const index = nextPresented(wanted, lastIndex, (buffered || warmed) && !sound)
    if (!p.range && !p.loop && index >= b) {
      update({ time: b - 1, playing: false })
      return
    }
    const source = a + mod(index - a, b - a)
    const t = clamp(Math.floor(source + 1e-8), 0, p.frames - 1)
    try {
      if (warmed && !canPresent(p, t)) {
        id = requestAnimationFrame(draw)
        return
      }
    } catch (e) {
      update({ playing: false })
      problem(e)
      return
    }
    lastIndex = index
    if (t !== get().time) update({ time: t })
    id = requestAnimationFrame(draw)
  }
  const start = async () => {
    if (!buffered) warmed = await primeSequence(p, from, () => cancelled || !get().playing)
    if (buffered || warmed) await afterPresentation()
    if (cancelled) return
    const mix = audioGroup(p).length ? await soundView(p) : p
    if (cancelled) return
    sound = soundtrack(mix, from, problem)
    id = requestAnimationFrame(draw)
  }
  void start().catch((e) => {
    if (!cancelled) {
      problem(e)
      update({ playing: false })
    }
  })
  return () => {
    cancelled = true
    pauseStream(p)
    cancelAnimationFrame(id)
    sound?.stop()
  }
}
function Toast() {
  const toast = useStudio((s) => s.toast)
  const progress = useStudio((s) => s.progress)
  if (progress)
    return (
      <div className="toastRegion">
        <div className="toast">本机 AI 正在导出 · {progress}</div>
      </div>
    )
  return (
    <div role="status" className="toastRegion">
      {toast && (
        <div className={'toast ' + (toast.err ? 'error' : '')}>
          {toast.err ? <CircleAlert /> : <CheckCircle2 />}
          <span>{toast.msg}</span>
          {toast.reveal && (
            <Btn onClick={() => window.lilt?.reveal()}>
              <Folder />
              显示文件
            </Btn>
          )}
          <Btn icon title="关闭提示" onClick={() => update({ toast: undefined })}>
            <X />
          </Btn>
        </div>
      )}
    </div>
  )
}
export default function App() {
  const playing = useStudio((s) => s.playing),
    watching = useStudio((s) => s.watching),
    desk = useStudio((s) => s.desk),
    deskPage = useStudio((s) => s.deskPage),
    background = useStudio((s) => s.background),
    loaded = useStudio((s) => s.loaded),
    hud = useStudio((s) => s.hud)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    if (playing && loaded && !background && !watching) return playback()
  }, [playing, loaded, background, watching])
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (get().modal || (e.target as Element).matches('input,textarea')) return
      const image = e.clipboardData?.files[0]
      if (image) void loadFile(image)
    }
    const stop = (e: Event) => e.preventDefault()
    window.addEventListener('paste', paste)
    window.addEventListener('keydown', hotkey)
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('paste', paste)
      window.removeEventListener('keydown', hotkey)
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])
  if (background) return null
  if (!loaded)
    return (
      <div className="loading">
        <img src="./lilt.svg" alt="" />
        绘动 Lilt
      </div>
    )
  return (
    <div
      className={'workspace' + (watching ? ' watching' : hud ? '' : ' focus') + (window.lilt ? ' native' : '')}
      style={height ? ({ '--timeline': height + 'px' } as React.CSSProperties) : undefined}
    >
      <Header />
      {watching ? (
        <DrawingView />
      ) : desk ? (
        <Suspense fallback={<main className="pLoading">正在打开制作台…</main>}>
          <Workspace key={deskPage ?? 'main'} />
        </Suspense>
      ) : (
        <>
          {hud && <Left />}
          <Stage />
          {hud && (
            <>
              <Inspector />
              <div className="bottom">
                <button
                  className="resize"
                  aria-label="调整时间轴高度，方向键微调"
                  onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      setHeight(clamp(window.innerHeight - e.clientY, 128, window.innerHeight - 445))
                  }}
                  onDoubleClick={() => setHeight(0)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                      setHeight(
                        clamp(
                          (height || 210) + (e.key === 'ArrowUp' ? 24 : -24),
                          128,
                          window.innerHeight - 445,
                        ),
                      )
                  }}
                />
                <Timeline />
              </div>
            </>
          )}
        </>
      )}
      <Toast />
      <Dialogs />
    </div>
  )
}
