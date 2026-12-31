import { useEffect, useState } from 'react'
import { value } from '../../core/motion'
import { BringToFront, Eclipse, Paintbrush, Spline, Blend, Plus, Trash2 } from 'lucide-react'
import { clipID, type Effect } from '../../core/production/data'
import { fmt, type Moment } from '../../core/model'
import { isScreen, screenTypes } from '../../core/production/effect-data'
import { ScreenKeys, fxLabel, type FxValues } from './ScreenKeys'
import { Layers } from 'lucide-react'
import { CueRange } from './ink/kit'
import { dispatch } from '../../production'
import { Field, Layout, Section, LayerChoice, LayerChecks, useDesk } from './Workspace'
import { Btn, Num, Select, Color } from '../parts'

const modes = [
  ['mask', '遮罩', Eclipse],
  ['solid', '单色', Paintbrush],
  ['order', '前后关系', BringToFront],
  ['line', '描边', Spline],
  ['blur', '模糊', Blend],
] as const
export function Effects() {
  const { p, time, seek, active, pick } = useDesk()
  const [type, mode] = useState<Effect['type']>('mask')
  const [ids, set] = useState([active])
  const [target, scope] = useState<'layers' | 'frame'>('layers')
  const [parameters, change] = useState<FxValues>({})
  const whole = isScreen(type) && type !== 'motion' && target === 'frame'
  const title = (name: Effect['type']) =>
    isScreen(name) ? fxLabel[name] : modes.find((m) => m[0] === name)![1]
  const [children, group] = useState(false)
  const [ref, choose] = useState(p.layers.find((l) => l.id !== active)?.id ?? '')
  const [front, above] = useState(true)
  const [part, setPart] = useState('')
  const [from, start] = useState<Moment>(0),
    [to, end] = useState<Moment>(p.frames)
  const [color, ink] = useState('#000000'),
    [amount, level] = useState(100)
  const [inverted, invert] = useState(false),
    [follow, stick] = useState(false),
    [maskOnly, hide] = useState(false)
  const [line, style] = useState<NonNullable<Effect['line']>>('camera')
  const [radius, blur] = useState(12)
  const [id, select] = useState('')
  const list = p.production?.effects?.filter((a) => a.clip === clipID(p)) ?? []
  const selected = list.find((e) => e.id === id)
  const currentKey = selected?.radius?.keys.find((k) => Math.abs(k.t - time) < 1e-6)
  const shownRadius = selected?.radius ? value(selected.radius, time, p) : undefined
  useEffect(() => {
    if (shownRadius !== undefined) blur(shownRadius)
  }, [shownRadius, time, selected?.id])
  const label = (id: string) => p.layers.find((a) => a.id === id)?.name ?? id
  const single = () => {
    const f = Math.floor(time)
    start(f)
    end(f + 1)
  }
  const fresh = (m: Effect['type']) => {
    mode(m)
    scope(isScreen(m) && m !== 'motion' ? 'frame' : 'layers')
    change({})
    if (!ids.length) set([active])
    setPart('')
    select('')
    if (m === 'order') {
      start(Math.floor(time))
      end(p.frames)
    } else if (m === 'solid') single()
    else {
      start(0)
      end(p.frames)
    }
  }
  const edit = (e: Effect) => {
    select(e.id)
    seek(e.from)
    mode(e.type)
    set(e.layers.length ? e.layers : [active])
    scope(e.target ?? 'layers')
    change({})
    group(false)
    start(e.fromWhen ?? e.from)
    end(e.toWhen ?? e.to)
    choose(e.source ?? e.relative ?? '')
    setPart(e.sourcePart ?? '')
    above(e.front ?? true)
    ink(e.color ?? '#000000')
    level((e.amount ?? 1) * 100)
    invert(!!e.inverted)
    hide(!!e.maskOnly)
    stick(e.follow ?? false)
    style(e.line ?? 'camera')
    blur(e.radius?.base ?? 12)
  }
  const submit = () => {
    if (isScreen(type)) {
      const res = dispatch({
        op: 'effect',
        id: selected?.id,
        type,
        target: whole ? 'frame' : 'layers',
        ...(whole ? {} : { layers: ids, children }),
        from,
        to,
        ...(!selected ? parameters : {}),
      })
      if (res) select(String(res.results[0]))
      return
    }
    const res = dispatch({
      op: 'effect',
      id: selected?.id,
      type,
      layers: ids,
      children,
      from,
      to,
      source: type === 'mask' ? ref : undefined,
      sourcePart: type === 'mask' ? part.trim() || null : undefined,
      relative: ref,
      front,
      color,
      amount: amount / 100,
      radius:
        type === 'blur' && (!selected?.radius?.keys.length || radius !== shownRadius) ? radius : undefined,
      ...(type === 'blur' && selected?.radius?.keys.length && radius !== shownRadius
        ? { frame: currentKey?.when ?? time, ease: currentKey?.ease ?? 'smooth' }
        : {}),
      line,
      inverted,
      maskOnly,
      follow,
    })
    if (res) select(String(res.results[0]))
  }
  return (
    <Layout
      compact
      header={
        <>
          <Btn active={isScreen(type)} onClick={() => fresh('split')}>
            <Layers />
            画面特效
          </Btn>
          {modes.map(([v, title, Icon]) => (
            <Btn key={v} active={type === v} onClick={() => fresh(v)}>
              <Icon />
              {title}
            </Btn>
          ))}
        </>
      }
      tools={
        <>
          <Section
            title="作用范围"
            actions={<small>{whole ? '字幕不受影响' : '选中 ' + ids.length + ' 层'}</small>}
          >
            {isScreen(type) && (
              <>
                <Field title="画面特效">
                  <Select
                    label="画面特效"
                    value={type}
                    onChange={fresh}
                    options={screenTypes.map((t) => [t, fxLabel[t]])}
                  />
                </Field>
                {type !== 'motion' && (
                  <div className="pair">
                    <Btn active={whole} onClick={() => scope('frame')}>
                      整幅画面
                    </Btn>
                    <Btn active={!whole} onClick={() => scope('layers')}>
                      指定图层
                    </Btn>
                  </div>
                )}
              </>
            )}
            {!whole && (
              <>
                <Field title="单层">
                  <LayerChoice
                    p={p}
                    selected={ids[0] ?? ''}
                    label="效果目标"
                    onChange={(v) => {
                      pick(v)
                      set([v])
                      if (ref === v) choose(p.layers.find((l) => l.id !== v)?.id ?? '')
                    }}
                  />
                </Field>
                <label className="check">
                  <input type="checkbox" checked={children} onChange={(e) => group(e.target.checked)} />
                  包含所有子层
                </label>
                <details>
                  <summary>多选图层</summary>
                  <LayerChecks p={p} ids={ids} set={set} label="受影响图层" />
                </details>
              </>
            )}
            <CueRange title="效果" startLabel="效果起帧" from={from} to={to} begin={start} end={end} />
            <div className="three">
              <Btn className="secondary" onClick={single}>
                只此帧
              </Btn>
              <Btn
                className="secondary"
                onClick={() => {
                  start(time)
                  end(p.frames)
                }}
              >
                从此帧
              </Btn>
              <Btn
                className="secondary"
                onClick={() => {
                  start(0)
                  end(p.frames)
                }}
              >
                全动作
              </Btn>
            </div>
          </Section>
          <Section title={title(type)}>
            {isScreen(type) ? (
              <ScreenKeys
                key={type + selected?.id}
                type={type}
                effect={selected}
                patch={parameters}
                change={change}
              />
            ) : type === 'mask' ? (
              <>
                <Field title="遮罩来源">
                  <LayerChoice
                    p={p}
                    label="遮罩来源"
                    none="请选择"
                    selected={ref}
                    onChange={(value) => {
                      choose(value)
                      setPart('')
                    }}
                  />
                </Field>
                <Field title="来源分件">
                  <input
                    aria-label="来源分件"
                    placeholder="留空用整层"
                    value={part}
                    onChange={(e) => setPart(e.target.value)}
                  />
                </Field>
                <label className="check">
                  <input type="checkbox" checked={follow} onChange={(e) => stick(e.target.checked)} />
                  阴影或纹理跟随来源移动
                </label>
                <label className="check">
                  <input type="checkbox" checked={inverted} onChange={(e) => invert(e.target.checked)} />
                  反向遮罩
                </label>
                <label className="check">
                  <input type="checkbox" checked={maskOnly} onChange={(e) => hide(e.target.checked)} />
                  来源只做遮罩，不显示
                </label>
                <small>
                  {part
                    ? '只用这个分件随帧变化的轮廓。反向遮罩会避开它；没有该分件时轮廓为空。'
                    : '填入 c.part 或 c.section 的名称可只引用局部，不必添加图层。'}
                </small>
              </>
            ) : type === 'order' ? (
              <>
                <Select
                  label="前后顺序"
                  value={front ? 'front' : 'behind'}
                  onChange={(v) => above(v === 'front')}
                  options={[
                    ['front', '移到参照层前方'],
                    ['behind', '移到参照层后方'],
                  ]}
                />
                <Field title="参照层">
                  <LayerChoice
                    p={p}
                    label="前后参照层"
                    none={front ? '最前面' : '最后面'}
                    selected={ref}
                    onChange={choose}
                  />
                </Field>
              </>
            ) : type === 'blur' ? (
              <>
                <Field title="半径 · 工程像素">
                  <Num label="模糊半径" min={0} value={radius} onChange={blur} suffix="px" />
                </Field>
                {selected && (
                  <>
                    <Btn
                      onClick={() =>
                        dispatch({
                          op: 'effect',
                          id: selected.id,
                          frame: currentKey?.when ?? time,
                          radius,
                          ease: currentKey?.ease ?? 'smooth',
                        })
                      }
                    >
                      在第 {fmt(time)} 帧打键
                    </Btn>
                    {selected.radius?.keys.map((k) => (
                      <div className="row split" key={k.t}>
                        <Btn
                          active={currentKey === k}
                          onClick={() => {
                            seek(k.t)
                            blur(k.v)
                          }}
                        >
                          {fmt(k.t)} F · {fmt(k.v)} px
                        </Btn>
                        <Btn
                          icon
                          title="删除模糊关键帧"
                          onClick={() =>
                            dispatch({ op: 'effect', id: selected.id, frame: k.t, removeKey: true })
                          }
                        >
                          <Trash2 />
                        </Btn>
                      </div>
                    ))}
                  </>
                )}
                <small>先遮罩，再模糊，最后混合。自动亮边按原轮廓计算。</small>
              </>
            ) : type === 'solid' ? (
              <>
                <Field title="填色">
                  <div className="row">
                    <Color label="单色填充" color={color} onChange={ink} />
                    <Btn className="secondary" onClick={() => ink('#000000')}>
                      黑
                    </Btn>
                    <Btn className="secondary" onClick={() => ink('#ffffff')}>
                      白
                    </Btn>
                  </div>
                </Field>
                <Field title="着色比例">
                  <Num min={0} max={100} label="着色比例" value={amount} onChange={level} suffix="%" />
                </Field>
              </>
            ) : (
              <>
                <Select
                  value={line}
                  label="描边模式"
                  onChange={style}
                  options={[
                    ['camera', '跟镜头缩放 · 不跟网格拉伸'],
                    ['screen', '保持屏幕粗细'],
                    ['normal', '跟随原图变换'],
                  ]}
                />
                <small>适用于矢量描边。网格蒙皮时先计算中心线再描边。</small>
              </>
            )}
            <Btn
              className="primary"
              onClick={submit}
              disabled={
                (!whole && !ids.length) ||
                (typeof from === 'number' && typeof to === 'number' && from >= to) ||
                (type === 'mask' && !ref)
              }
            >
              {selected ? (isScreen(type) ? '更新作用范围' : '更新效果') : '添加效果'}
            </Btn>
            {selected && (
              <Btn onClick={() => fresh(type)}>
                <Plus />
                另建一段
              </Btn>
            )}
          </Section>
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <Eclipse />
            合成效果
          </h2>
          <small>按帧生效 · 保留原画</small>
        </div>
        <div className="fxList">
          {!list.length && (
            <p className="muted">原画上还没有附加效果。可以按帧换前后关系、加遮罩或调整描边。</p>
          )}
          {list.map((e) => (
            <div key={e.id} className={'fxRow' + (selected === e ? ' chosen' : '')}>
              <button onClick={() => edit(e)}>
                <strong>{title(e.type)}</strong>
                <span className="pEllipsis">
                  {e.target === 'frame' ? '整幅画面' : e.layers.map(label).join('、')}
                </span>
                <div>
                  <i
                    style={{
                      left: (e.from / p.frames) * 100 + '%',
                      width: ((e.to - e.from) / p.frames) * 100 + '%',
                    }}
                  />
                </div>
                <small>
                  {fmt(e.from)} – {fmt(e.to)} f
                </small>
              </button>
              <Btn
                icon
                title={'删除效果 ' + e.id}
                className="trash"
                onClick={() => {
                  if (dispatch({ op: 'effect', id: e.id, remove: true }) && selected === e) fresh(type)
                }}
              >
                <Trash2 />
              </Btn>
            </div>
          ))}
        </div>
      </div>
    </Layout>
  )
}
