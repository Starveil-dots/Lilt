import { openInk } from '../production'
import { pigment } from '../core/precision'
import { useState } from 'react'
import { MessageSquare, Grid2X2 } from 'lucide-react'
import { Reviews } from './Review'
import { PixelPanel, MiniPreview, TileControls, PaletteSection } from './PixelPanel'
import {
  Anchor,
  ChevronRight,
  ChevronDown,
  Eye,
  EyeOff,
  EyeClosed,
  Pin,
  Plus,
  Wind,
  Trash2,
  SlidersHorizontal,
  Minus,
  Link,
  Unlink,
  Baseline,
  Layers,
  PenTool,
  Paintbrush,
  ArrowLeft,
  LocateFixed,
  Blend,
  RotateCw,
  MoveVertical,
  Waves,
  Sun,
  Activity,
  Orbit,
  Palette,
} from 'lucide-react'
import {
  type Layer,
  type Channel,
  type Pin as RigPin,
  type Shape,
  validParent,
  near,
  lookup,
  labels,
  blendModes,
  blendNames,
  clamp,
} from '../core/model'
import { editCel, localPaths, modes, mismatch } from '../core/morph'
import { value, presetNames, type Preset, setValue } from '../core/motion'
import { handles, updateHandle } from '../core/art'
import {
  useStudio,
  get,
  selectedLayer,
  selectedPin,
  update,
  tool,
  edit,
  action,
  toggleKey,
  changeValue,
  selectLayer,
  isDraw,
  isPin,
  removeSelected,
  brush,
  modal,
} from '../studio'
import { Btn, Num, Select, Slider, Color, KeyButton } from './parts'

const pinIcon = { warp: Pin, anchor: Anchor, blink: EyeClosed }
const pinTool = { warp: 'pin', blink: 'blink', anchor: 'anchor' } as const
const presets = [
  ['breathe', Activity],
  ['float', MoveVertical],
  ['sway', Waves],
  ['jump', Orbit],
  ['spin', RotateCw],
  ['pulse', Sun],
] as const
const colors = [
  '#ffffff',
  '#182338',
  '#f5ca99',
  '#ffe8a9',
  '#fd806c',
  '#e8adce',
  '#b6a4f4',
  '#71adff',
  '#83e0bc',
  '#308c93',
]

