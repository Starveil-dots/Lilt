import { useMemo, useState } from 'react'
import { Scan, Eye, EyeOff, X, Sun } from 'lucide-react'
import { fmt, uid, type Point, type Moment } from '../../../core/model'
import { inverse, point, transform, type Matrix } from '../../../core/motion'
import { evaluate } from '../../../core/production/evaluate'
import { productionView } from '../../../core/production/cuts'
import { execute } from '../../../core/production/edit'
import { rimColor, rimAngle, rimWidth } from '../../../core/ink/rim'
import type { Grade, Rim } from '../../../core/ink/schema'
import { Btn, Color, Num, Select, Slider } from '../../parts'
import { useDesk, type Gesture, type Guide } from '../Workspace'
import { Toggle, Fold } from './kit'
import { notify } from '../../../studio'

type Area = NonNullable<Rim['protect']>[number]
type Options = { g?: Grade; all: boolean; ids: string[]; from: Moment; to: Moment; selectLayer: () => void }
function areaPath(a: Point, b: Point, m?: Matrix) {
  const corners = [
    [a.x, a.y],
    [b.x, a.y],
    [b.x, b.y],
    [a.x, b.y],
  ]
  const screenToLayer = m && inverse(m)
  return (
    corners
      .map(([x, y], i) => {
        const pt = screenToLayer ? point(screenToLayer, x, y) : { x, y }
        return (i ? 'L' : 'M') + pt.x + ' ' + pt.y
      })
      .join('') + 'Z'
  )
}

function Compass({ angle, fill, color }: { angle: number; fill?: number; color: string }) {
  const ray = (a: number, opacity: number) => (
    <g transform={'rotate(' + -a + ' 32 32)'} opacity={opacity}>
      <path
        d="M 48 32 H 60 M 53 28 L 48 32 L 53 36"
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M32 17 A15 15 0 0 1 32 47 Q49 33 32 17" fill={color} />
    </g>
  )
  return (
    <svg viewBox="0 0 64 64" className="rimDial" aria-hidden="true">
      <circle cx="32" cy="32" r="26" stroke="var(--rail)" strokeWidth="1.6" strokeDasharray="2 5" fill="none" />
      <circle cx="32" cy="32" r="15" fill="var(--rail)" />
      {fill !== undefined && ray(fill, 0.65)}
      {ray(angle, 1)}
    </svg>
  )
}

