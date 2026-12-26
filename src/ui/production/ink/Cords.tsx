import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { fmt, near, type Moment, type Ease } from '../../../core/model'
import type { Cord, Contact, Vec } from '../../../core/ink/schema'
import { cordAt, wires } from '../../../core/ink/cord'
import { evaluate } from '../../../core/production/evaluate'
import { dispatch } from '../../../production'
import { Btn, Num, Select, Color, KeyButton } from '../../parts'
import { Layout, Section, Field, useDesk } from '../Workspace'
import {
  Clock,
  CueRange,
  Toggle,
  contacts,
  RefChoice,
  usePlacement,
  useTarget,
  Target,
  When,
  Fold,
  EasePick,
  lines,
  parseList,
  safe,
} from './kit'
import { Ruler } from './Ruler'

const channels = {
  length: '线长',
  floor: '地面',
  sag: '垂度',
  wind: '横风',
  groundX: '地面 X',
  groundY: '地面 Y',
}
type Channel = keyof typeof channels
type Settings = Partial<
  Omit<Cord, 'pulses' | 'start' | 'end' | 'break' | 'wrap' | 'trail' | 'fromWhen' | 'toWhen'>
>
export function Cords() {
  const { id, layer, change } = useTarget('cord')
  return <LineEditor key={id} id={id} change={change} data={layer?.live?.cord} />
}
function LineEditor({ id, change, data: c }: { id: string; change: (id: string) => void; data?: Cord }) {
  const { target, placement } = usePlacement(id)
  const { p, time, playing, seek } = useDesk()
  const [dual, setDual] = useState(c ? !!c.end : true)
  const [start, head] = useState<Contact | undefined>(c?.start)
  const [end, tail] = useState<Contact | undefined>(c?.end)
  const [spec, setSpec] = useState<Settings>({})
  const [groundLayer, follow] = useState(c?.groundLayer ?? '')
  const [trail, sweep] = useState(c?.trail?.frames ?? 0)
  const [force, power] = useState(1),
    [hz, frequency] = useState(7.5)
  const [cut, position] = useState(c?.break?.at ?? 0.5),
    [snap, kick] = useState(c?.break?.snap ?? 1)
  const [loop, coil] = useState(!!c?.wrap)
  const [wrist, from] = useState<Contact | undefined>(c?.wrap && { layer: c.wrap.layer, point: c.wrap.from })
  const [elbow, until] = useState<Contact | undefined>(c?.wrap && { layer: c.wrap.layer, point: c.wrap.to })
  const [radius, size] = useState(c?.wrap?.radius ?? 18),
    [turns, wind] = useState(c?.wrap?.turns ?? 4)
  const [rail, channel] = useState<Channel>('length')
  const [bind, to] = useState<Moment>()
  const [first, begin] = useState<Moment>(),
    [last, endAt] = useState<Moment>()
  const [ease, setEase] = useState<Ease>('hold')
  const [floor, wall] = useState(c?.floor !== undefined)
  const [ground, line] = useState(c?.ground?.map((v) => v.join(', ')).join('\n') ?? '')
  const [widths, curve] = useState(c?.widths?.join(', ') ?? '')
  const [strands, strand] = useState(c?.strands ?? [])
  const mode = dual ? '双端连线' : '发丝与飘带'
  const color = p.production?.flat?.colors[0] ?? '#282035'
  const model = {
    length: p.height * 0.32,
    sag: 1,
    wind: 0,
    groundX: 0,
    groundY: 0,
    angle: 90,
    bounce: 0.32,
    gravity: 900,
    drag: 0.24,
    stiffness: 0.12,
    preRoll: Math.round(p.fps * 1.5),
    maxSpeed: 1200,
    smooth: 0.78,
    segments: 12,
    width: 5,
    tip: dual ? 5 : 1,
    color,
    outline: 0,
    edge: p.production?.flat?.colors[1] ?? '#ffffff',
    inheritStretch: false,
    ...c,
    ...spec,
  }
  const now = c && cordAt(c, time)
  const update = (a: Settings) => setSpec((v) => ({ ...v, ...a }))
  const save = () =>
    safe(() => {
      const dest = target(dual ? '连线' : '飘带')
      const groundNodes = lines(ground).map(parseList)
      if (groundNodes.some((v) => v.length !== 2)) throw Error('地面折线每行填一对 X,Y 坐标')
      if (loop && (!wrist?.point || !elbow?.point || wrist.layer !== elbow.layer))
        throw Error('请在同一图层选择绕线起点和轴向接点')
      const r = dispatch({
        op: 'cord',
        ...dest,
        start,
        end: dual ? end : null,
        ...spec,
        from: first,
        to: last,
        groundLayer: groundLayer && groundNodes.length ? groundLayer : null,
        trail: trail ? { mode: 'sweep', frames: trail } : null,
        wrap:
          loop && wrist && elbow
            ? { layer: wrist.layer, from: wrist.point, to: elbow.point, radius, turns }
            : null,
        break: dual ? undefined : null,
        floor: floor ? (model.floor ?? p.height) : null,
        ground: ground.trim() ? (groundNodes as Vec[]) : null,
        edge: model.edge,
        widths: widths.trim() ? parseList(widths) : null,
        strands,
        enabled: true,
      })
      if (r) {
        change(dest.layer)
        setSpec({})
      }
    })
  const display = c ? evaluate(p, time).p.layers.find((l) => l.id === id) : undefined
  const wire = display && wires.get(display)
  const tr = c?.tracks?.[rail],
    k = tr?.keys.find((a) => near(a.t, time))
  const n = now?.[rail] ?? model[rail] ?? p.height
  const key = (v: number, remove = false) =>
    dispatch({
      op: 'key',
      layer: id,
      channel: rail,
      frame: remove ? time : (bind ?? k?.when ?? time),
      value: v,
      ease: k?.ease ?? ease,
      remove,
    })
  const field = (ch: Channel) => {
    const tr = c?.tracks?.[ch]
    const isKeyed = !!tr?.keys.length,
      here = tr?.keys.find((a) => near(a.t, time))
    const value = isKeyed ? (now?.[ch] ?? 0) : (model[ch] ?? p.height)
    return (
      <div className="pLine" key={ch}>
        <Num
          label={channels[ch]}
          prefix={channels[ch]}
          min={ch === 'length' ? 0.0001 : undefined}
          value={value}
          step={ch === 'sag' ? 0.05 : 1}
          onFocus={() => channel(ch)}
          onChange={(x) => {
            if (isKeyed)
              dispatch({
                op: 'key',
                layer: id,
                channel: ch,
                value: x,
                frame: here?.when ?? time,
                ease: here?.ease ?? ease,
              })
            else update({ [ch]: x })
          }}
        />
        {c && (
          <KeyButton
            title={channels[ch]}
            current={!!here}
            keyed={isKeyed}
            onClick={() => {
              channel(ch)
              dispatch({ op: 'key', layer: id, channel: ch, value, frame: time, remove: !!here, ease })
            }}
          />
        )}
      </div>
    )
  }
  const marks = (tr?.keys ?? []).map((k) => ({ t: k.t, label: fmt(k.v, 1), strong: true }))
  const impulses = c?.pulses ?? []
  const event = (k: (typeof impulses)[number]) => ({ frame: k.when ?? k.t, force: k.force, hz: k.hz })
  const ticks = marks
    .concat(impulses.map((k) => ({ t: k.t, label: '弹', strong: false, tone: '#fbb768' })))
    .sort((a, b) => a.t - b.t)
  const pulse = (at: Moment) =>
    dispatch({ op: 'cord', layer: id, pulses: [...impulses.map(event), { frame: at, force, hz }] })
  if (c?.break) ticks.push({ t: c.break.t, label: '断', strong: true })
  return (
    <Layout
      compact
      guide={
        !playing
          ? contacts(p, time, [
              start,
              dual ? end : undefined,
              c?.break ? { layer: id, point: '断口A' } : undefined,
              wire?.parts ? { layer: id, point: '断口B' } : undefined,
              c?.wrap ? { layer: id, point: '出线' } : undefined,
            ])
          : undefined
      }
      header={
        <>
          <Target id={id} onChange={change} title="线条层" kind="cord" />
          {wire && (
            <small className={wire.fault ? 'inkIssue' : ''}>
              {wire.fault ??
                (dual
                  ? c?.break && near(time, c.break.t)
                    ? '断开帧'
                    : wire.parts
                      ? '已断开'
                      : wire.taut
                        ? '已绷直'
                        : '松弛'
                  : '发梢峰速 ' + fmt(wire.peak, 1)) +
                  ' · ' +
                  fmt(wire.length, 2) +
                  ' px'}
            </small>
          )}
          <Clock />
        </>
      }
      tools={
        <>
          <Section
            title={mode}
            actions={
              c && (
                <Toggle
                  label="启用"
                  value={c.enabled}
                  change={(enabled) => dispatch({ op: 'cord', layer: id, enabled })}
                />
              )
            }
          >
            <div className="pair">
              <Btn active={dual} onClick={() => setDual(true)}>
                两端固定
              </Btn>
              <Btn active={!dual} onClick={() => setDual(false)}>
                自由尾端
              </Btn>
            </div>
            {placement}
            {c && model.solver !== 2 && (
              <div className="inkBlock">
                <small>当前线条沿用旧版动力。切换后再点「应用线条设置」。</small>
                <Btn onClick={() => update({ solver: 2, autoSpeed: true, preRollMotion: 'source' })}>
                  启用新版连线动力
                </Btn>
              </div>
            )}
            <small>{dual ? '起点' : '发根或固定点'}</small>
            <RefChoice label="起点" exclude={id} value={start} change={head} />
            {dual && (
              <>
                <small>终点</small>
                <RefChoice label="终点" exclude={id} value={end} change={tail} />
              </>
            )}
            {field('length')}
            {dual ? (
              field('sag')
            ) : (
              <Num
                label="自然角度"
                prefix="自然角"
                suffix="°"
                value={model.angle}
                onChange={(angle) => update({ angle })}
              />
            )}
            {field('wind')}
            <div className="pair">
              <Color color={model.color} label="线条颜色" onChange={(color) => update({ color })} />
              <Num
                label="起始宽度"
                prefix="起宽"
                value={model.width}
                min={0.0001}
                onChange={(width) =>
                  update({ width, tip: dual && model.tip === model.width ? width : model.tip })
                }
              />
            </div>
            <Btn className="primary" disabled={!start?.point || (dual && !end?.point)} onClick={save}>
              {c ? '应用线条设置' : '创建' + mode}
            </Btn>
          </Section>
          <Section title="动力与碰撞">
            <Fold title="生效区间">
              <CueRange
                title="连线"
                from={first ?? c?.fromWhen ?? c?.from ?? 0}
                to={last ?? c?.toWhen ?? c?.to ?? p.frames}
                begin={begin}
                end={endAt}
              />
            </Fold>
            <Toggle label="地面限位" value={floor} change={wall} />
            {floor || c?.tracks?.floor?.keys.length ? field('floor') : null}
            <Fold title="台阶与折线地面">
              <textarea
                aria-label="地面折线"
                placeholder={'0, 420\n320, 420\n320, 600\n900, 600'}
                rows={4}
                value={ground}
                onChange={(e) => line(e.target.value)}
              />
              <small>从左向右，每行一个 X,Y。竖直台阶可重复 X。</small>
              <Field title="跟随地面">
                <Select
                  label="地面图层"
                  value={groundLayer}
                  onChange={follow}
                  options={[
                    ['', '舞台坐标'],
                    ...p.layers.filter((l) => l.id !== id).map((l) => [l.id, l.name] as const),
                  ]}
                />
              </Field>
              {field('groundX')}
              {field('groundY')}
            </Fold>
            {dual && (
              <>
                <Num
                  label="绷紧回弹系数"
                  prefix="回弹"
                  min={0}
                  step={0.05}
                  value={model.bounce}
                  onChange={(bounce) => update({ bounce })}
                />
                {c && (
                  <>
                    <div className="pair">
                      <Num label="回弹力度" prefix="力度" value={force} min={0} step={0.1} onChange={power} />
                      <Num label="回弹频率" suffix="Hz" value={hz} min={0.01} step={0.5} onChange={frequency} />
                    </div>
                    <Btn className="secondary" onClick={() => pulse(bind ?? time)}>
                      <Plus />
                      指定绷紧回弹
                    </Btn>
                    <div className="inkPills">
                      {impulses.map((q, i) => (
                        <div key={i} className="pLine">
                          <Btn onClick={() => seek(q.t)}>{fmt(q.t, 2)} F</Btn>
                          <Btn
                            icon
                            title="移除回弹"
                            onClick={() =>
                              dispatch({
                                op: 'cord',
                                layer: id,
                                pulses: impulses.filter((v) => v !== q).map(event),
                              })
                            }
                          >
                            <Trash2 />
                          </Btn>
                        </div>
                      ))}
                    </div>
                    <Fold title="断弦">
                      <div className="pair">
                        <Num
                          label="断点位置"
                          prefix="位置"
                          suffix="%"
                          min={0.1}
                          max={99.9}
                          value={cut * 100}
                          onChange={(v) => position(v / 100)}
                        />
                        <Num label="抽回力度" prefix="抽回" min={0} step={0.1} value={snap} onChange={kick} />
                      </div>
                      <When label="断开时刻" value={bind ?? time} change={to} />
                      <Btn
                        className="secondary"
                        onClick={() =>
                          dispatch({ op: 'cord', layer: id, break: { at: cut, snap, frame: bind ?? time } })
                        }
                      >
                        在此断开
                      </Btn>
                      {c.break && (
                        <div className="pair">
                          <Btn
                            onClick={() => {
                              seek(c.break!.t)
                              to(c.break!.when ?? c.break!.t)
                            }}
                          >
                            断点 {fmt(c.break.t)} F
                          </Btn>
                          <Btn onClick={() => dispatch({ op: 'cord', layer: id, break: null })}>取消断开</Btn>
                        </div>
                      )}
                    </Fold>
                  </>
                )}
              </>
            )}
            <Fold title="预跑与跟随" open={!dual || undefined}>
              <Field title="切入方式">
                <Select
                  label="预跑运动"
                  value={model.preRollMotion ?? (!c || c.solver === 2 ? 'source' : 'hold')}
                  options={[
                    ['source', '沿用源动作'],
                    ['extrapolate', '按首帧速度外推'],
                    ['hold', '静止预跑'],
                  ]}
                  onChange={(preRollMotion) => update({ preRollMotion })}
                />
              </Field>
              <Toggle
                label="跟随锚点速度自动提高限速"
                value={model.autoSpeed ?? !c}
                change={(autoSpeed) => update({ autoSpeed })}
              />
              <div className="pair">
                <Num
                  label="预跑帧数"
                  prefix="预跑"
                  min={0}
                  max={p.fps * 60}
                  value={model.preRoll}
                  suffix="F"
                  onChange={(preRoll) => update({ preRoll })}
                />
                <Num
                  label="最大速度"
                  prefix="限速"
                  min={0.001}
                  suffix="px/s"
                  value={model.maxSpeed}
                  onChange={(maxSpeed) => update({ maxSpeed, autoSpeed: false })}
                />
              </div>
              <div className="pair">
                <Num
                  label="分段"
                  prefix="分段"
                  min={2}
                  max={128}
                  integer
                  value={model.segments}
                  onChange={(segments) => update({ segments })}
                />
                <Num
                  label="重力"
                  prefix="重力"
                  value={model.gravity}
                  onChange={(gravity) => update({ gravity })}
                />
              </div>
              <div className="pair">
                <Num
                  label="阻尼"
                  prefix="阻尼"
                  min={0}
                  max={1}
                  step={0.01}
                  value={model.drag}
                  onChange={(drag) => update({ drag })}
                />
                <Num
                  label="刚度"
                  prefix="刚度"
                  min={0}
                  max={1}
                  step={0.01}
                  value={model.stiffness}
                  onChange={(stiffness) => update({ stiffness })}
                />
              </div>
              <Num
                label="平滑"
                prefix="平滑"
                min={0}
                max={1}
                step={0.01}
                value={model.smooth}
                onChange={(smooth) => update({ smooth })}
              />
              <Toggle
                label="把换姿势的压扁与弹起传给发丝"
                value={model.inheritStretch}
                change={(inheritStretch) => update({ inheritStretch })}
              />
            </Fold>
            <Fold title="扫掠残影与绕线">
              <Num
                label="扫掠残影帧数"
                prefix="残影"
                suffix="F"
                min={0}
                max={12}
                integer
                value={trail}
                onChange={sweep}
              />
              <Toggle label="绕住手腕或其他部件" value={loop} change={coil} />
              {loop && (
                <>
                  <RefChoice label="绕线起点" exclude={id} value={wrist} change={from} />
                  <RefChoice label="轴向接点" exclude={id} value={elbow} change={until} />
                  <div className="pair">
                    <Num label="绕线半径" prefix="半径" min={0.01} value={radius} onChange={size} />
                    <Num
                      label="绕线圈数"
                      prefix="圈数"
                      min={1}
                      max={128}
                      integer
                      value={turns}
                      onChange={wind}
                    />
                  </div>
                </>
              )}
            </Fold>
          </Section>
          <Section title="发束宽度与内部线">
            <div className="pair">
              <Num
                label="末端宽度"
                prefix="尾宽"
                value={model.tip}
                min={0}
                onChange={(tip) => update({ tip })}
              />
              <Num
                label="包边宽度"
                prefix="外边"
                value={model.outline}
                min={0}
                onChange={(outline) => update({ outline })}
              />
            </div>
            <Field title="包边色">
              <Color color={model.edge ?? color} label="包边色" onChange={(edge) => update({ edge })} />
            </Field>
            <textarea
              value={widths}
              aria-label="宽度采样"
              placeholder="沿发束的宽度，从根到尾用逗号分隔"
              rows={2}
              onChange={(e) => curve(e.target.value)}
            />
            {strands.map((s, i) => {
              const put = (o: Partial<typeof s>) =>
                strand(strands.map((v, k) => (k === i ? { ...v, ...o } : v)))
              return (
                <div className="pLine" key={i}>
                  <Color color={s.color} label={'发丝色 ' + (i + 1)} onChange={(color) => put({ color })} />
                  <Num
                    label="发丝相对位置"
                    prefix="偏"
                    value={s.at}
                    min={-1}
                    max={1}
                    step={0.05}
                    onChange={(at) => put({ at })}
                  />
                  <Num
                    label="发丝宽度"
                    prefix="宽"
                    value={s.width}
                    min={0.0001}
                    onChange={(width) => put({ width })}
                  />
                  <Btn icon title="删除这条发丝" onClick={() => strand(strands.filter((_, n) => n !== i))}>
                    <Trash2 />
                  </Btn>
                </div>
              )
            })}
            <Btn onClick={() => strand([...strands, { at: 0, width: 1, color: model.edge ?? '#fff' }])}>
              <Plus />
              内部线
            </Btn>
            <Btn className="secondary" disabled={!start?.point || (dual && !end?.point)} onClick={save}>
              应用全部线条设置
            </Btn>
          </Section>
          {c && (
            <Section title="对拍">
              <When value={bind ?? time} change={to} />
              {bind !== undefined && <Btn onClick={() => to(undefined)}>跟随播放头</Btn>}
            </Section>
          )}
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>线条关键帧</h2>
          <Select
            label="线条通道"
            value={rail}
            options={Object.entries(channels).map(([k, v]) => [k as Channel, v])}
            onChange={channel}
          />
          {c && (
            <>
              <Num label="当前线条参数值" value={n} onChange={(x) => key(x)} />
              <KeyButton
                title={'当前' + channels[rail]}
                current={!!k}
                keyed={!!tr?.keys.length}
                onClick={() => key(n, !!k)}
              />
              <EasePick value={ease} change={setEase} />
            </>
          )}
        </div>
        {c ? (
          <Ruler
            ticks={ticks}
            label="线条参数曲线"
            at={(t) => cordAt(c, t)[rail] ?? (rail === 'floor' ? p.height : 0)}
          />
        ) : (
          <p className="inkEmpty">在「画稿与接点」里标记固定点，再选两端连线或自由飘动。</p>
        )}
      </div>
    </Layout>
  )
}
