import { openHistory } from '../production'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  ClipboardCopy,
  Eye,
  Layers3,
  Network,
  Pause,
  Play,
  Radio,
  ShieldAlert,
} from 'lucide-react'
import { actions, clipProject, current } from '../core/clips'
import { drawingEnd } from '../core/drawing'
import { type Work, working, combined } from '../core/swarm'
import { type Project, clamp, fmt } from '../core/model'
import { displayFrame as render } from '../core/render'
import { get, notify, problem, useStudio, watchDrawing } from '../studio'
import { Btn, Select, Slider } from './parts'

const Preview = memo(function Preview({
  p,
  time,
  label,
  cut = false,
}: {
  p: Project
  time: number
  label: string
  cut?: boolean
}) {
  const box = useRef<HTMLDivElement>(null),
    image = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const host = box.current!,
      el = image.current!
    function paint() {
      const scale = Math.min(host.clientWidth / p.width, host.clientHeight / p.height)
      if (!scale) return
      const dpr = window.devicePixelRatio
      const w = Math.max(1, Math.round(scale * p.width * dpr)),
        h = Math.max(1, Math.round(scale * p.height * dpr))
      if (el.width !== w) el.width = w
      if (el.height !== h) el.height = h
      el.style.width = w / dpr + 'px'
      el.style.height = h / dpr + 'px'
      const c = el.getContext('2d', { willReadFrequently: cut })!
      render(c, p, time, { background: cut ? null : p.background })
      // Small parts such as eyes would otherwise occupy just one or two
      // screen pixels. Fit them in their own card, never in the shared view.
      if (cut) {
        delete host.dataset.detail
        const data = c.getImageData(0, 0, w, h).data
        let x0 = w,
          x1 = -1,
          y0 = h,
          y1 = -1
        for (let k = 3; k < data.length; k += 4) {
          if (!data[k]) continue
          const x = ((k - 3) / 4) % w,
            y = Math.floor((k - 3) / (4 * w))
          x0 = Math.min(x0, x)
          x1 = Math.max(x1, x)
          y0 = Math.min(y0, y)
          y1 = Math.max(y1, y)
        }
        const zoom = Math.min(w / (x1 - x0 + 1), h / (y1 - y0 + 1), 48) * 0.74
        if (x1 >= 0 && zoom > 1.6) {
          render(c, p, time, {
            background: null,
            view: [
              (zoom * w) / p.width,
              0,
              0,
              (zoom * h) / p.height,
              (w - (x0 + x1 + 1) * zoom) / 2,
              (h - (y0 + y1 + 1) * zoom) / 2,
            ],
          })
          host.dataset.detail = '局部'
        }
      }
    }
    const observer = new ResizeObserver(paint)
    observer.observe(host)
    return () => observer.disconnect()
  }, [p, time, cut])
  return (
    <div className="swarmSurface" ref={box}>
      <canvas className="checker" aria-label={label} ref={image} />
    </div>
  )
})

const Member = memo(function Member({ w }: { w: Work }) {
  const saved = useStudio((s) => s.records.find((item) => item.id === w.id))
  const { p, time } = drawingEnd(w.drawing)
  const visible = useMemo(() => {
    const own = new Set(
      w.locks.filter((c) => c.clip === w.action && c.layer !== '@markers').map((c) => c.layer),
    )
    if (!own.size) return p
    return { ...p, layers: p.layers.map((l) => (own.has(l.id) ? l : { ...l, visible: false })) }
  }, [w, p])
  const targets = [...new Set(w.locks.map((c) => c.name))].join('、')
  const desc = w.conflict || targets || w.drawing.title
  const live = working(w)
  return (
    <li>
      <button
        className={'peerCard ' + (w.conflict ? 'blocked' : live ? 'livePeer' : 'finished')}
        aria-label={'跟看 ' + w.agent}
        onClick={() => watchDrawing(true, w.id)}
        title={desc}
      >
        <span className="peerMeta">
          <strong>{w.agent}</strong>
          <span className="peerState">
            {w.conflict ? (
              <>
                <ShieldAlert />
                冲突
              </>
            ) : live ? (
              <>
                <i />
                {w.drawing.count ? '绘制中' : '已加入'}
              </>
            ) : saved?.reverted ? (
              '已撤回'
            ) : !saved ? (
              '已撤销'
            ) : (
              '已提交'
            )}
          </span>
        </span>
        <Preview p={visible} time={time} label={w.agent + ' 的画面'} cut={visible !== p} />
        <span className="peerLabel">
          <span>{desc}</span>
          <small>{w.drawing.count} 笔</small>
          <ChevronRight />
        </span>
      </button>
    </li>
  )
})