export function useRim({ g, all, ids, from, to, selectLayer }: Options) {
  const { p, scope, view, time, active, pause } = useDesk()
  const [draftID] = useState(uid)
  const [enabled, enable] = useState(!!g?.rim)
  const palette = p.production?.flat?.colors
  const [light, set] = useState<Rim>(g?.rim ?? { color: palette?.[1] })
  const [mark, setMark] = useState('')
  const [ink, setInk] = useState(palette?.[2] ?? palette?.[1] ?? rimColor)
  const [dark, setDark] = useState(false)
  const [off, compare] = useState(false)
  const [drawing, draw] = useState(false)
  const [attach, follow] = useState(scope.shot ? '' : active)
  const [drag, showBox] = useState<string>()
  const change = (patch: Partial<Rim>) => {
    compare(false)
    set((v) => ({ ...v, ...patch }))
  }
  const areas = light.protect ?? []
  const signals = light.signals ?? (light.signal ? [light.signal] : [])
  const angle = light.angle ?? rimAngle,
    color = light.color ?? rimColor
  const width = light.width ?? rimWidth(p)
  const shot = scope.shot
  const preview = useMemo(() => {
    if (!enabled && !g?.rim) return
    if (!all && !ids.length) return { error: '请先勾选人物图层' }
    if (
      enabled &&
      !off &&
      g?.rim === light &&
      g.from === from &&
      g.to === to &&
      g.layers === ids &&
      all === !ids.length
    )
      return
    if (off && !g?.rim) return
    try {
      const clear = !enabled || off
      const cmd =
        clear && g && !g.outline && !g.clipPath && !g.clipKeys?.length && !g.map
          ? { op: 'grade', id: g.id, remove: true }
          : {
              op: 'grade',
              id: g?.id ?? draftID,
              shot,
              layers: all ? [] : ids,
              from,
              to,
              rim: clear ? null : light,
            }
      const result = execute(p, cmd)
      return { view: productionView(result.p, { shot, language: scope.language }) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [g, p, draftID, enabled, off, shot, scope.language, ids, all, from, to, light])
  function matrix(id: string) {
    const f = evaluate(preview?.view ?? view, time)
    const l = f.p.layers.find((l) => l.id === id)
    return l ? transform(l, f.p, f.t) : undefined
  }
  const gesture: Gesture = (a, b, phase) => {
    if (phase === 'cancel') {
      showBox(undefined)
      return
    }
    if (phase !== 'end') {
      showBox(areaPath(a, b))
      return
    }
    showBox(undefined)
    if (a.x === b.x || a.y === b.y) return
    const m = attach ? matrix(attach) : undefined
    if (attach && (!m || Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-10)) {
      notify('图层在本帧不可定位，请切换帧或改为固定在画面', true)
      return
    }
    const area: Area = { layer: attach || undefined, path: areaPath(a, b, m) }
    change({ protect: [...areas, area] })
  }
  const guide: Guide = (ctx, unit) => {
    const show = (area: Area, active: boolean) => {
      const m = area.layer ? matrix(area.layer) : undefined
      const rect = new Path2D()
      rect.addPath(new Path2D(area.path), m ? new DOMMatrix(m) : undefined)
      ctx.strokeStyle = active ? '#ffcf89' : '#f2a6a0'
      ctx.fillStyle = active ? '#ffc17131' : '#ed74641d'
      ctx.setLineDash([unit * 5, unit * 3])
      ctx.lineWidth = 1.5 * unit
      ctx.fill(rect)
      ctx.stroke(rect)
    }
    for (const a of areas) show(a, false)
    if (drag) show({ path: drag }, true)
  }
  const tools = (
    <div className={'rimTools' + (enabled ? ' on' : '')}>
      <div className="row">
        <Sun aria-hidden="true" />
        <Toggle
          label="自动亮边"
          value={enabled}
          change={(v) => {
            if (v && !g && all && !shot && p.layers.length > 1) selectLayer()
            enable(v)
            compare(false)
            draw(false)
          }}
        />
        {enabled && <Color label="亮边颜色" color={color} onChange={(color) => change({ color })} />}
      </div>
      {enabled && (
        <>
          <div className="rimMain">
            <Compass angle={angle} fill={light.fill?.angle} color={color} />
            <div>
              <Num
                label="主光方向"
                prefix="主光"
                suffix="°"
                value={angle}
                min={0}
                max={360}
                onChange={(angle) => change({ angle })}
              />
              <Slider
                label="调节主光方向"
                min={0}
                max={360}
                step={1}
                value={angle}
                onChange={(angle) => change({ angle })}
              />
            </div>
          </div>
          <div className="rimAngles">
            {(
              [
                ['左上', 145],
                ['上方', 90],
                ['右上', 35],
                ['右侧', 0],
              ] as const
            ).map(([name, a]) => (
              <Btn key={name} active={angle === a} onClick={() => change({ angle: a })}>
                {name}
              </Btn>
            ))}
          </div>
          <div className="pLine">
            <Toggle
              label="自动宽度"
              value={light.width === undefined}
              change={(v) => change({ width: v ? undefined : width })}
            />
            {light.width === undefined ? (
              <small>最宽 {fmt(width, 2)} px，细处收窄</small>
            ) : (
              <Num
                label="亮边宽度上限"
                prefix="最宽"
                value={width}
                suffix="px"
                min={0.01}
                onChange={(width) => change({ width })}
              />
            )}
          </div>
          <Toggle
            label="另一侧补光"
            value={!!light.fill}
            change={(v) => {
              const next =
                Math.abs(Math.cos((angle * Math.PI) / 180)) < 0.3
                  ? angle < 180
                    ? 150
                    : 210
                  : (180 - angle + 360) % 360
              change({ fill: v ? { angle: next, scale: 0.55 } : undefined })
            }}
          />
          {light.fill && (
            <div className="pair">
              <Num
                label="补光方向"
                prefix="补光"
                suffix="°"
                value={light.fill.angle}
                min={0}
                max={360}
                onChange={(angle) => change({ fill: { ...light.fill!, angle } })}
              />
              <Num
                label="补光宽度比例"
                prefix="宽度"
                min={1}
                max={100}
                suffix="%"
                value={(light.fill.scale ?? 0.55) * 100}
                onChange={(v) => change({ fill: { ...light.fill!, scale: v / 100 } })}
              />
            </div>
          )}
          <Num
            label="最短亮边"
            prefix="最短亮边"
            suffix="px"
            min={0}
            value={light.minLength ?? 0}
            onChange={(minLength) => change({ minLength })}
          />
          <Fold title={'程序信号联动' + (signals.length ? ' · ' + signals.length : '')}>
            <small>按顺序使用第一个为真的 c.mark 信号。</small>
            {signals.map((s, i) => (
              <div key={i} className="row">
                <small className="grow">
                  {i + 1}. {s.mark} · {s.color ?? '关闭'}
                </small>
                {i > 0 && (
                  <Btn
                    onClick={() => {
                      const next = signals.slice()
                      next.splice(i, 1)
                      next.splice(i - 1, 0, s)
                      change({ signal: undefined, signals: next })
                    }}
                  >
                    上移
                  </Btn>
                )}
                <Btn
                  icon
                  title={'移除信号 ' + s.mark}
                  onClick={() => change({ signal: undefined, signals: signals.filter((_, j) => i !== j) })}
                >
                  <X />
                </Btn>
              </div>
            ))}
            <div className="pLine">
              <input
                className="grow"
                aria-label="程序信号名"
                placeholder="信号名，如 冲击朱"
                value={mark}
                onChange={(e) => setMark(e.target.value)}
              />
              {!dark && <Color label="信号亮边颜色" color={ink} onChange={setInk} />}
            </div>
            <Toggle label="信号亮起时关闭亮边" value={dark} change={setDark} />
            <Btn
              disabled={!mark.trim() || signals.some((s) => s.mark === mark.trim())}
              onClick={() => {
                change({
                  signal: undefined,
                  signals: [...signals, { mark: mark.trim(), color: dark ? null : ink }],
                })
                setMark('')
              }}
            >
              添加信号
            </Btn>
          </Fold>
          <Btn
            className="secondary"
            active={drawing}
            onClick={() => {
              pause()
              draw(!drawing)
              compare(false)
              showBox(undefined)
            }}
          >
            <Scan />
            {drawing ? '完成框选' : '框选避光区'}
            {!drawing && areas.length ? ' · ' + areas.length : ''}
          </Btn>
          {drawing && (
            <>
              {!shot && (
                <Select
                  label="避光区跟随"
                  value={attach}
                  onChange={follow}
                  options={[['', '固定在画面'], ...p.layers.map((l) => [l.id, '跟随 · ' + l.name] as const)]}
                />
              )}
              {areas.map((area, i) => (
                <div key={i} className="row">
                  <small className="pEllipsis grow">
                    避光区 {i + 1} · {p.layers.find((l) => l.id === area.layer)?.name ?? '固定在画面'}
                  </small>
                  <Btn
                    icon
                    title={'删除避光区 ' + (i + 1)}
                    onClick={() => change({ protect: areas.filter((_, j) => i !== j) })}
                  >
                    <X />
                  </Btn>
                </div>
              ))}
            </>
          )}
          {preview?.error && <small className="inkIssue">{preview.error}</small>}
        </>
      )}
    </div>
  )
  const header = enabled && (
    <Btn
      active={off}
      title="对比未加这组亮边的画面"
      onClick={() => {
        draw(false)
        compare(!off)
      }}
    >
      {off ? <EyeOff /> : <Eye />}
      {off ? '显示亮边' : '隐藏亮边'}
    </Btn>
  )
  return {
    tools,
    header,
    value: enabled ? light : null,
    showing: preview?.view,
    gesture: drawing ? gesture : undefined,
    guide: drawing ? guide : undefined,
    hint: drawing
      ? '拖框去掉局部亮边 · 完成后应用外观'
      : off
        ? '亮边已临时隐藏'
        : preview?.view
          ? '亮边预览 · 尚未应用'
          : undefined,
  }
}
