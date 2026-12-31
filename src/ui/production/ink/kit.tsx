import { useMemo, useState, useRef, type ReactNode } from 'react'
import { Plus, Upload } from 'lucide-react'
import { type Moment, type Layer, type Project, type Ease, uid, fmt, easingLabels } from '../../../core/model'
import { type Contact, type Vec } from '../../../core/ink/schema'
import { score, clockAt } from '../../../core/ink/score'
import { partFrames } from '../../../core/ink/stage'
import { evaluate } from '../../../core/production/evaluate'
import { clipID } from '../../../core/production/data'
import { point, transform } from '../../../core/motion'
import { get, problem, notify } from '../../../studio'
import { Btn, Num, Select } from '../../parts'
import { useDesk, LayerChoice, Field, partName, type Guide } from '../Workspace'

export function usePlacement(id: string) {
  const { p } = useDesk()
  const [below, place] = useState('')
  const slots = useMemo(() => {
    if (id) return []
    const names = new Set<string>(),
      duplicate = new Set<string>()
    for (const l of p.layers) {
      if (names.has(l.name)) duplicate.add(l.name)
      names.add(l.name)
    }
    return p.layers.toReversed().map((l) => {
      const suffix = duplicate.has(l.name) ? ' · ' + l.id : ''
      return [l.id, '「' + partName(p, l) + '」下方' + suffix] as const
    })
  }, [id, p])
  const target = (name: string) =>
    id ? { layer: id } : { layer: uid(), create: name, below: below || undefined }
  const placement = !id && (
    <Field title="插入位置">
      <Select label="插入位置" value={below} onChange={place} options={[['', '最上方'], ...slots]} />
    </Field>
  )
  return { target, placement }
}
export function useTarget(kind: 'program' | 'cards' | 'cord' | 'text') {
  const { p, active, pick } = useDesk()
  const [id, select] = useState(
    p.layers.find((l) => l.id === active && l.live?.[kind])?.id ??
      p.layers.find((l) => l.live?.[kind])?.id ??
      '',
  )
  const layer = p.layers.find((l) => l.id === id)
  const change = (id: string) => {
    select(id)
    if (id && get().p.layers.some((l) => l.id === id)) pick(id)
  }
  return { layer, change, id: layer?.id ?? '' }
}
export function Target({
  id,
  onChange,
  kind,
  title,
}: {
  id: string
  onChange: (s: string) => void
  kind: 'program' | 'cord' | 'cards' | 'text'
  title: string
}) {
  const { p } = useDesk()
  return (
    <>
      <Select
        label={title}
        value={id}
        onChange={onChange}
        options={[
          ['', '＋ 新建' + title],
          ...p.layers
            .filter(
              (l) =>
                l.live?.[kind] ||
                (!l.image &&
                  !l.cells.some((a) => a.paths.length) &&
                  !l.live?.program &&
                  !l.live?.part &&
                  !l.live?.text &&
                  !l.live?.cord &&
                  !l.live?.cards),
            )
            .map((l) => [l.id, l.name + (l.live?.[kind] ? '' : ' · 空层')] as const),
        ]}
      />
      {id && (
        <Btn icon title={'新建' + title} onClick={() => onChange('')}>
          <Plus />
        </Btn>
      )}
    </>
  )
}
export function Clock() {
  const { p, time } = useDesk()
  const at = clockAt(p, time)
  return (
    <span className="inkClock">
      {at.beat !== null ? '第 ' + fmt(at.beat, 3) + ' 拍 · ' : ''}
      {fmt(time, 3)} F
    </span>
  )
}
export function Toggle({
  label,
  value,
  change,
}: {
  label: string
  value: boolean
  change: (n: boolean) => void
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  )
}
export function XY({ value: [x, y], label, change }: { value: Vec; label: string; change: (v: Vec) => void }) {
  return (
    <div className="pair">
      <Num label={label + ' X'} prefix="X" value={x} onChange={(v) => change([v, y])} />
      <Num label={label + ' Y'} prefix="Y" value={y} onChange={(v) => change([x, v])} />
    </div>
  )
}
export function EasePick({ value, change }: { value: Ease; change: (n: Ease) => void }) {
  return (
    <Select
      label="到下一个键"
      value={value}
      options={(['hold', 'linear', 'smooth'] as const).map((k) => [k, easingLabels[k]])}
      onChange={change}
    />
  )
}
export function When({
  value: v,
  change,
  label = '落点时间',
  boundary = false,
  scene,
  sample,
}: {
  value: Moment
  change: (v: Moment) => void
  label?: string
  boundary?: boolean
  scene?: Project
  sample?: number
}) {
  const { p, time } = useDesk()
  const grid = score(scene ?? p)
  const mode = typeof v === 'number' ? 'frame' : 'beat' in v ? 'beat' : 'line' in v ? 'line' : 'slot'
  return (
    <div className="inkBlock">
      <div className="inkPair">
        <Select
          label={label + '单位'}
          value={mode}
          options={[
            ['frame', '按帧'],
            ['beat', '按拍'],
            ['slot', '按拍格'],
            ['line', '按句字'],
          ]}
          onChange={(s) => {
            if (s === 'frame') return change(time)
            if (!grid) {
              notify('请先在「逐拍表」中导入拍点')
              return
            }
            const pos = clockAt(scene ?? p, sample ?? time)
            if (s === 'line') {
              if (!grid.lines.length) return notify('逐拍表没有句子，请先添加句子')
              change({ line: grid.lines[0].id, char: 1 })
            } else if (s === 'beat') change({ beat: Math.round(pos.beat ?? 0) })
            else change({ slot: Math.round(pos.slot ?? 0) })
          }}
        />
        {typeof v === 'number' ? (
          <Num
            label={label}
            value={v}
            min={0}
            max={(scene ?? p).frames - (boundary ? 0 : 0.000001)}
            suffix="F"
            onChange={change}
          />
        ) : 'beat' in v ? (
          <Num
            label={label === '落点时间' ? '第几拍' : label + '拍号'}
            value={v.beat}
            onChange={(beat) => change({ ...v, beat })}
          />
        ) : 'slot' in v ? (
          <Num
            label={label === '落点时间' ? '第几格' : label + '拍格'}
            value={v.slot}
            onChange={(slot) => change({ ...v, slot })}
          />
        ) : (
          <Select
            label="第几句"
            options={(grid?.lines ?? []).map((l) => [
              String(l.id),
              String(l.id) + ' · ' + (Array.isArray(l.m) ? l.m.join('') : (l.m ?? '')),
            ])}
            value={String(v.line)}
            onChange={(line) => change({ ...v, line, char: 1 })}
          />
        )}
      </div>
      {typeof v !== 'number' && (
        <div className="pair">
          {'line' in v && (
            <Num
              label="第几个字"
              value={v.char}
              min={1}
              integer
              suffix="字"
              onChange={(char) => change({ ...v, char })}
            />
          )}
          <Num
            label={label + '偏移'}
            value={v.offset ?? 0}
            prefix="偏移"
            suffix="F"
            onChange={(offset) => change({ ...v, offset })}
          />
        </div>
      )}
    </div>
  )
}
export function CueRange({
  from,
  to,
  begin,
  end,
  title,
  startLabel,
}: {
  from: Moment
  to: Moment
  begin: (v: Moment) => void
  end: (v: Moment) => void
  title: string
  startLabel?: string
}) {
  const { p } = useDesk()
  const first = startLabel ?? title + '开始帧'
  const last = title + '结束帧'
  if (!score(p) && typeof from === 'number' && typeof to === 'number')
    return (
      <div className="pair">
        <Num label={first} prefix="起" value={from} min={0} max={p.frames - 1} onChange={begin} />
        <Num label={last} prefix="止" value={to} min={0.001} max={p.frames} onChange={end} />
      </div>
    )
  return (
    <div className="inkBlock">
      <small>{title}开始</small>
      <When label={first} value={from} change={begin} />
      <small>{title}结束 · 不含</small>
      <When label={last} value={to} change={end} boundary />
    </div>
  )
}
export function anchorNames(p: Project, l?: Layer, time = 0) {
  if (!l) return []
  const info = l.live
  const list = [...Object.keys(info?.points ?? {}), ...Object.keys(l.cells[0]?.points ?? {})]
  if (info?.cord) {
    list.push('起点', '中点', '尾端')
    if (info.cord.break) list.push('断口A', '断口B')
    if (info.cord.wrap) list.push('入线', '出线')
  }
  for (const c of info?.cards ?? [])
    list.push(...Object.keys(p.production?.flat?.drawings.find((d) => d.id === c.art)?.points ?? {}))
  if (info?.program?.enabled) {
    const current = evaluate(p, time).p.layers.find((a) => a.id === l.id)
    if (current) list.push(...(partFrames.get(current)?.points.keys() ?? []))
  }
  return [...new Set(list)]
}
export function RefChoice({
  label,
  value: v,
  change,
  exclude,
}: {
  label: string
  value?: Contact
  change: (v: Contact) => void
  exclude?: string
}) {
  const { p, time } = useDesk()
  const layer = p.layers.find((a) => a.id === v?.layer)
  const keys = anchorNames(p, layer, time)
  if (v?.point && !keys.includes(v.point)) keys.push(v.point)
  return (
    <div className="inkPair">
      <Select
        label={label + '图层'}
        value={layer?.id ?? ''}
        options={[
          ['', '选择图层'],
          ...p.layers
            .filter(
              (l) =>
                l.id !== exclude &&
                !!(
                  l.live?.cards ||
                  l.live?.points ||
                  l.live?.program ||
                  l.live?.cord ||
                  l.cells.some((c) => c.points)
                ),
            )
            .map((l) => [l.id, l.name] as const),
        ]}
        onChange={(layer) =>
          change({
            layer,
            point:
              anchorNames(
                p,
                p.layers.find((a) => a.id === layer),
                time,
              )[0] ?? '',
          })
        }
      />
      <Select
        label={label + '接点'}
        value={v?.point ?? ''}
        options={[['', '选择接点'], ...keys.map((k) => [k, k] as const)]}
        onChange={(point) => change({ layer: v?.layer ?? '', point })}
      />
    </div>
  )
}
export function ScopeChoice() {
  const { p, show, scope } = useDesk()
  if (!p.production?.shots.length) return <span className="pEllipsis">{p.action?.name ?? '当前动作'}</span>
  return (
    <Select
      label="预览范围"
      value={scope.film ? '@film' : (scope.shot ?? '')}
      options={[
        ['', '当前动作'],
        ['@film', '整片'],
        ...p.production.shots.map((s, i) => [s.id, i + 1 + ' · ' + s.name] as const),
      ]}
      onChange={(v) => show(!v ? {} : v === '@film' ? { film: true } : { shot: v })}
    />
  )
}
export function LoadText({
  label,
  accept,
  read,
}: {
  label: string
  accept: string
  read: (text: string, name: string) => unknown
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <Btn className="secondary" onClick={() => ref.current?.click()}>
        <Upload />
        {label}
      </Btn>
      <input
        type="file"
        aria-label={label + '文件'}
        hidden
        ref={ref}
        accept={accept}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f)
            void f
              .text()
              .then((t) => read(t, f.name))
              .catch(problem)
        }}
      />
    </>
  )
}
export function marker(
  c: CanvasRenderingContext2D,
  m: number,
  x: number,
  y: number,
  label: string,
  color = '#80f0c1',
) {
  c.save()
  c.translate(x, y)
  c.scale(m, m)
  c.beginPath()
  c.arc(0, 0, 5, 0, 2 * Math.PI)
  c.fillStyle = color
  c.strokeStyle = '#121824'
  c.lineWidth = 2
  c.fill()
  c.stroke()
  if (label) {
    c.font = '12px "Microsoft YaHei UI",sans-serif'
    const a = c.getTransform()
    const w = Math.min(c.measureText(label).width, Math.max(18, c.canvas.width / Math.abs(a.a) - 24))
    const left = a.e / Math.abs(a.a),
      right = (c.canvas.width - a.e) / Math.abs(a.a)
    const dx = right >= w + 24 ? 9 : Math.max(4 - left, -w - 21)
    const dy = Math.max(13 - a.f / Math.abs(a.d), Math.min(0, (c.canvas.height - a.f) / Math.abs(a.d) - 13))
    c.fillStyle = '#111722ea'
    c.fillRect(dx, dy - 11, w + 12, 22)
    c.fillStyle = color
    c.fillText(label, dx + 6, dy + 4, w)
  }
  c.restore()
}
export function callouts(
  c: CanvasRenderingContext2D,
  m: number,
  values: { x: number; y: number; name: string }[],
  accent = '',
) {
  const a = c.getTransform()
  const width = c.canvas.width / a.a,
    height = c.canvas.height / a.d,
    x0 = -a.e / a.a,
    y0 = -a.f / a.d
  const safe = values
    .filter((p) => p.x >= x0 && p.x <= x0 + width && p.y >= y0 && p.y <= y0 + height)
    .sort((a, b) => a.y - b.y)
  if (!safe.length) return
  c.save()
  c.translate(x0, y0)
  c.scale(m, m)
  const w = width / m,
    h = height / m
  const sides = [safe.filter((p) => (p.x - x0) / m < w * 0.5), safe.filter((p) => (p.x - x0) / m >= w * 0.5)]
  c.font = '12px "Microsoft YaHei UI",sans-serif'
  for (const [side, items] of sides.entries()) {
    if (!items.length) continue
    const space = 23
    const length = Math.min(w * 0.34, Math.max(...items.map((q) => c.measureText(q.name).width)) + 13)
    const x = side ? w - 10 - length : 10,
      edge = side ? x : x + length
    let top = 13
    for (const [i, q] of items.entries()) {
      const px = (q.x - x0) / m,
        py = (q.y - y0) / m
      const y = Math.min(h - 12 - (items.length - 1 - i) * space, Math.max(top, py))
      const color = accent === q.name ? '#ffad8f' : '#9af5d4'
      if (y > 10) {
        c.beginPath()
        c.moveTo(px, py)
        c.lineTo(edge + (px - edge) * 0.23, y)
        c.lineTo(edge, y)
        c.strokeStyle = '#09161cd0'
        c.lineWidth = 2
        c.stroke()
        c.strokeStyle = color
        c.lineWidth = 0.85
        c.stroke()
        c.fillStyle = '#141823ea'
        c.beginPath()
        c.roundRect(x, y - 10, length, 20, 4)
        c.fill()
        c.fillStyle = color
        c.fillText(q.name, x + 6, y + 4, length - 12)
      }
      c.beginPath()
      c.arc(px, py, 3.8, 0, Math.PI * 2)
      c.fillStyle = color
      c.fill()
      c.strokeStyle = '#131527'
      c.lineWidth = 1.6
      c.stroke()
      top = y + space
    }
  }
  c.restore()
}
export function contacts(p: Project, time: number, refs: (Contact | undefined)[]): Guide {
  return (c, m) => {
    const { p: q, t } = evaluate(p, time)
    for (const ref of refs) {
      const l = ref && q.layers.find((l) => l.id === ref.layer)
      const a = ref && l && partFrames.get(l)?.points.get(ref.point)
      if (a && l) {
        const v = point(transform(l, q, t), a.local.x, a.local.y)
        marker(c, m, v.x, v.y, a.name)
      }
    }
  }
}
export function Fold({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open}>
      <summary>{title}</summary>
      <div className="inkBlock">{children}</div>
    </details>
  )
}
export function parseList(value: string) {
  if (!value.trim()) return []
  const list = value
    .trim()
    .split(/[,\s，、]+/)
    .map(Number)
  if (!list.every(Number.isFinite)) throw Error('请用逗号或空格分隔数值')
  return list
}
export function safe(fn: () => void) {
  try {
    fn()
  } catch (e) {
    problem(e)
  }
}
export const lines = (input: string) =>
  input
    .split(/[\r\n;；]+/)
    .map((v) => v.trim())
    .filter(Boolean)
export function sourceKey(p: Project, id: string) {
  return [get().documentId, clipID(p), id].join('/')
}
export function SourceLayer({
  label,
  layer,
  change,
}: {
  label: string
  layer?: Layer
  change: (id: string) => void
}) {
  const { p } = useDesk()
  return <LayerChoice p={p} label={label} selected={layer?.id ?? ''} onChange={change} none="选择图层" />
}