export function SwarmView() {
  const p = useStudio((s) => s.p),
    team = useStudio((s) => s.team),
    linked = useStudio((s) => s.linked)
  const [clip, choose] = useState(() => current(p).action.id)
  const [live, setLive] = useState(true)
  const [at, seek] = useState(() => get().time)
  const [play, toggle] = useState(false)
  const [isolated, setIsolated] = useState(false)
  const composition = useMemo(() => {
    if (!live) return { p }
    try {
      return { p: combined(p, get().revision, team) }
    } catch (e) {
      return { p, error: e instanceof Error ? e.message : String(e) }
    }
  }, [team, p, live])
  const choices = useMemo(
    () => actions(composition.p).map((c) => [c.action.id, c.action.name] as const),
    [composition.p],
  )
  const active = choices.some(([id]) => id === clip) ? clip : current(composition.p).action.id
  const scene = useMemo(() => clipProject(composition.p, active), [composition, active])
  const activeCount = team.filter(working).length,
    blocked = team.filter((w) => w.conflict).length
  const time = clamp(at, 0, scene.frames - 1)
  useEffect(() => {
    if (!play) return
    let last = performance.now(),
      id: number
    const tick = (now: number) => {
      const passed = Math.floor(((now - last) * scene.fps) / 1000)
      if (passed > 0) {
        last += (passed * 1000) / scene.fps
        seek((prev) => (Math.floor(prev) + passed) % scene.frames)
      }
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [play, scene.frames, scene.fps])
  const copy = async () => {
    const info = get().info
    if (!info || !window.lilt) return
    await window.lilt.copyText(
      JSON.stringify({ mcpServers: { lilt: { command: 'node', args: [info.mcp] } } }, null, 2),
    )
    notify('已复制本机 MCP 配置')
  }
  const ordered = [...team].sort(
    (a, b) => Number(working(b)) - Number(working(a)) || Number(!!b.conflict) - Number(!!a.conflict),
  )
  return (
    <main className="swarmDesk" aria-label="蜂群工作台">
      <div className="swarmTop">
        <h2>
          <Network />
          蜂群总览
        </h2>
        <span className="swarmCount" role="status">
          {linked ? '本机已连接' : '本机已断开'}
        </span>
        <span className="grow" />
        <Btn onClick={openHistory}>提交历史</Btn>
        {window.lilt && (
          <Btn onClick={() => copy().catch(problem)}>
            <ClipboardCopy />
            复制接入配置
          </Btn>
        )}
        <Btn className="secondary" onClick={() => watchDrawing(false)}>
          <ArrowLeft />
          返回编辑
        </Btn>
      </div>
      <section className="swarmBoard">
        <div className="swarmControls">
          <div className="mixModes">
            <Btn active={live} onClick={() => setLive(true)}>
              <Radio />
              实时合成
            </Btn>
            <Btn active={!live} onClick={() => setLive(false)}>
              已提交
            </Btn>
          </div>
          <span className="grow" />
          <Select
            label="合成预览动作"
            value={active}
            onChange={(id) => {
              choose(id)
              seek(0)
            }}
            options={choices}
          />
        </div>
        <Preview p={scene} time={time} label="蜂群合成画面" />
        <div className="swarmCaption">
          {composition.error ? (
            <span className="workError" role="alert">
              合成有冲突，显示已提交版本：{composition.error}
            </span>
          ) : (
            <>
              <span>
                {scene.width} × {scene.height}　·　{scene.fps} fps
              </span>
              <span>{live && activeCount ? '预览含未提交笔画，不会写入工程' : '当前工程'}</span>
            </>
          )}
        </div>
        <div className="swarmTransport">
          <Btn
            icon
            className="play"
            title={play ? '暂停合成预览' : '播放合成预览'}
            disabled={scene.frames === 1}
            onClick={() => toggle(!play)}
          >
            {play ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </Btn>
          <Slider
            min={0}
            max={Math.max(1, scene.frames - 1)}
            value={time}
            step={1}
            label="合成预览帧"
            disabled={scene.frames === 1}
            onChange={(n) => {
              toggle(false)
              seek(n)
            }}
          />
          <span>第 {fmt(time)} 帧</span>
        </div>
      </section>
      <aside className="swarmSide">
        <div className="swarmControls">
          <h2>
            <Layers3 />
            成员 <span className="count">{team.length}</span>
          </h2>
          <span className="swarmCount">{activeCount} 路进行中</span>
          <span className="grow" />
          {blocked > 0 && (
            <Btn active={isolated} className="workError" onClick={() => setIsolated(!isolated)}>
              <ShieldAlert />
              {blocked} 项冲突
            </Btn>
          )}
        </div>
        {team.length ? (
          <ol className="peerGrid">
            {ordered
              .filter((w) => !blocked || !isolated || w.conflict)
              .map((w) => (
                <Member w={w} key={w.id} />
              ))}
          </ol>
        ) : (
          <div className="noPeers">
            <Network />
            <h2>{linked ? '等待成员加入' : '本机连接已暂停'}</h2>
            <p>
              {linked
                ? '让每个 AI 用不同名字接入同一工程。开始绘制后，点成员即可查看它的代码和笔画。'
                : '返回编辑，在 AI 连接设置中重新开启本机协作。'}
            </p>
          </div>
        )}
        {team.length > 0 && (
          <p className="workLegend">
            <Eye />
            点成员跟看单路 · 冲突画稿不会写入工程
          </p>
        )}
      </aside>
    </main>
  )
}
