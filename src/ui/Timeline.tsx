import { useMemo, useState, useRef, useLayoutEffect, type CSSProperties, type PointerEvent as PE } from 'react'
import {
  Play,
  Pause,
  SkipBack,
  ChevronFirst,
  ChevronLast,
  Repeat2,
  StepBack,
  StepForward,
  Layers2,
  Diamond,
  Plus,
  Copy,
  Minus,
  ChartSpline,
  ChevronsRight,
  Film,
  ImagePlus,
  Trash2,
  CircleDot,
  Maximize,
  ChevronDown,
} from 'lucide-react'
import {
  type Layer,
  type Project,
  type Track,
  type Channel,
  type Pin,
  type Key,
  type Ease,
  type Bezier,
  fmt,
  clamp,
  labels,
  poseChannels,
  lookup,
  near,
  easingLabels,
  activeCell,
  insertCell,
  allTracks,
} from '../core/model'
import { value, putKey, dropKey, defaultBezier, easeAt } from '../core/motion'
import { editCel } from '../core/morph'
import { AudioTools, AudioRow } from './AudioTrack'
import { audition, stopCue } from '../core/audio'
import { problem } from '../studio'
import { extraTile } from '../core/pixel'
import { setTile } from '../core/clips'
import { Btn, Dialog, Num, Select, KeyButton, Separator } from './parts'
import {
  get,
  useStudio,
  selectedLayer,
  selectedPin,
  play,
  step,
  scrub,
  update,
  modal,
  edit,
  notify,
  toggleKey,
  tool,
} from '../studio'

