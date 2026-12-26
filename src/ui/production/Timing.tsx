import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { ChevronDown, CheckCheck, TimerReset, Lock, Plus, Minus, Check } from 'lucide-react'
import { allTracks, clamp, fmt } from '../../core/model'
import { clipID } from '../../core/production/data'
import { type TimingCommand } from '../../core/production/timing'
import { dispatch } from '../../production'
import { useDesk, Field, Layout, Section } from './Workspace'
import { Btn, Num, Select } from '../parts'
import { notify } from '../../studio'
const modes: [TimingCommand['mode'], string][] = [
  ['hold', '停留当前姿势'],
  ['insert', '在此插入时间'],
  ['cut', '删除并向前接合'],
  ['scale', '拉伸选区'],
  ['move', '移动整组'],
  ['copy', '复制整组'],
  ['reverse', '时间镜像'],
  ['expose', '设置拍法'],
]
export function Timing() {
  const { p, time, seek, active, pick } = useDesk()
  const [ids, set] = useState<string[]>(() => p.layers.filter((l) => !l.locked).map((l) => l.id))
  const [from, begin] = useState(Math.floor(time)),
    [to, finish] = useState(p.frames)
  const [len, length] = useState(6),
    [dest, place] = useState(p.frames)
  const [mode, choose] = useState<TimingCommand['mode']>('hold')
  const [step, cadence] = useState(2)
  const [music, musicLock] = useState(true),
    [camera, include] = useState(true),
    [overwrite, over] = useState(false)
  const [width, zoom] = useState(13)
  const left = 138,
    row = 27,
    head = 27,
    root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ frame: number; index: number; shift: boolean; prior: string[] } | undefined>(undefined)
  const rows = useMemo(
    () =>
      p.layers
        .slice()
        .reverse()
        .map((l) => {
          const tr = allTracks(l).filter((t) => t.keys.length)
          return {
            l,
            keys: [...new Set(tr.flatMap((t) => t.keys.map((k) => k.t)))],
            times: [...tr.flatMap((t) => t.keys.map((k) => k.t)), ...l.cells.map((c) => c.t)],
          }
        }),
    [p],
  )
  const adding = mode === 'hold' || mode === 'insert'
  const dst = mode === 'move' || mode === 'copy'
  const a = clamp(from, 0, p.frames - 1),
    b = clamp(to, a + 1, p.frames)
  const sel = ids.filter((id) => rows.some((r) => r.l.id === id && !r.l.locked))
  const selected = new Set(sel)
  const gridWidth = width * p.frames
  const count = rows.reduce(
    (n, r) =>
      n +
      (selected.has(r.l.id)
        ? r.times.filter((t) => (adding ? (mode === 'hold' ? t > a : t >= a) : t >= a && t < b)).length
        : 0),
    0,
  )
  const all = sel.length === rows.length
  const loc = (e: PointerEvent) => {
    const el = root.current!,
      r = el.getBoundingClientRect()
    return {
      frame: clamp(Math.floor((e.clientX - r.left - left + el.scrollLeft) / width), 0, p.frames - 1),
      index: clamp(Math.floor((e.clientY - r.top - head + el.scrollTop) / row), 0, rows.length - 1),
    }
  }
  const select = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const pos = loc(e)
    const min = Math.min(pos.index, d.index),
      max = Math.max(pos.index, d.index)
    const list = rows
      .slice(min, max + 1)
      .filter((r) => !r.l.locked)
      .map((r) => r.l.id)
    set(d.shift ? [...new Set([...d.prior, ...list])] : list)
    begin(Math.min(d.frame, pos.frame))
    finish(Math.max(d.frame, pos.frame) + 1)
  }
  const spacing = [1, 2, 5, 10, 15, 20, 30, 60, 120, 240, 600].find((n) => n * width > 54) ?? 600
  const command: TimingCommand = {
    op: 'timing',
    mode,
    from: a,
    to: b,
    layers: sel,
    dest,
    length: len,
    step,
    lockMusic: music,
    withCamera: camera,
    overwrite,
  }
  const next = adding
    ? p.frames + len
    : mode === 'cut' && all
      ? p.frames - (b - a)
      : mode === 'scale'
        ? p.frames + (all ? len - b + a : Math.max(0, len - b + a))
        : dst
          ? Math.max(p.frames, dest + b - a)
          : p.frames
  return (
    <Layout
      tools={
        <>
          <Section
            title="时间选区"
            actions={
              <small>
                {sel.length} / {p.layers.length} 层
              </small>
            }
          >
            <div className="pair">
              <Btn
                className="secondary"
                onClick={() => set(rows.filter((r) => !r.l.locked).map((r) => r.l.id))}
              >
                <CheckCheck />
                所有可编辑层
              </Btn>
              <Btn className="secondary" onClick={() => set([active])}>
                仅当前层
              </Btn>
            </div>
            <div className="pair">
              <Num
                label="调整起帧"
                prefix="起"
                min={0}
                max={p.frames - 1}
                value={a}
                integer
                onChange={(v) => {
                  begin(v)
                  seek(v)
                }}
              />
              <Num
                label="调整结束帧"
                prefix="止"
                min={a + 1}
                max={p.frames}
                value={b}
                integer
                onChange={finish}
              />
            </div>
            <div className="row split">
              <Btn className="textLink" onClick={() => begin(Math.floor(time))}>
                用当前帧起始
              </Btn>
              <Btn className="textLink" onClick={() => finish(Math.ceil(time) + 1)}>
                到当前帧结束
              </Btn>
              <Btn
                className="textLink"
                onClick={() => {
                  begin(0)
                  finish(p.frames)
                }}
              >
                全段
              </Btn>
            </div>
            <small>在下方框选多层。结束帧不计入选区。</small>
          </Section>
          <Section title="调整节奏">
            <Select label="调时操作" value={mode} options={modes} onChange={choose} />
            {(adding || mode === 'scale') && (
              <Field title={mode === 'scale' ? '新时长' : mode === 'hold' ? '多停留' : '插入时长'}>
                <Num label="调时帧数" min={1} integer value={len} suffix="帧" onChange={length} />
              </Field>
            )}
            {dst && (
              <>
                <Field title="目标起点">
                  <Num label="目标起帧" min={0} integer value={dest} onChange={place} />
                </Field>
                <label className="check">
                  <input type="checkbox" checked={overwrite} onChange={(e) => over(e.target.checked)} />
                  覆盖目标位置已有的键
                </label>
              </>
            )}
            {mode === 'expose' && (
              <Field title="每张画面保持">
                <Select
                  label="拍法"
                  value={String(step)}
                  onChange={(v) => cadence(Number(v))}
                  options={Array.from(
                    { length: 12 },
                    (_, i) => [String(i + 1), i + 1 + ' 帧 · 每秒 ' + fmt(p.fps / (i + 1), 2) + ' 张'] as const,
                  )}
                />
              </Field>
            )}
            {mode !== 'expose' && all && (
              <>
                <label className="check">
                  <input type="checkbox" checked={music} onChange={(e) => musicLock(e.target.checked)} />
                  锁定音乐、歌词与落点
                </label>
                <label className="check">
                  <input type="checkbox" checked={camera} onChange={(e) => include(e.target.checked)} />
                  摄影机同步调时
                </label>
              </>
            )}
            <div className="pReview">
              {mode === 'expose' ? (
                <span>仅改变取样频率，原始关键帧保留。</span>
              ) : (
                <>
                  <strong>
                    {mode === 'hold'
                      ? '第 ' + a + ' 帧再停 ' + len + ' 帧'
                      : mode === 'insert'
                        ? '第 ' + a + ' 帧前插入 ' + len + ' 帧'
                        : '第 ' + a + ' 至 ' + (b - 1) + ' 帧'}{' '}
                  </strong>
                  <small>
                    {count} 个画格或键 · {p.frames} → {next} 帧 · {fmt(next / p.fps, 3)} 秒
                  </small>
                  {!all && <small>其他层不动，缩短选区不裁掉动作末尾。</small>}
                </>
              )}
            </div>
            <Btn
              className="primary"
              disabled={!sel.length || next <= 0}
              onClick={() => {
                const r = dispatch(command, modes.find(([x]) => x === mode)?.[1])
                if (r?.changed) {
                  notify('已调整 ' + sel.length + ' 层 · Ctrl + Z 可撤回')
                  if (dst) {
                    begin(dest)
                    finish(dest + b - a)
                    seek(dest)
                  } else if (mode === 'scale') finish(a + len)
                  else if (adding) finish(b + len)
                  else if (mode === 'cut') finish(a + 1)
                }
              }}
            >
              <Check />
              应用到选中图层
            </Btn>
          </Section>
        </>
      }
    >
      <div className="sheetDock">
        <div className="pLine">
          <h2>
            <TimerReset />
            摄影表
          </h2>
          <small>横向框选时间 · 纵向选择图层</small>
          <span className="grow" />
          <Btn icon title="缩小摄影表" onClick={() => zoom(Math.max(1, width - 4))}>
            <Minus />
          </Btn>
          <Btn onClick={() => zoom(Math.max(0.1, ((root.current?.clientWidth ?? 840) - left - 5) / p.frames))}>
            适应
          </Btn>
          <Btn icon title="放大摄影表" onClick={() => zoom(Math.min(48, width + 4))}>
            <Plus />
          </Btn>
        </div>
        <div className="sheetScroll" ref={root}>
          <div className="sheetContent" style={{ width: gridWidth + left }}>
            <div className="pTicks" style={{ height: head }}>
              <button className="pTickName" onClick={() => set(sel.length ? [] : rows.map((r) => r.l.id))}>
                <ChevronDown />
                画格与关键帧
              </button>
              <div className="tickBody" onPointerDown={(e) => seek(loc(e).frame)}>
                {Array.from({ length: Math.ceil(p.frames / spacing) }, (_, i) => (
                  <span style={{ left: i * spacing * width }} key={i}>
                    {i * spacing}
                  </span>
                ))}
                {p.markers?.map((m) => (
                  <i title={m.text} key={m.id} style={{ left: m.time * width }} />
                ))}
              </div>
            </div>
            <div
              className="sheetRows"
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as Element).closest('button')) return
                const pos = loc(e)
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { ...pos, shift: e.shiftKey || e.ctrlKey, prior: ids }
                pick(rows[pos.index].l.id)
                seek(pos.frame)
                select(e)
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) select(e)
              }}
              onLostPointerCapture={() => (drag.current = undefined)}
            >
              {rows.map(({ l, keys }) => {
                const on = selected.has(l.id)
                return (
                  <div className={'sheetRow' + (on ? ' picked' : '')} key={l.id} style={{ height: row }}>
                    <button
                      disabled={l.locked}
                      title={l.name}
                      aria-pressed={on}
                      onClick={() => {
                        pick(l.id)
                        set(on ? sel.filter((id) => id !== l.id) : [...sel, l.id])
                      }}
                    >
                      <span>{l.locked ? <Lock /> : on ? <Check /> : null}</span>
                      <b>{l.name}</b>
                    </button>
                    <div className="sheetTrack" style={{ backgroundSize: width * spacing + 'px 100%' }}>
                      {l.cells.map((c, i) => (
                        <i
                          className="sheetCel"
                          key={c.t}
                          style={{
                            left: c.t * width,
                            width: Math.max(1, ((l.cells[i + 1]?.t ?? p.frames) - c.t) * width - 2),
                          }}
                        />
                      ))}
                      {on && <div className="sheetSel" style={{ left: a * width, width: (b - a) * width }} />}
                      {p.production?.exposures
                        .filter((e) => e.clip === clipID(p) && e.layers.includes(l.id))
                        .map((e, i) => (
                          <span
                            className="pHold"
                            key={i}
                            style={{
                              left: e.from * width,
                              width: (e.to - e.from) * width,
                              backgroundSize: width * e.step + 'px 100%',
                            }}
                          />
                        ))}
                      {keys.map((t) => (
                        <b className="sheetKey" key={t} style={{ left: t * width }} />
                      ))}
                    </div>
                  </div>
                )
              })}
              <i className="pHead" style={{ left: left + time * width }} />
            </div>
          </div>
        </div>
      </div>
    </Layout>
  )
}
