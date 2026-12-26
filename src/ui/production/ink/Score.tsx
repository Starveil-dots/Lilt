import { useState, useEffect } from 'react'
import { Link2, Plus } from 'lucide-react'
import { fmt, labels, poseChannels, type Moment, type Ease } from '../../../core/model'
import { importScore, score, clockAt, timeOf } from '../../../core/ink/score'
import { clipID } from '../../../core/production/data'
import { timeline } from '../../../core/production/cuts'
import { sourceClock } from '../../../core/production/external'
import {
  beatWarnings,
  prepareClocks,
  usesFilmClock,
  warningText,
  type BeatWarning,
} from '../../../core/production/shot-clock'
import { value } from '../../../core/motion'
import { dispatch } from '../../../production'
import { notify } from '../../../studio'
import { Btn, Select, Num } from '../../parts'
import { useDesk, Layout, Section, LayerChoice, Field } from '../Workspace'
import { Ruler } from './Ruler'
import { Toggle, When, LoadText, parseList, safe, EasePick, Fold } from './kit'

function BindKey() {
  const { p, time, active, pick } = useDesk()
  const l = p.layers.find((l) => l.id === active) ?? p.layers[0]
  const [when, at] = useState<Moment>()
  const [key, track] = useState<string>('x')
  const [ease, smooth] = useState<Ease>('hold')
  const [n, num] = useState<number>()
  const param = l.live?.program?.parameters[key.slice(1)]
  const ch = poseChannels.find((k) => k === key)
  const tr = ch ? l[ch] : param?.track
  const v = n ?? (tr ? value(tr, time, p) : 0)
  const frame = when ?? time
  const stamp = clockAt(p, time)
  return (
    <Section title="把关键帧绑到节拍">
      <LayerChoice
        p={p}
        label="对拍图层"
        selected={l.id}
        onChange={(v) => {
          pick(v)
          track('x')
          num(undefined)
        }}
      />
      <div className="pair">
        <Select
          label="对拍通道"
          value={key}
          options={[
            ...poseChannels.map((k) => [k, labels[k]] as const),
            ...Object.entries(l.live?.program?.parameters ?? {}).map(([k, q]) => ['@' + k, q.name] as const),
          ]}
          onChange={(s) => {
            track(s)
            num(undefined)
          }}
        />
        <Num label="对拍值" value={v} onChange={num} />
      </div>
      <When value={frame} change={at} />
      <div className="pLine">
        <EasePick value={ease} change={smooth} />
        <Btn
          disabled={stamp.beat === null}
          onClick={() => stamp.beat !== null && at({ beat: Math.round(stamp.beat) })}
        >
          吸附最近一拍
        </Btn>
      </div>
      <Btn
        className="primary"
        onClick={() => {
          const r = dispatch({
            op: 'key',
            layer: l.id,
            channel: ch ?? 'param',
            param: ch ? undefined : key.slice(1),
            value: v,
            frame,
            ease,
          })
          if (r) notify('关键帧已写入 · ' + fmt((r.results[0] as { frame: number }).frame) + ' F')
        }}
      >
        <Link2 />
        写入关键帧
      </Btn>
    </Section>
  )
}
export function Score() {
  const { p, time, view, scope, show, seek } = useDesk()
  const b = p.production?.flat
  const [film, master] = useState(false)
  const grid = film ? b?.film : score(p)
  const local = b?.beats[clipID(p)]
  const [extend, set] = useState(false)
  const [draft, write] = useState('')
  const [picked, select] = useState(-1)
  const [text, slots] = useState('')
  const [line, row] = useState('')
  const [seconds, begin] = useState(b?.songStarts?.[clipID(p)] ?? 0)
  const [item, choose] = useState('')
  const [count, number] = useState(1)
  const [pos, save] = useState<number>()
  const data = grid?.lines.find((q) => String(q.id) === line)
  const shots = timeline(p)
  const [warnings, warn] = useState<BeatWarning[]>([])
  useEffect(() => {
    let active = true
    if (p.production?.flat?.film)
      void prepareClocks(p)
        .then(() => {
          if (active) warn(beatWarnings(p, timeline(p)))
        })
        .catch((e) => {
          if (active) notify('检查镜头拍号失败：' + e.message, true)
        })
    else warn([])
    return () => {
      active = false
    }
  }, [p])
  const s = shots.find((q) => q.shot.id === item) ?? shots[0]
  const fps = film ? (p.production?.filmFps ?? p.fps) : p.fps
  const hasLocal = !!local || !b?.film
  const inherited = !film && !hasLocal
  const apply = (raw: string) => {
    const map = importScore(raw)
    const r = dispatch({ op: 'beats', film, extend, ...map })
    if (r) {
      write('')
      select(0)
      if (!r.warnings.length)
        notify(
          '已导入 ' + map.beats.length + ' 拍 · 移动 ' + (r.results[0] as { moved: number }).moved + ' 个键',
        )
    }
  }
  const segments = film && scope.film ? shots.filter((q) => usesFilmClock(p, q)) : []
  const places = (moment: number) => {
    if (!film || !scope.film) return [moment]
    return segments
      .map((q) => [q.start + (moment - (q.shot.songStart ?? q.start / fps) * fps), q] as const)
      .filter(([t, q]) => t >= q.start - 1e-7 && t < q.end - 1e-7)
      .map(([t]) => Math.max(0, t))
  }
  const current = segments.find((q) => time >= q.start && time < q.end)
  const playhead =
    (time - (current?.start ?? 0)) / fps + (current?.shot.songStart ?? (current?.start ?? 0) / fps)
  const ticks = (grid?.beats ?? [])
    .flatMap((n, i) => {
      const at = grid!.s0 + i * grid!.division
      return places(n * fps + grid!.offset).map((t) => ({
        i,
        t,
        label: fmt(at / grid!.division, 2),
        tone: i === picked ? '#ffad8f' : undefined,
        strong: i % 4 === 0,
      }))
    })
    .filter((k) => k.t >= 0 && k.t < view.frames)
    .sort((a, b) => a.t - b.t)
  const index = picked >= 0 ? picked : (ticks.findLast((k) => k.t <= time)?.i ?? ticks[0]?.i ?? 0)
  const jump = (moment: number) => {
    const out = places(moment).filter((v) => v >= 0 && v < view.frames)
    if (!out.length) return notify('这个拍点不在当前预览区间内')
    seek(out.sort((a, b) => Math.abs(a - time) - Math.abs(b - time))[0])
  }
  const anchor = grid?.beats[index]
  const lineOffset = data?.s[count - 1]
  const lyrics = data?.m
  const mode = (v: boolean) => {
    master(v)
    show(v && shots.length ? { film: true } : {})
    select(-1)
    row('')
    number(1)
  }
  return (
    <Layout
      compact
      header={
        <>
          <Btn active={!film} onClick={() => mode(false)}>
            当前动作
          </Btn>
          <Btn active={film} onClick={() => mode(true)}>
            整片共用
          </Btn>
          <span className="grow" />
          <LoadText label="导入逐拍表" accept=".json,.js,.csv,.txt" read={apply} />
        </>
      }
      tools={
        <>
          <Section
            title={film ? '全片拍子表' : inherited ? '继承整片' : '动作拍子表'}
            actions={
              grid && (
                <small>
                  {grid.beats.length} 拍 · {grid.lines.length} 句
                </small>
              )
            }
          >
            {film && warnings.length > 0 && (
              <div className="beatOutside">
                <div role="status">
                  {warningText(warnings.find((w) => w.shot === s?.shot.id) ?? warnings[0])}
                </div>
                <div className="inkPills">
                  {warnings.map((w) => (
                    <Btn
                      key={w.shot}
                      active={s?.shot.id === w.shot}
                      onClick={() => {
                        choose(w.shot)
                        select(-1)
                        show({ film: true }, shots[w.index - 1].start)
                      }}
                    >
                      定位第 {w.index} 镜
                    </Btn>
                  ))}
                </div>
              </div>
            )}
            {inherited && <small>本动作使用整片拍子表。要改全片的拍点，请选「整片共用」。</small>}
            {!film && local && (
              <Toggle
                label="加入全片时保留本地拍号"
                value={local.base === 'local'}
                change={(v) => dispatch({ op: 'beats', base: v ? 'local' : 'film' })}
              />
            )}
            <Fold title="粘贴秒数或 timing.js" open={!grid || undefined}>
              <textarea
                value={draft}
                rows={4}
                aria-label="拍点数据"
                onChange={(e) => write(e.target.value)}
                placeholder="每拍的秒数：0, 0.5, 1, 1.5"
              />
              <Btn className="secondary" disabled={!draft.trim()} onClick={() => safe(() => apply(draft))}>
                读取拍点
              </Btn>
            </Fold>
            <Toggle label="移动的键超出结尾时，延长动作" value={extend} change={set} />
            {grid && !inherited && (
              <>
                <div className="pair">
                  <Num
                    label="第一拍的起格"
                    prefix="起格"
                    value={grid.s0}
                    onChange={(s0) => dispatch({ op: 'beats', film, extend, s0 })}
                  />
                  <Num
                    label="每拍格数"
                    prefix="每拍"
                    suffix="格"
                    min={0.0001}
                    value={grid.division}
                    onChange={(division) => dispatch({ op: 'beats', film, extend, division })}
                  />
                </div>
                <Num
                  label="拍子表偏移"
                  prefix="整体偏移"
                  value={grid.offset}
                  suffix="F"
                  onChange={(offset) => dispatch({ op: 'beats', film, extend, offset })}
                />
                {anchor !== undefined && (
                  <>
                    <Field title="拍点">
                      <Select
                        label="选取拍点"
                        options={grid.beats.map((_, i) => [
                          String(i),
                          '第 ' + fmt(grid.s0 / grid.division + i, 3) + ' 拍',
                        ])}
                        value={String(index)}
                        onChange={(v) => {
                          select(+v)
                          jump(grid.beats[+v] * fps + grid.offset)
                        }}
                      />
                    </Field>
                    <div className="pLine">
                      <Num
                        label="拍点秒数"
                        value={anchor}
                        step={0.01}
                        suffix="s"
                        onChange={(seconds) => dispatch({ op: 'beats', film, extend, index, seconds })}
                      />
                      <Btn
                        onClick={() =>
                          dispatch({ op: 'beats', film, extend, index, seconds: playhead - grid.offset / fps })
                        }
                      >
                        对到播放头
                      </Btn>
                    </div>
                  </>
                )}
                <Fold title="逐句逐字校时">
                  <Select
                    label="歌词句子"
                    options={[
                      ['', '新增一句'],
                      ...grid.lines.map(
                        (l) =>
                          [
                            String(l.id),
                            l.id + ' · ' + (Array.isArray(l.m) ? l.m.join('') : (l.m ?? '')),
                          ] as const,
                      ),
                    ]}
                    value={line}
                    onChange={(v) => {
                      row(v)
                      number(1)
                      save(undefined)
                    }}
                  />
                  {data ? (
                    <>
                      <div className="pair">
                        <Num
                          label="歌词字序"
                          min={1}
                          max={data.s.length}
                          value={count}
                          prefix="第"
                          integer
                          suffix="字"
                          onChange={(v) => {
                            number(v)
                            save(undefined)
                          }}
                        />
                        <Num label="字落在第几格" prefix="格" value={pos ?? lineOffset ?? 0} onChange={save} />
                      </div>
                      <div className="inkPills">
                        {data.s.map((_, i) => (
                          <Btn
                            key={i}
                            active={count === i + 1}
                            onClick={() => {
                              number(i + 1)
                              save(undefined)
                              jump(timeOf(grid, { line: data.id, char: i + 1 }, fps))
                            }}
                          >
                            {lyrics?.[i] || i + 1}
                          </Btn>
                        ))}
                      </div>
                      <Btn
                        className="secondary"
                        onClick={() => {
                          if (
                            dispatch({
                              op: 'beats',
                              film,
                              extend,
                              line: data.id,
                              char: count,
                              slot: pos ?? lineOffset,
                            })
                          )
                            save(undefined)
                        }}
                      >
                        调整这一个字
                      </Btn>
                    </>
                  ) : (
                    <NewLine
                      input={text}
                      change={slots}
                      add={(id, m, s) => {
                        if (dispatch({ op: 'beats', film, extend, lines: [...grid.lines, { id, m, s }] })) {
                          row(id)
                          slots('')
                        }
                      }}
                    />
                  )}
                </Fold>
              </>
            )}
          </Section>
          {!film && b?.film && (
            <Section title="动作在歌曲中的起点">
              <Num label="动作对应的歌曲起秒" value={seconds} suffix="s" onChange={begin} />
              <Btn onClick={() => dispatch({ op: 'beats', inherit: true, start: seconds, extend })}>
                {local ? '改用整片对拍' : '应用起秒'}
              </Btn>
            </Section>
          )}
          {film && s && (
            <Section title="镜头对拍">
              <Select
                label="选择对拍镜头"
                value={s.shot.id}
                options={shots.map((a, i) => [a.shot.id, i + 1 + ' · ' + a.shot.name])}
                onChange={(v) => {
                  choose(v)
                  select(-1)
                  show({ film: true }, shots.find((a) => a.shot.id === v)?.start ?? 0)
                }}
              />
              {sourceClock(p, s.shot)?.grid?.base === 'local' ? (
                <small>源动作已选择保留本地拍号。要跟随整片，请先在源动作取消此设置。</small>
              ) : (
                <Toggle
                  label="使用整片拍子表"
                  value={s.shot.inheritBeat !== false}
                  change={(inheritBeat) => dispatch({ op: 'shot', id: s.shot.id, inheritBeat })}
                />
              )}
              <Num
                label="该镜头的歌曲起秒"
                prefix="歌曲起秒"
                value={s.shot.songStart ?? s.start / s.fps}
                step={0.01}
                suffix="s"
                onChange={(songStart) => dispatch({ op: 'shot', id: s.shot.id, songStart })}
              />
              <Btn onClick={() => dispatch({ op: 'shot', id: s.shot.id, songStart: null })}>跟随剪辑位置</Btn>
            </Section>
          )}
          {!film && <BindKey />}
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>拍子格</h2>
          <small>{film ? '歌曲 ' + fmt(playhead, 3) + ' s · ' : ''}点击拍点定位 · 拖动查帧</small>
          <span className="grow" />
          {grid && (
            <small>
              {fps} fps · 每拍 {grid.division} 格
            </small>
          )}
        </div>
        {grid ? (
          <Ruler
            label="拍点时间尺"
            ticks={ticks}
            onPick={(t, i) => {
              seek(t)
              if (i !== undefined) select(ticks[i].i)
            }}
          />
        ) : (
          <p className="inkEmpty">导入拍点后，关键帧、画稿与文字都可以按拍、按格或按句字定位。</p>
        )}
      </div>
    </Layout>
  )
}
function NewLine({
  input,
  change,
  add,
}: {
  input: string
  change: (s: string) => void
  add: (id: string, m: string, s: number[]) => void
}) {
  const [id, set] = useState(''),
    [m, show] = useState('')
  return (
    <>
      <div className="inkPair">
        <input aria-label="句编号" value={id} placeholder="句编号" onChange={(e) => set(e.target.value)} />
        <input aria-label="句子内容" value={m} placeholder="歌词" onChange={(e) => show(e.target.value)} />
      </div>
      <input
        aria-label="句内拍格"
        placeholder="每字一格号，如 4,5,6,8"
        value={input}
        onChange={(e) => change(e.target.value)}
      />
      <Btn disabled={!id.trim() || !input.trim()} onClick={() => safe(() => add(id, m, parseList(input)))}>
        <Plus />
        加入这句
      </Btn>
    </>
  )
}