type Row = {
  key: string
  label: string
  keys: number[]
  layer: string
  pin?: string
  channel?: Channel
  cells?: boolean
  tint: string
  summary?: boolean
}
const colors = ['#ad98ff', '#69dfbb', '#f6b278', '#74bcf6', '#ed94b5', '#b9d446']
function times(tracks: Track[]) {
  return [...new Set(tracks.flatMap((tr) => tr.keys.map((k) => k.t)))].sort((a, b) => a - b)
}
function tracks(p: Project, l: Layer, overview: boolean) {
  const rows: Row[] = []
  const cel = (l: Layer) =>
    rows.push({
      key: 'cells' + l.id,
      label: '画格',
      keys: l.cells.map((c) => c.t),
      layer: l.id,
      cells: true,
      tint: '#ffca80',
    })
  const prop = (channel: Channel, q?: Pin) => {
    const tr = lookup(l, q?.id, channel)
    rows.push({
      key: (q?.id ?? l.id) + channel,
      label: q ? q.name + ' · ' + labels[channel].replace('偏移 ', '') : labels[channel],
      layer: l.id,
      pin: q?.id,
      channel,
      keys: tr.keys.map((k) => k.t),
      tint: q?.kind === 'blink' ? '#b3a0ff' : colors[rows.length % colors.length],
    })
  }
  function rig(q: Pin) {
    if (q.kind === 'blink') prop('close', q)
    if (q.kind === 'warp') {
      prop('dx', q)
      prop('dy', q)
    }
  }
  if (overview) {
    p.layers
      .slice()
      .reverse()
      .forEach((it, i) => {
        const hasCells = it.cells.length > 1
        const keys = times(allTracks(it))
        rows.push({
          key: it.id,
          label: it.name,
          keys: keys.length ? keys : it.cells.map((c) => c.t),
          layer: it.id,
          summary: true,
          cells: !keys.length && hasCells,
          tint: colors[i % colors.length],
        })
      })
  } else {
    if (l.cells.length > 1 || !l.image) cel(l)
    const hasKeys = poseChannels.filter((k) => l[k].keys.length)
    for (const k of hasKeys) prop(k)
    for (const q of l.pins) rig(q)
    for (const k of poseChannels) if (!hasKeys.includes(k)) prop(k)
    if (l.cells.length === 1 && l.image) cel(l)
  }
  return rows
}
function focus(row: Row, t: number) {
  const s = get()
  const extra: Partial<typeof s> = {
    selected: row.layer,
    pinId: row.pin,
    channel: row.channel ?? 'x',
    time: clamp(t, 0, s.p.frames - 0.000001),
    playing: false,
    node: -1,
    shape: -1,
    selection: undefined,
    inspectPoint: undefined,
  }
  if (row.pin) {
    const q = s.p.layers.find((l) => l.id === row.layer)?.pins.find((q) => q.id === row.pin)
    extra.tool = q?.kind === 'blink' ? 'blink' : 'pin'
  } else if (s.pinId || row.summary) extra.tool = 'move'
  update(extra)
}
type Grip = {
  resume: boolean
  start: number
  t: number
  row?: Row
  copy: boolean
  target?: number
  dragged: boolean
}
function shift(row: Row, from: number, to: number, copy: boolean) {
  if (near(from, to) || row.summary) return
  edit(copy ? '复制关键帧' : '移动关键帧', (_p, l) => {
    if (row.cells) {
      const c = l.cells.find((c) => near(c.t, from))
      if (!c || l.cells.some((c) => near(c.t, to))) throw Error('目标位置已有画格')
      const when = c.when ? { ...c.when, offset: (c.when.offset ?? 0) + to - from } : undefined
      if (copy) l.cells.push({ ...c, t: to, when, paths: c.paths.map((a) => ({ ...a })) })
      else {
        if (near(c.t, 0)) throw Error('首张画格需要从 0 开始')
        c.t = to
        c.when = when
      }
      l.cells.sort((a, b) => a.t - b.t)
    } else if (row.channel) {
      const tr = lookup(l, row.pin, row.channel),
        k = tr.keys.find((k) => near(k.t, from))
      if (!k) return
      if (tr.keys.some((k) => near(k.t, to))) throw Error('这一位置已有关键帧')
      const { v, ease, curve, when } = k
      if (!copy) dropKey(tr, from)
      putKey(tr, to, v, ease, curve)
      if (when) tr.keys.find((k) => near(k.t, to))!.when = { ...when, offset: (when.offset ?? 0) + to - from }
    }
  })
}
export function celAction(mode: 'blank' | 'copy' | 'delete') {
  const { time, p } = get(),
    l = selectedLayer(get())
  const exists = l.cells.some((c) => near(c.t, time))
  if (mode === 'delete') {
    if (!exists || !time || l.cells.length < 2) {
      notify('请选择非首格的画格起点')
      return
    }
    edit(
      '删除画格',
      (_p, l) => {
        l.cells = l.cells.filter((c) => !near(c.t, time))
      },
      { shape: -1, node: -1 },
    )
  } else {
    let t = time
    if (exists) t = Math.floor(time) + 1
    while (l.cells.some((c) => near(c.t, t))) t++
    if (t >= p.frames) {
      notify('请在工程设置中延长时长')
      return
    }
    edit(
      mode === 'copy' ? '复制画格' : '插入空白画格',
      (p, l) => {
        if (mode === 'copy') editCel(l, p, t, true)
        else if (p.pixel && l.image) {
          extraTile(p, l, t, false)
          activeCell(l, t).paths = []
        } else insertCell(l, t)
      },
      { time: t, shape: -1, node: -1 },
    )
    if (mode === 'blank') tool(p.pixel ? 'pixel' : 'brush')
  }
}
function niceStep(n: number) {
  const pow = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 5, 10].find((v) => v * pow >= n)! * pow
}
function Interval() {
  const s = useStudio((s) => s.time),
    l = useStudio(selectedLayer),
    q = useStudio(selectedPin),
    channel = useStudio((s) => s.channel)
  const easing = useStudio((s) => s.interpolation)
  const tr = lookup(l, q?.id, channel),
    k = tr.keys.findLast((k) => k.t <= s + 1e-8)
  const change = (ease: Ease) => {
    update({ interpolation: ease })
    if (k)
      edit('更改补间', (_p, l, q) => {
        lookup(l, q?.id, channel).keys.find((a) => near(a.t, k.t))!.ease = ease
      })
    if (ease === 'bezier' && k) modal('key')
  }
  return (
    <div className="interval">
      <Btn icon title="精调关键帧与贝塞尔曲线" disabled={!k} onClick={() => modal('key')}>
        <ChartSpline />
      </Btn>
      <Select
        label="补间曲线"
        value={k?.ease ?? easing}
        onChange={change}
        options={Object.entries(easingLabels) as [Ease, string][]}
      />
    </div>
  )
}
export function Timeline() {
  const p = useStudio((s) => s.p),
    l = useStudio(selectedLayer),
    t = useStudio((s) => s.time),
    q = useStudio(selectedPin),
    channel = useStudio((s) => s.channel)
  const playing = useStudio((s) => s.playing),
    onion = useStudio((s) => s.onion),
    auto = useStudio((s) => s.autoKey)
  const [overview, setOverview] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [scroll, setScroll] = useState(0)
  const [width, setWidth] = useState(700)
  const [grip, setGrip] = useState<Grip>()
  const root = useRef<HTMLDivElement>(null),
    ruler = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => tracks(p, l, overview), [p, l, overview])
  const w = Math.max(60, width - 30) * zoom
  const unit = w / p.frames,
    at = (n: number) => 14 + n * unit
  const tick = niceStep(55 / unit),
    left = Math.max(0, scroll / unit - 2),
    right = Math.min(p.frames, (scroll + width) / unit + 2)
  const ticks: number[] = []
  for (let i = Math.floor(left / tick); i <= Math.ceil(right / tick) && ticks.length < 200; i++)
    if (i * tick <= p.frames + 1e-8) ticks.push(i * tick)
  const sticky = p.audio ? 88 : p.notes?.length || p.range || p.markers?.length ? 60 : 32
  const stepGrid = tick / 5
  const groupStep = tick * unit
  useLayoutEffect(() => {
    const el = root.current!
    const resize = () =>
      setWidth(el.clientWidth - parseFloat(getComputedStyle(el).getPropertyValue('--trackSide')))
    const obs = new ResizeObserver(resize)
    obs.observe(el)
    resize()
    return () => obs.disconnect()
  }, [])
  useLayoutEffect(() => {
    setZoom(1)
    setScroll(0)
    root.current!.scrollLeft = 0
  }, [p.frames])
  useLayoutEffect(() => {
    if (!overview) root.current!.scrollTop = 0
  }, [l.id, overview])
  useLayoutEffect(() => {
    if (q) setOverview(false)
  }, [q?.id])
  useLayoutEffect(() => {
    // Keep visible keys under the pointer. Selecting a row should never
    // reorder rows between the two clicks of a double click.
    const host = root.current!,
      row = host.querySelector<HTMLElement>('.currentTrack')
    if (!row || overview || (!q && l.pins.length && !lookup(l, undefined, channel).keys.length)) return
    if (row.offsetTop < host.scrollTop + sticky) host.scrollTop = Math.max(0, row.offsetTop - sticky)
    else if (row.offsetTop + row.offsetHeight > host.scrollTop + host.clientHeight)
      host.scrollTop = Math.max(0, row.offsetTop - sticky)
  }, [l.id, q?.id, channel, overview])
  useLayoutEffect(() => {
    const el = root.current
    if (!el || zoom === 1 || grip) return
    const pos = at(t)
    if (pos < el.scrollLeft || pos > el.scrollLeft + width) el.scrollLeft = Math.max(0, pos - width * 0.2)
  }, [t, zoom])
  const zoomTo = (n: number) => {
    const next = clamp(n, 1, Math.max(1, (4096 * p.frames) / width))
    const x = at(t) - scroll
    setZoom(next)
    const pos = 14 + (((w * next) / zoom) * t) / p.frames
    requestAnimationFrame(() => {
      if (root.current) root.current.scrollLeft = pos - x
    })
  }
  const read = (e: PE, exact = false) => {
    const raw = (e.clientX - ruler.current!.getBoundingClientRect().left - 14) / unit
    return clamp(exact || e.altKey ? raw : Math.round(raw), 0, p.frames - (exact || e.altKey ? 0.000001 : 1))
  }
  const down = (e: PE, row?: Row, k?: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const time = k ?? read(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    setGrip({
      resume: playing,
      start: e.clientX,
      t: time,
      row: k !== undefined ? row : undefined,
      copy: e.shiftKey,
      dragged: false,
    })
    if (row) focus(row, time)
    else scrub(time)
  }
  const move = (e: PE) => {
    if (!grip) return
    const dragged = grip.dragged || Math.abs(e.clientX - grip.start) > 2
    if (!dragged) return
    const t = read(e)
    setGrip({ ...grip, dragged, target: t })
    scrub(t)
    if (p.audio) void audition(p, t).catch(problem)
  }
  const up = () => {
    if (grip?.dragged && grip.row && grip.target !== undefined) shift(grip.row, grip.t, grip.target, grip.copy)
    stopCue()
    if (grip?.resume && grip.dragged) update({ playing: true })
    setGrip(undefined)
  }
  const clickKey = (row: Row) => {
    focus(row, t)
    if (row.channel) toggleKey(row.channel)
  }
  const tile = activeCell(l, t).tile,
    tiles = l.image ? l.image.cols * l.image.rows : 0
  return (
    <section className="timeline" aria-label="时间轴">
      <div className="timeControls">
        <div className="transport">
          <Btn icon title="回到开头  Home" onClick={() => scrub(0)}>
            <SkipBack />
          </Btn>
          <Btn icon title="上一帧  ←" onClick={() => step(-1)}>
            <StepBack />
          </Btn>
          <Btn className="play" icon title={playing ? '暂停  空格' : '播放  空格'} onClick={play}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </Btn>
          <Btn icon title="下一帧  →" onClick={() => step(1)}>
            <StepForward />
          </Btn>
          <Btn
            icon
            title="循环播放和首尾补间"
            active={p.loop}
            onClick={() =>
              edit(
                '切换循环',
                (p) => {
                  p.loop = !p.loop
                },
                {},
                true,
              )
            }
          >
            <Repeat2 />
          </Btn>
        </div>
        <div className="timeCode">
          <Num
            label="当前帧（可输入小数）"
            value={t}
            onChange={scrub}
            min={0}
            max={p.frames - 0.000001}
            digits={4}
            step={1}
          />
          <span>/ {p.frames} 帧</span>
        </div>
        <Btn className="fps" title="设置帧率和时长" onClick={() => modal('settings')}>
          {fmt(p.fps, 3)} fps
          <ChevronDown />
        </Btn>
        <Separator />
        <Btn icon title="空白画格  Shift + N" onClick={() => celAction('blank')}>
          <ImagePlus />
        </Btn>
        <Btn icon title="复制画格  Shift + D" onClick={() => celAction('copy')}>
          <Copy />
        </Btn>
        <Btn icon title="删除画格" onClick={() => celAction('delete')}>
          <Trash2 />
        </Btn>
        <Btn
          icon
          title="洋葱皮 · 叠看前后画格"
          active={onion}
          onClick={() => update({ onion: !onion, playing: false })}
        >
          <Layers2 />
        </Btn>
        <AudioTools />
        <span className="grow" />
        <Btn
          className="auto"
          title="开启时在当前帧记录调整，关闭时整体平移轨道"
          active={auto}
          onClick={() => update({ autoKey: !auto })}
        >
          <CircleDot />
          <span>自动关键帧</span>
        </Btn>
        <Separator />
        <div className="timeZoom">
          <Btn icon title="缩小时间轴" disabled={zoom <= 1} onClick={() => zoomTo(zoom / 2)}>
            <Minus />
          </Btn>
          <Btn icon title="显示全部时间轴" onClick={() => zoomTo(1)}>
            <Maximize />
          </Btn>
          <Btn icon title="放大时间轴" onClick={() => zoomTo(zoom * 2)}>
            <Plus />
          </Btn>
        </div>
      </div>
      <div
        className="tracks"
        ref={root}
        onScroll={(e) => setScroll(e.currentTarget.scrollLeft)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => setGrip(undefined)}
        onLostPointerCapture={() => setGrip(undefined)}
      >
        <div
          className="trackInner"
          style={
            {
              '--lineWidth': w + 28 + 'px',
              '--minor': stepGrid * unit + 'px',
              '--major': groupStep + 'px',
            } as CSSProperties
          }
        >
          <div className="rulerRow">
            <div className="trackLeft switchRow">
              <Select
                label="时间轴视图"
                options={[
                  ['tracks', '轨道'],
                  ['layers', '图层'],
                ]}
                value={overview ? 'layers' : 'tracks'}
                onChange={(v) => setOverview(v === 'layers')}
              />
              <Interval />
            </div>
            <div className="ruler" ref={ruler} onPointerDown={(e) => down(e)}>
              {ticks.map((v, i) => (
                <span className="tick" key={i} style={{ left: at(v) }}>
                  {fmt(v, 4)}
                </span>
              ))}
              <div className="playFlag" style={{ left: at(t) }} />
            </div>
          </div>
          <AudioRow p={p} unit={unit} scroll={scroll} width={width} time={t} onSeek={(e) => down(e)} />
          {rows.map((row) => {
            const selected =
              row.layer === l.id &&
              (row.summary || (!row.cells && row.channel === channel && row.pin === q?.id))
            const current = row.keys.some((n) => near(n, t))
            return (
              <div
                key={row.key}
                className={'trackRowItem ' + (selected ? 'currentTrack' : '')}
                style={{ '--tint': row.tint } as CSSProperties}
              >
                <div className="trackLeft">
                  <button className="trackTitle" onClick={() => focus(row, t)}>
                    {row.cells ? <Film /> : <i />}
                    <span>{row.label}</span>
                  </button>
                  {row.channel ? (
                    <KeyButton
                      title={row.label}
                      current={current}
                      keyed={row.keys.length > 0}
                      onClick={() => clickKey(row)}
                    />
                  ) : (
                    <Btn
                      icon
                      title={row.cells ? '复制画格' : '展开图层轨道'}
                      onClick={() => {
                        focus(row, t)
                        if (row.summary) setOverview(false)
                        else celAction('copy')
                      }}
                    >
                      {row.summary ? <ChevronsRight /> : <Plus />}
                    </Btn>
                  )}
                </div>
                <div
                  className="trackGrid"
                  onPointerDown={(e) => down(e, row)}
                  onDoubleClick={() => {
                    if (row.cells && !row.summary) celAction('copy')
                    else if (row.channel) toggleKey(row.channel)
                  }}
                >
                  {row.keys.length > 1 && !row.cells && (
                    <div
                      className="trackBand"
                      style={{ left: at(row.keys[0]), width: (row.keys.at(-1)! - row.keys[0]) * unit }}
                    />
                  )}
                  {row.keys.map((k, i) => {
                    const end = row.keys[i + 1] ?? p.frames
                    const shift = grip?.row?.key === row.key && near(k, grip.t) && !grip.copy && grip.dragged
                    if ((row.cells ? end : k) < left || k > right) return null
                    return (
                      <button
                        key={i}
                        className={(row.cells ? 'cellClip' : 'dotKey') + (near(k, t) ? ' here' : '')}
                        style={{
                          left: at(shift ? grip.target! : k),
                          width: row.cells ? Math.max(1, unit * (end - k) - 2) : undefined,
                        }}
                        title={row.label + ' · ' + fmt(k) + ' 帧'}
                        aria-label={row.label + ' · ' + fmt(k) + ' 帧'}
                        onPointerDown={(e) => down(e, row, k)}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          if (row.channel) modal('key')
                        }}
                        onClick={(e) => {
                          if (!e.detail) focus(row, k)
                        }}
                      >
                        {row.cells ? (
                          <span>{unit * (end - k) > 28 ? i + 1 : ''}</span>
                        ) : (
                          <Diamond fill="currentColor" />
                        )}
                      </button>
                    )
                  })}
                  <div className="playLine" style={{ left: at(t) }} />
                </div>
              </div>
            )
          })}
        </div>
      </div>
      {tiles > 1 && (
        <div className="sheetControls">
          <Film size={15} />
          当前图块
          <Btn
            icon
            title="上一个图块"
            onClick={() =>
              edit('设置图块', (_p, l) => {
                setTile(_p, l, t, ((tile ?? 0) + tiles - 1) % tiles)
              })
            }
          >
            <ChevronFirst />
          </Btn>
          <Num
            label="精灵图块编号"
            min={1}
            max={tiles}
            integer
            value={(tile ?? 0) + 1}
            onChange={(v) =>
              edit('设置图块', (_p, l) => {
                setTile(_p, l, t, v - 1)
              })
            }
          />
          <span>/ {tiles}</span>
          <Btn
            icon
            title="下一个图块"
            onClick={() =>
              edit('设置图块', (_p, l) => {
                setTile(_p, l, t, ((tile ?? 0) + 1) % tiles)
              })
            }
          >
            <ChevronLast />
          </Btn>
          <span>
            第 {l.cells.indexOf(activeCell(l, t)) + 1} / {l.cells.length} 格
          </span>
        </div>
      )}
    </section>
  )
}