export function Inspector() {
  const mode = useStudio((s) => s.tool),
    p = useStudio((s) => s.p),
    l = useStudio(selectedLayer)
  const bitmapMode = useStudio((s) => s.bitmapMode)
  const pixel = !!p.pixel || (!!l.image && (l.pixel || bitmapMode))
  const pixels = !!l.image && (['pixel', 'bucket', 'marquee'].includes(mode) || (mode === 'erase' && pixel))
  const note = mode === 'note',
    draw = isDraw(mode) && !pixels,
    qty = p.notes?.filter((n) => n.status !== 'done').length ?? 0
  return (
    <aside className="inspector" aria-label="属性">
      <div className="inspectHead">
        <Btn active={!note && !pixels && !draw} onClick={() => tool('move')}>
          <SlidersHorizontal />
          动作
        </Btn>
        {(pixel || !!l.image) && (
          <Btn active={pixels} onClick={() => tool('pixel')}>
            <Grid2X2 />
            像素
          </Btn>
        )}
        <Btn active={draw} onClick={() => tool('brush')}>
          <Paintbrush />
          绘图
        </Btn>
        <Btn active={note} aria-label="批注" onClick={() => tool('note')} title="批注  N">
          <MessageSquare />
          批注{qty > 0 && <b>{qty}</b>}
        </Btn>
      </div>
      {p.pixel && <MiniPreview />}
      <div className="inspectBody" key={note ? 'note' : pixels ? 'pixels' : draw ? 'paint' : 'motion'}>
        {note ? (
          <Reviews />
        ) : pixels ? (
          <PixelPanel />
        ) : draw ? (
          <Drawing />
        ) : (
          <>
            {p.pixel && l.image && (
              <section className="section">
                <TileControls l={l} />
              </section>
            )}
            <Motion />
            {p.pixel && <PaletteSection />}
          </>
        )}
      </div>
    </aside>
  )
}
function TrackNum({
  k,
  suffix,
  prefix,
  linked = false,
  min,
  max,
  step = 1,
}: {
  k: Channel
  suffix?: string
  prefix?: string
  linked?: boolean
  min?: number
  max?: number
  step?: number
}) {
  const l = useStudio(selectedLayer),
    q = useStudio(selectedPin),
    t = useStudio((s) => s.time),
    p = useStudio((s) => s.p)
  const tr = lookup(l, q?.id, k)
  const raw = value(tr, t, p)
  const v = p.pixel && ['x', 'y', 'dx', 'dy'].includes(k) ? Math.round(raw) : raw
  const change = (n: number) => {
    if (linked && (k === 'scaleX' || k === 'scaleY')) {
      const other = k === 'scaleX' ? 'scaleY' : 'scaleX'
      const s = get()
      edit(
        '等比缩放',
        (p, l) => {
          const paired = v === 0 ? n : (value(l[other], t, p) * n) / v
          setValue(l[other], t, paired, p, s.autoKey, s.interpolation)
          setValue(l[k], t, n, p, s.autoKey, s.interpolation)
        },
        { channel: k },
      )
    } else changeValue(k, n)
  }
  return (
    <div className="trackNum">
      <Num
        label={labels[k]}
        value={v}
        prefix={prefix}
        suffix={suffix}
        min={min}
        max={max}
        step={step}
        disabled={l.locked}
        onChange={change}
        onFocus={() => update({ channel: k })}
      />
      <KeyButton
        title={labels[k]}
        keyed={!!tr.keys.length}
        current={tr.keys.some((a) => near(a.t, t))}
        disabled={l.locked}
        onClick={() => toggleKey(k)}
      />
    </div>
  )
}
function Transform() {
  const [lock, setLock] = useState(true),
    [extra, setExtra] = useState(false)
  const l = useStudio(selectedLayer),
    p = useStudio((s) => s.p),
    t = useStudio((s) => s.time)
  return (
    <section className="section transforms">
      <div className="heading">
        <h2>变换</h2>
        <button className="textLink" aria-expanded={extra} onClick={() => setExtra(!extra)}>
          轴心与父层{extra ? <ChevronDown /> : <ChevronRight />}
        </button>
      </div>
      <div className="pair">
        <TrackNum k="x" prefix="X" />
        <TrackNum k="y" prefix="Y" />
      </div>
      <div className="pair scale">
        <TrackNum k="scaleX" prefix="W" suffix="%" linked={lock} />
        <Btn className="tinyLink" icon active={lock} title="等比缩放" onClick={() => setLock(!lock)}>
          {lock ? <Link /> : <Unlink />}
        </Btn>
        <TrackNum k="scaleY" prefix="H" suffix="%" linked={lock} />
      </div>
      <div className="trackRow">
        <span>旋转</span>
        <Slider
          label="旋转角度"
          value={value(l.rotation, t, p)}
          min={-180}
          max={180}
          onChange={(v) => changeValue('rotation', v)}
        />
        <TrackNum k="rotation" suffix="°" step={0.1} />
      </div>
      <div className="trackRow">
        <span>不透明度</span>
        <Slider label="不透明度" value={value(l.opacity, t, p)} onChange={(v) => changeValue('opacity', v)} />
        <TrackNum k="opacity" min={0} max={100} suffix="%" />
      </div>
      {extra && (
        <>
          <div className="pair">
            <Num
              label="轴心 X"
              prefix="轴 X"
              value={l.pivotX}
              onChange={(n) =>
                edit('设置轴心', (_p, l) => {
                  l.pivotX = n
                })
              }
            />
            <Num
              label="轴心 Y"
              prefix="轴 Y"
              value={l.pivotY}
              onChange={(n) =>
                edit('设置轴心', (_p, l) => {
                  l.pivotY = n
                })
              }
            />
          </div>
          <div className="fieldRow">
            <span>父层</span>
            <Select
              label="父层"
              options={[
                ['', '无'],
                ...p.layers.filter((o) => validParent(p, l.id, o.id)).map((o) => [o.id, o.name] as const),
              ]}
              value={l.parent ?? ''}
              onChange={(v) =>
                edit('关联父层', (_p, l) => {
                  l.parent = v || undefined
                })
              }
            />
          </div>
        </>
      )}
    </section>
  )
}
function PinProperties({ pin: q }: { pin: RigPin }) {
  const l = useStudio(selectedLayer),
    p = useStudio((s) => s.p),
    t = useStudio((s) => s.time)
  const change = (v: Partial<RigPin>) =>
    edit('调整控制点', (_p, _l, q) => {
      if (q) Object.assign(q, v)
    })
  const [cycles, setCycles] = useState(1)
  const title = pinIcon[q.kind]
  const Icon = title
  const blink = q.kind === 'blink'
  return (
    <section className="section pinProperties">
      <div className="row pinTitle">
        <Btn
          icon
          title="返回全部控制点"
          onClick={() => {
            selectLayer(l.id)
            tool('move')
          }}
        >
          <ArrowLeft />
        </Btn>
        <Icon className={'tone ' + q.kind} size={16} />
        <input
          aria-label="控制点名称"
          className="flatInput"
          value={q.name}
          onChange={(e) => change({ name: e.target.value })}
        />
        <Btn
          icon
          title="删除控制点"
          className="trash"
          onClick={() => {
            tool(pinTool[q.kind])
            removeSelected()
          }}
        >
          <Trash2 />
        </Btn>
      </div>
      {q.kind === 'warp' && (
        <>
          <div className="pair">
            <TrackNum k="dx" prefix="ΔX" />
            <TrackNum k="dy" prefix="ΔY" />
          </div>
        </>
      )}
      {blink && (
        <>
          <div className="trackRow">
            <span>闭眼</span>
            <Slider label="闭眼程度" value={value(q.close, t, p)} onChange={(n) => changeValue('close', n)} />
            <TrackNum k="close" min={0} max={100} suffix="%" />
          </div>
          <div className="row colorLine">
            <Color color={q.skin} label="肤色" onChange={(skin) => change({ skin, flatInk: true })} />
            肤色
            <Color color={q.lash} label="睫毛色" onChange={(lash) => change({ lash, flatInk: true })} />
            睫毛
            <label className="check">
              <input type="checkbox" checked={!!q.flip} onChange={(e) => change({ flip: e.target.checked })} />
              镜像
            </label>
          </div>
          {!!p.production?.flat?.drawings.length &&
            (['half', 'closed'] as const).map((key) => {
              const label = key === 'half' ? '半闭眼' : '闭眼画稿'
              return (
                <div className="fieldRow" key={key}>
                  <span>{label}</span>
                  <Select
                    label={label}
                    value={q[key] ?? ''}
                    options={[
                      ['', '按眼型绘制'],
                      ...p.production!.flat!.drawings.map((d) => [d.id, d.name] as const),
                    ]}
                    onChange={(v) => change({ [key]: v || undefined })}
                  />
                </div>
              )
            })}
        </>
      )}
      <div className="pair">
        <Num label="中心 X" prefix="X" value={q.x} onChange={(x) => change({ x })} />
        <Num label="中心 Y" prefix="Y" value={q.y} onChange={(y) => change({ y })} />
      </div>
      <div className="pair">
        <Num prefix="半宽" label="影响半宽" value={q.rx} min={0.000001} onChange={(rx) => change({ rx })} />
        <Num prefix="半高" label="影响半高" value={q.ry} min={0.000001} onChange={(ry) => change({ ry })} />
      </div>
      <div className="pair">
        <Num
          label="范围角度"
          prefix="角度"
          suffix="°"
          value={q.angle}
          onChange={(angle) => change({ angle })}
        />
        <label className="check">
          <input type="checkbox" checked={q.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
          启用变形
        </label>
      </div>
      {q.kind !== 'anchor' && (
        <div className="pair">
          <Num value={cycles} prefix="次数" label="循环次数" min={1} max={10000} integer onChange={setCycles} />
          <Btn className="accentGhost" onClick={() => action(blink ? 'blink' : 'wind', 1, cycles)}>
            {blink ? <EyeClosed /> : <Wind />}生成{blink ? '眨眼' : '风吹'}
          </Btn>
        </div>
      )}
    </section>
  )
}
function Pins({ l }: { l: Layer }) {
  const mode = useStudio((s) => s.tool),
    pin = useStudio(selectedPin)
  return (
    <section className="section pins">
      <div className="heading">
        <h2>
          局部控制点 <span className="count">{l.pins.length}</span>
        </h2>
        <Btn
          icon
          title="添加牵引点"
          active={mode === 'pin' && !pin}
          onClick={() => {
            selectLayer(l.id)
            tool('pin')
          }}
        >
          <Plus />
        </Btn>
      </div>
      <div className="pinList">
        {l.pins.map((q) => {
          const Icon = pinIcon[q.kind]
          return (
            <div
              key={q.id}
              className={'pinItem ' + (pin?.id === q.id ? 'marked ' : '') + (!q.enabled ? 'dimmed' : '')}
            >
              <button
                onClick={() => {
                  selectLayer(l.id, q.id)
                  tool(pinTool[q.kind])
                }}
                title={q.name}
              >
                <Icon className={'tone ' + q.kind} />
                <span>{q.name}</span>
                {q.kind !== 'anchor' && <MiniWave pin={q} />}
              </button>
              <Btn
                icon
                title={(q.enabled ? '禁用' : '启用') + q.name}
                onClick={() =>
                  edit('切换局部动作', (_p, l) => {
                    l.pins.find((a) => a.id === q.id)!.enabled = !q.enabled
                  })
                }
              >
                {q.enabled ? <Eye /> : <EyeOff />}
              </Btn>
            </div>
          )
        })}
      </div>
      <div className="pinCreation">
        {(
          [
            ['pin', '牵引', Pin],
            ['blink', '眨眼', EyeClosed],
            ['anchor', '固定', Anchor],
          ] as const
        ).map(([kind, title, Icon]) => (
          <Btn
            key={kind}
            active={mode === kind}
            onClick={() => {
              selectLayer(l.id)
              tool(kind)
            }}
          >
            <Icon />
            {title}
          </Btn>
        ))}
      </div>
    </section>
  )
}
function MiniWave({ pin }: { pin: RigPin }) {
  const p = useStudio((s) => s.p)
  const tr = pin.kind === 'blink' ? pin.close : pin.dx.keys.length ? pin.dx : pin.dy
  const values = Array.from({ length: 45 }, (_, i) => value(tr, (p.frames * i) / 44, p))
  const min = Math.min(...values),
    max = Math.max(...values)
  if (max - min < 0.000001) return null
  return (
    <svg viewBox="0 0 45 16" className={'spark ' + pin.kind} aria-hidden="true">
      <polyline
        stroke="currentColor"
        fill="none"
        strokeWidth="1.2"
        points={values.map((v, i) => i + ',' + (13 - ((v - min) / (max - min)) * 10)).join(' ')}
      />
    </svg>
  )
}
function Motion() {
  const l = useStudio(selectedLayer),
    pin = useStudio(selectedPin),
    mode = useStudio((s) => s.tool)
  return (
    <>
      {l.live && (
        <div className="section">
          <Btn className="secondary" onClick={() => openInk()}>
            {l.live.program ? '编辑程序' : l.live.cord ? '调整连线' : l.live.text ? '编辑大字' : '画稿与接点'} ·
            F3
          </Btn>
        </div>
      )}
      <MorphMode />
      {pin && isPin(mode) && <PinProperties key={pin.id} pin={pin} />}
      {(!pin || !isPin(mode)) && <Transform />}
      <Pins l={l} />
      <details className="section quick">
        <summary>快捷动作</summary>
        <div className="presetGrid">
          {presets.map(([kind, Icon]) => (
            <Btn
              key={kind}
              title={'为整层生成' + presetNames[kind] + '关键帧'}
              onClick={() => {
                selectLayer(l.id)
                tool('move')
                action(kind as Preset)
              }}
            >
              <Icon />
              {presetNames[kind]}
            </Btn>
          ))}
        </div>
      </details>
      <section className="section misc">
        <div className="fieldRow">
          <Blend size={15} />
          <span>混合</span>
          <Select
            label="混合模式"
            value={l.blend}
            options={blendModes.map((b, i) => [b, blendNames[i]] as const)}
            onChange={(v) =>
              edit('混合模式', (_p, l) => {
                l.blend = v
              })
            }
          />
        </div>
        {l.image && (
          <div className="row split">
            <label className="check">
              <input
                type="checkbox"
                checked={l.pixel}
                onChange={(e) =>
                  edit('设置采样', (_p, l) => {
                    l.pixel = e.target.checked
                  })
                }
              />
              像素采样
            </label>
            <Btn onClick={() => modal('chroma')}>
              <Palette />
              按颜色抠图
            </Btn>
          </div>
        )}
      </section>
    </>
  )
}
function PathDetail({ shape, i }: { shape: Shape; i: number }) {
  const s = useStudio((s) => s.node),
    nodes = handles(shape.d),
    h = nodes[s]
  const change = (part: Partial<Shape>) => {
    const t = get().time
    edit('编辑路径', (p, l) => {
      Object.assign(editCel(l, p, t).paths[i], part)
    })
  }
  return (
    <section className="section">
      <div className="heading">
        <h2>路径 {i + 1}</h2>
        <Btn icon title="删除路径" onClick={removeSelected}>
          <Trash2 />
        </Btn>
      </div>
      {h && (
        <>
          <div className="row">
            <LocateFixed size={15} />
            {h.control ? '贝塞尔手柄' : '锚点'} {s + 1}
          </div>
          <div className="pair">
            <Num
              value={h.x}
              label="节点 X"
              prefix="X"
              onChange={(n) => change({ d: updateHandle(shape.d, h, n, h.y) })}
            />
            <Num
              value={h.y}
              label="节点 Y"
              prefix="Y"
              onChange={(n) => change({ d: updateHandle(shape.d, h, h.x, n) })}
            />
          </div>
        </>
      )}
      <div className="pair">
        <label className="check">
          <input
            type="checkbox"
            checked={!!shape.stroke}
            disabled={!shape.fill && !shape.gradient}
            onChange={(e) => change({ stroke: e.target.checked ? get().brush.color : undefined })}
          />
          描边
        </label>
        {shape.stroke && (
          <Color color={shape.stroke} label="描边颜色" onChange={(stroke) => change({ stroke })} />
        )}
      </div>
      {shape.stroke && (
        <Num
          label="描边宽度"
          prefix="线宽"
          value={shape.width ?? 1}
          min={0.000001}
          step={0.1}
          suffix="px"
          onChange={(width) => change({ width })}
        />
      )}
      <div className="pair">
        <label className="check">
          <input
            type="checkbox"
            checked={!!shape.fill || !!shape.gradient}
            disabled={!shape.stroke}
            onChange={(e) =>
              change({ fill: e.target.checked ? get().brush.fillColor : undefined, gradient: undefined })
            }
          />
          填充
        </label>
        {(shape.fill || shape.gradient) && (
          <Select
            label="填充方式"
            value={shape.gradient?.kind ?? 'solid'}
            options={[
              ['solid', '纯色'],
              ['linear', '线性渐变'],
              ['radial', '径向渐变'],
            ]}
            onChange={(kind) => {
              const fill = shape.fill ?? shape.gradient?.stops[0][1] ?? get().brush.fillColor
              if (kind === 'solid') {
                change({ fill, gradient: undefined })
                return
              }
              if (shape.gradient) {
                change({ gradient: { ...shape.gradient, kind } })
                return
              }
              let left = Infinity,
                right = -Infinity,
                top = Infinity,
                bottom = -Infinity
              for (const { x, y } of nodes) {
                left = Math.min(left, x)
                right = Math.max(right, x)
                top = Math.min(top, y)
                bottom = Math.max(bottom, y)
              }
              const cx = (left + right) / 2,
                cy = (top + bottom) / 2
              change({
                fill,
                gradient: {
                  kind,
                  from: [cx, kind === 'radial' ? cy : top],
                  to: [cx, bottom],
                  stops: [
                    [0, fill],
                    [1, get().brush.color],
                  ],
                },
              })
            }}
          />
        )}
      </div>
      {shape.fill && !shape.gradient && (
        <div className="row">
          <Color label="填充颜色" color={shape.fill} onChange={(fill) => change({ fill })} />
          <span>{shape.fill}</span>
        </div>
      )}
      {shape.gradient && (
        <>
          {(['from', 'to'] as const).map((key, k) => (
            <div key={key} className="pair">
              {[0, 1].map((j) => {
                const label = (k ? '终点' : '起点') + (j ? ' Y' : ' X')
                return (
                  <Num
                    key={j}
                    label={label}
                    prefix={label}
                    value={shape.gradient![key][j]}
                    onChange={(v) => {
                      const gradient = structuredClone(shape.gradient!)
                      gradient[key][j] = v
                      change({ gradient })
                    }}
                  />
                )
              })}
            </div>
          ))}
          <div
            className="gradientBar"
            style={{
              background:
                'linear-gradient(to right,' +
                shape.gradient.stops
                  .slice()
                  .sort((a, b) => a[0] - b[0])
                  .map(([v, c, alpha]) => pigment(c, alpha) + ' ' + v * 100 + '%')
                  .join(',') +
                ')',
            }}
          />
          {shape.gradient.stops.map(([t, c], n) => {
            const stop = (v: number, color: string) => {
              const gradient = structuredClone(shape.gradient!)
              gradient.stops[n][0] = v
              gradient.stops[n][1] = color
              change({ gradient })
            }
            return (
              <div className="row" key={n}>
                <Color label={'色标 ' + (n + 1)} color={c} onChange={(color) => stop(t, color)} />
                <Num
                  label={'色标位置 ' + (n + 1)}
                  prefix="位置"
                  suffix="%"
                  min={0}
                  max={100}
                  value={t * 100}
                  onChange={(v) => stop(v / 100, c)}
                />
                <Btn
                  icon
                  title={'移除色标 ' + (n + 1)}
                  disabled={shape.gradient!.stops.length <= 2}
                  onClick={() => {
                    const gradient = structuredClone(shape.gradient!)
                    gradient.stops.splice(n, 1)
                    change({ gradient })
                  }}
                >
                  <Minus />
                </Btn>
              </div>
            )
          })}
          <Btn
            className="secondary"
            onClick={() => {
              const gradient = structuredClone(shape.gradient!)
              gradient.stops.push([0.5, get().brush.color])
              change({ gradient })
            }}
          >
            <Plus />
            添加色标
          </Btn>
        </>
      )}
      <div className="fieldRow">
        <span>不透明度</span>
        <Slider
          label="路径不透明度"
          value={(shape.alpha ?? 1) * 100}
          onChange={(n) => change({ alpha: n / 100 })}
        />
      </div>
    </section>
  )
}
function MorphMode() {
  const l = useStudio(selectedLayer),
    p = useStudio((s) => s.p)
  if (l.cells.length < 2 || !l.cells.some((c) => c.paths.length)) return null
  return (
    <section className="section">
      <div className="fieldRow">
        <span>形状补间</span>
        <Select
          label="形状补间"
          value={l.morph ?? 'hold'}
          options={modes}
          onChange={(morph) =>
            edit('调整形状补间', (_p, l) => {
              l.morph = morph
            })
          }
        />
      </div>
      {mismatch(l, p) && (
        <p className="muted">节点不对应的路径按画格保持。复制画格后移动节点，即可连续形变。</p>
      )}
    </section>
  )
}
function Drawing() {
  const b = useStudio((s) => s.brush),
    l = useStudio(selectedLayer),
    mode = useStudio((s) => s.tool),
    i = useStudio((s) => s.shape)
  const paths = localPaths(
    l,
    useStudio((s) => s.p),
    useStudio((s) => s.time),
  )
  const fillable = ['pen', 'box', 'oval'].includes(mode)
  return (
    <>
      <MorphMode />
      {mode === 'node' && paths[i] ? (
        <PathDetail shape={paths[i]} i={i} />
      ) : (
        <>
          <section className="section drawing">
            <div className="heading">
              <h2>画笔设置</h2>
              <Btn
                icon
                title="还原画笔"
                onClick={() => brush({ width: 5, opacity: 100, smooth: 0.7, pressure: true })}
              >
                <RotateCw />
              </Btn>
            </div>
            <div className="fieldRow">
              <span>大小</span>
              <Slider
                label="笔刷尺寸"
                min={0.01}
                step={0.01}
                max={120}
                value={clamp(b.width, 0.01, 120)}
                onChange={(width) => brush({ width })}
              />
              <Num
                label="画笔大小"
                step={0.1}
                min={0.000001}
                value={b.width}
                suffix="px"
                onChange={(width) => brush({ width })}
              />
            </div>
            <div className="fieldRow">
              <span>不透明度</span>
              <Slider label="画笔透明" value={b.opacity} onChange={(opacity) => brush({ opacity })} />
              <Num
                label="画笔不透明度"
                min={0}
                max={100}
                suffix="%"
                value={b.opacity}
                onChange={(opacity) => brush({ opacity })}
              />
            </div>
            {['brush', 'erase'].includes(mode) && (
              <>
                <div className="fieldRow">
                  <span>平滑</span>
                  <Slider label="平滑度" value={b.smooth * 100} onChange={(n) => brush({ smooth: n / 100 })} />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={b.pressure}
                    onChange={(e) => brush({ pressure: e.target.checked })}
                  />
                  使用数位笔压感
                </label>
              </>
            )}
            {fillable && (
              <div className="row split">
                <label className="check">
                  <input type="checkbox" checked={b.fill} onChange={(e) => brush({ fill: e.target.checked })} />
                  填充形状
                </label>
                <Color label="填充色" color={b.fillColor} onChange={(fillColor) => brush({ fillColor })} />
              </div>
            )}
          </section>
          <section className="section colorPicker">
            <div className="heading">
              <h2>笔触颜色</h2>
            </div>
            <div className="row">
              <Color label="画笔颜色" color={b.color} onChange={(color) => brush({ color })} />
              <input
                key={b.color}
                className="hex"
                aria-label="十六进制颜色"
                defaultValue={b.color}
                onBlur={(e) => {
                  if (/^#[0-9a-f]{6}$/i.test(e.target.value)) brush({ color: e.target.value })
                  else e.target.value = b.color
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
              <Btn
                icon
                title="切换填充与描边色"
                onClick={() => brush({ fillColor: b.color, color: b.fillColor })}
              >
                <Baseline />
              </Btn>
            </div>
            <div className="colorGrid">
              {colors.map((c) => (
                <button
                  key={c}
                  title={c}
                  aria-label={'选择颜色 ' + c}
                  onClick={() => brush({ color: c })}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </section>
        </>
      )}
      <section className="section pathList">
        <div className="heading">
          <h2>
            画格路径 <span className="count">{paths.length}</span>
          </h2>
          <Layers size={15} />
        </div>
        {!paths.length && <p className="muted">用画笔或钢笔落笔后，在这里选择路径，精调节点与线宽。</p>}
        {paths
          .map((path, k) => ({ path, k }))
          .reverse()
          .map(({ path, k }) => (
            <button
              key={k}
              className={'pathItem ' + (mode === 'node' && i === k ? 'selected' : '')}
              onClick={() => {
                tool('node')
                update({ shape: k, node: -1 })
              }}
            >
              {path.erase ? <Minus /> : <PenTool />}
              <span>
                {path.erase ? '擦除' : '路径'} {k + 1}
              </span>
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle
                  cx="10"
                  cy="10"
                  r="7"
                  fill={path.gradient?.stops[0][1] ?? path.fill ?? 'none'}
                  stroke={path.stroke ?? 'none'}
                  strokeWidth="2"
                />
              </svg>
            </button>
          ))}
      </section>
    </>
  )
}