export function KeyDialog() {
  const s = get(),
    l = selectedLayer(s),
    q = selectedPin(s)
  const tr = lookup(l, q?.id, s.channel)
  const initial = tr.keys.findLast((k) => k.t <= s.time + 1e-8)
  const [key, set] = useState<Key>(initial ?? { t: s.time, v: value(tr, s.time, s.p), ease: s.interpolation })
  const bezier = key.curve ?? defaultBezier
  const change = (i: number, x: number) => {
    const b = [...bezier] as Bezier
    b[i] = i % 2 ? x : clamp(x, 0, 1)
    set({ ...key, curve: b, ease: 'bezier' })
  }
  const [active, setActive] = useState<number>()
  function drag(e: PE<SVGSVGElement>) {
    if (active === undefined) return
    const r = e.currentTarget.getBoundingClientRect()
    const b = [...bezier] as Bezier
    b[active] = clamp((((e.clientX - r.left) / r.width) * 340 - 40) / 260, 0, 1)
    b[active + 1] = (192 - ((e.clientY - r.top) / r.height) * 224) / 160
    set({ ...key, curve: b, ease: 'bezier' })
  }
  const apply = () => {
    if (initial && !near(key.t, initial.t) && tr.keys.some((k) => near(k.t, key.t))) {
      notify('该时间已有关键帧', true)
      return
    }
    edit(
      '调整关键帧',
      (_p, l, pin) => {
        const tr = lookup(l, pin?.id, s.channel)
        if (initial) dropKey(tr, initial.t)
        putKey(tr, key.t, key.v, key.ease, key.curve)
        if (initial?.when)
          tr.keys.find((k) => near(k.t, key.t))!.when = {
            ...initial.when,
            offset: (initial.when.offset ?? 0) + key.t - initial.t,
          }
      },
      { time: key.t },
    )
    modal()
  }
  const pts = Array.from(
    { length: 121 },
    (_, i) => 40 + (i / 120) * 260 + ',' + (192 - 160 * easeAt(i / 120, key.ease, bezier)),
  ).join(' ')
  return (
    <Dialog title={'关键帧 · ' + (q ? q.name + ' / ' : '') + labels[s.channel]} cls="keyDialog">
      <div className="dialogBody">
        <div className="pair">
          <Num
            value={key.t}
            prefix="时间"
            suffix="帧"
            min={0}
            max={s.p.frames}
            step={0.1}
            label="精确帧号"
            onChange={(t) => set({ ...key, t })}
          />
          <Num value={key.v} prefix="值" label="关键帧数值" onChange={(v) => set({ ...key, v })} />
        </div>
        <div className="fieldRow">
          <span>到下一帧</span>
          <Select
            label="关键帧插值"
            options={Object.entries(easingLabels) as [Ease, string][]}
            value={key.ease}
            onChange={(ease) => set({ ...key, ease })}
          />
        </div>
        <svg
          className="curve"
          viewBox="0 0 340 224"
          onPointerMove={drag}
          onPointerUp={() => setActive(undefined)}
          onPointerCancel={() => setActive(undefined)}
        >
          <path
            d="M40 32H300V192H40Z M40 112H300 M170 32V192 M40 192L300 32"
            stroke="#434b59"
            strokeDasharray="5 3"
            fill="none"
          />
          <polyline points={pts} stroke="var(--mint)" strokeWidth={2.5} fill="none" />
          {[0, 2].map((i) => {
            const x = 40 + bezier[i] * 260,
              y = 192 - bezier[i + 1] * 160
            return (
              <g key={i} opacity={key.ease === 'bezier' ? 1 : 0.35}>
                <line x1={i ? 300 : 40} y1={i ? 32 : 192} x2={x} y2={y} stroke="#baafff" strokeWidth={1.5} />
                <circle
                  cx={x}
                  cy={y}
                  r={6}
                  fill="#baafff"
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setActive(i)
                  }}
                />
              </g>
            )
          })}
        </svg>
        <div className="four">
          {bezier.map((n, i) => (
            <Num
              key={i}
              prefix={['X₁', 'Y₁', 'X₂', 'Y₂'][i]}
              label={'手柄 ' + i}
              value={n}
              step={0.01}
              onChange={(x) => change(i, x)}
            />
          ))}
        </div>
      </div>
      <div className="dialogFoot">
        {initial && (
          <Btn
            className="danger"
            onClick={() => {
              edit('移除关键帧', (_p, l, q) => dropKey(lookup(l, q?.id, s.channel), initial.t))
              modal()
            }}
          >
            移除关键帧
          </Btn>
        )}
        <span className="grow" />
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" onClick={apply}>
          应用
        </Btn>
      </div>
    </Dialog>
  )
}
