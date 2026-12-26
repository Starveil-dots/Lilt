import { resolveMixer } from '../../core/production/mixer'
import { useRef, useState, useMemo, useEffect } from 'react'
import {
  Bone as BoneIcon,
  Diamond,
  Link2,
  Trash2,
  Magnet,
  Plus,
  Grid3X3,
  Wind,
  Unlink2,
  LockKeyhole,
} from 'lucide-react'
import { type Point, type Project, fmt, near } from '../../core/model'
import { type Bone, type Rig, type Mesh } from '../../core/production/data'
import { type RigCommand, rigOf, solve } from '../../core/production/rig'
import { type MeshEdit, gridAt } from '../../core/production/rigmesh'
import { execute } from '../../core/production/edit'
import { value, transform, point, vector, inverse, mul, identity, type Matrix } from '../../core/motion'
import { evaluate } from '../../core/production/evaluate'
import { notify, problem } from '../../studio'
import { dispatch } from '../../production'
import { Layout, Section, Field, useDesk, LayerChoice, type Gesture, type Guide } from './Workspace'
import { Btn, Num, Select, Color } from '../parts'
const empty: Rig = { bones: [], bindings: [], meshes: [], seams: [] }
function ancestors(r: Rig, b: Bone) {
  const seq = [b.id]
  let parent = b.parent
  while (parent) {
    seq.unshift(parent)
    parent = r.bones.find((v) => v.id === parent)?.parent
  }
  return seq
}
function Springs({ rig, bone }: { rig: Rig; bone: Bone }) {
  const { p, time } = useDesk()
  const f = bone.follow
  const chain = ancestors(rig, bone)
  const [wind, blow] = useState(f?.wind ?? 180),
    [gravity, pull] = useState(f?.gravity ?? 530),
    [drag, resist] = useState((f?.drag ?? 0.24) * 100)
  const [amount, stiff] = useState((f?.stiffness ?? 0.26) * 100),
    [step, rate] = useState(f?.step ?? 2),
    [start, begin] = useState(f?.from ?? 0),
    [end, finish] = useState(f?.to ?? p.frames)
  const [preRoll, prerun] = useState(f?.preRoll ?? 0),
    [maxSpeed, limit] = useState(f?.maxSpeed ?? 1440)
  const [anchor, choose] = useState(f?.root ?? chain[0])
  const ids = chain.slice(Math.max(0, chain.indexOf(anchor)))
  return (
    <Section title="跟随与烘焙" actions={<Wind />}>
      <Field title="从骨到末端">
        <Select
          label="跟随链起点"
          value={ids[0]}
          onChange={choose}
          options={chain.map((id) => [id, rig.bones.find((b) => b.id === id)!.name])}
        />
      </Field>
      <small>
        沿 {ids.length} 根骨骼至「{bone.name}」，单独记录跟随轨，保留手调旋转。
      </small>
      <div className="pair">
        <Num prefix="重力" label="重力" value={gravity} onChange={pull} step={10} />
        <Num prefix="风力" label="风力" value={wind} onChange={blow} step={10} />
        <Num prefix="阻力" label="阻力" value={drag} onChange={resist} min={0} max={100} suffix="%" />
        <Num prefix="回弹" label="回弹" value={amount} onChange={stiff} min={0} max={100} suffix="%" />
        <Num prefix="起" label="烘焙起帧" value={start} onChange={begin} integer min={0} max={p.frames - 1} />
        <Num prefix="止" label="烘焙结束帧" value={end} onChange={finish} integer min={1} max={p.frames} />
      </div>
      <div className="pair">
        <Num label="跟随预跑" prefix="预跑" suffix="帧" value={preRoll} integer min={0} onChange={prerun} />
        <Num label="跟随最大角速度" prefix="限速" suffix="°/s" value={maxSpeed} min={1} onChange={limit} />
      </div>
      {f && (
        <>
          <Field title="跟随偏移">
            <Num
              label="跟随偏移"
              suffix="°"
              value={value(f.offset, time, { frames: p.frames, loop: false })}
              onChange={(offset) => dispatch({ op: 'dynamics', bones: [bone.id], offset, frame: time })}
            />
          </Field>
          <div className="pair">
            <Btn onClick={() => dispatch({ op: 'dynamics', bones: ids, enabled: !f.enabled })}>
              {f.enabled ? '停用跟随' : '启用跟随'}
            </Btn>
            <Btn onClick={() => dispatch({ op: 'dynamics', bones: ids, remove: true })}>移除跟随轨</Btn>
          </div>
        </>
      )}
      <Field title="每隔">
        <Num label="烘焙步长" value={step} min={1} integer suffix="帧" onChange={rate} />
      </Field>
      <Btn
        className="primary"
        onClick={() => {
          const q = dispatch({
            op: 'dynamics',
            bones: ids,
            preRoll,
            maxSpeed,
            wind,
            gravity,
            drag: drag / 100,
            stiffness: amount / 100,
            step,
            from: start,
            to: end,
          })
          if (q) notify('已烘焙 ' + q.results[0] + ' 个跟随偏移键')
        }}
      >
        烘焙跟随为关键帧
      </Btn>
    </Section>
  )
}
function Joint({ bone, rig }: { bone: Bone; rig: Rig }) {
  const { p } = useDesk()
  const old = rig.seams.find((j) => j.bone === bone.id)
  const [radius, setRadius] = useState(old?.radius ?? Math.max(3, Math.round(p.height / 28))),
    [width, line] = useState(old?.width ?? 3)
  const [fill, paint] = useState(old?.fill ?? '#ffc46f'),
    [stroke, border] = useState(old?.stroke ?? '#16151c')
  const [first, a] = useState(
    old?.layers[0] ?? rig.bindings.find((b) => b.bone === bone.parent)?.layer ?? p.layers[0].id,
  )
  const [last, b] = useState(
    old?.layers[1] ?? rig.bindings.find((b) => b.bone === bone.id)?.layer ?? p.layers.at(-1)!.id,
  )
  return (
    <Section title="连续关节轮廓">
      <LayerChoice label="上段部件" p={p} selected={first} onChange={a} />
      <LayerChoice label="下段部件" p={p} selected={last} onChange={b} />
      <div className="row">
        <Color label="关节填色" color={fill} onChange={paint} />
        <Num prefix="半径" label="关节半径" min={0.1} value={radius} onChange={setRadius} />
        <Color label="关节描边色" color={stroke} onChange={border} />
        <Num prefix="线宽" label="关节线宽" min={0.1} value={width} onChange={line} />
      </div>
      <small>用当前骨骼的起点接合两块矢量填色，合并外轮廓。</small>
      <div className="row">
        <Btn
          className="secondary"
          disabled={first === last}
          onClick={() =>
            dispatch({
              op: 'joint',
              id: old?.id,
              bone: bone.id,
              layers: [first, last],
              radius,
              fill,
              stroke,
              width,
            })
          }
        >
          接合两段
        </Btn>
        {old && <Btn onClick={() => dispatch({ op: 'joint', id: old.id, remove: true })}>移除接合</Btn>}
      </div>
    </Section>
  )
}
function MeshControls({
  rig,
  m,
  idx,
  select,
}: {
  rig: Rig
  m?: Mesh
  idx: number
  select: (i: number) => void
}) {
  const { p, active, pick, time } = useDesk()
  const [cols, x] = useState(4),
    [rows, y] = useState(4),
    [auto, weight] = useState(true)
  const [ref, which] = useState(rig.bones[0]?.id ?? '')
  const id = rig.bones.some((b) => b.id === ref) ? ref : rig.bones[0]?.id
  const v = m?.vertices[idx]
  const submit = (data: Partial<Extract<MeshEdit, { op: 'vertex' }>>) =>
    dispatch({ op: 'vertex', layer: active, index: idx, ...data })
  const vx = v ? value(v.x, time, p) : 0,
    vy = v ? value(v.y, time, p) : 0
  const reset = (remove: boolean) => {
    const res = dispatch({
      op: 'mesh',
      layer: active,
      rows,
      cols,
      reset: true,
      remove,
      bones: auto ? rig.bones.map((b) => b.id) : [],
    })
    if (res) select(0)
  }
  return (
    <>
      <Section title="变形网格" actions={<Grid3X3 />}>
        <LayerChoice
          p={p}
          selected={active}
          onChange={(id) => {
            pick(id)
            select(0)
          }}
          label="蒙皮图层"
        />
        {!m ? (
          <>
            <div className="pair">
              <Num label="网格列数" prefix="列" min={1} integer value={cols} onChange={x} />
              <Num label="网格行数" prefix="行" min={1} integer value={rows} onChange={y} />
            </div>
            {!!rig.bones.length && (
              <label className="check">
                <input type="checkbox" checked={auto} onChange={(e) => weight(e.target.checked)} />
                按距骨骼远近分配初始权重
              </label>
            )}
            <Btn className="primary" onClick={() => reset(false)}>
              建立蒙皮网格
            </Btn>
            <small>使用网格后，这一层改用顶点权重而非刚性绑定。选中顶点可手调权重。</small>
          </>
        ) : (
          <div className="row split">
            <span>
              {m.cols} × {m.rows} · {m.vertices.length} 个点
            </span>
            <Btn className="danger" onClick={() => reset(true)}>
              移除网格
            </Btn>
          </div>
        )}
      </Section>
      {m && v && (
        <Section title="顶点权重">
          <Field title="点编号">
            <Num label="顶点编号" min={0} max={m.vertices.length - 1} integer value={idx} onChange={select} />
          </Field>
          <div className="pair">
            <Num
              label="顶点 X 偏移"
              prefix="X"
              value={vx}
              onChange={(n) => submit({ offset: [n, vy], frame: time })}
            />
            <Num
              label="顶点 Y 偏移"
              prefix="Y"
              value={vy}
              onChange={(n) => submit({ offset: [vx, n], frame: time })}
            />
          </div>
          {id && (
            <>
              <Select
                label="权重骨骼"
                value={id}
                onChange={which}
                options={rig.bones.map((b) => [b.id, b.name])}
              />
              <Field title="影响程度">
                <Num
                  label="顶点骨骼权重"
                  min={0}
                  max={100}
                  suffix="%"
                  value={(v.weights[id] ?? 0) * 100}
                  onChange={(percent) => {
                    const w = percent / 100,
                      rest = Object.entries(v.weights).filter(([other]) => other !== id)
                    const sum = rest.reduce((a, [, b]) => a + b, 0),
                      ratio = sum > 1 - w ? (1 - w) / sum : 1
                    submit({
                      weights: { ...Object.fromEntries(rest.map(([bone, x]) => [bone, x * ratio])), [id]: w },
                    })
                  }}
                />
              </Field>
              {Object.entries(v.weights).map(([bone, w]) => (
                <small key={bone}>
                  {rig.bones.find((a) => a.id === bone)?.name} · {fmt(w * 100, 2)}%
                </small>
              ))}
            </>
          )}
          <Btn onClick={() => submit({ weights: {} })}>清除这个点的骨骼权重</Btn>
          <Btn onClick={() => submit({ frame: time, deleteKey: true })}>删除此帧顶点键</Btn>
        </Section>
      )}
    </>
  )
}

type Tool = 'add' | 'fk' | 'ik' | 'move' | 'mesh'
export function RigPage() {
  const { p, time, seek, pick, active } = useDesk()
  const rig = rigOf(p) ?? empty
  const [id, select] = useState(rig.bones.at(-1)?.id ?? '')
  const [mode, tool] = useState<Tool>(rig.bones.length ? 'fk' : 'add')
  const [parent, choose] = useState(id),
    [label, name] = useState('')
  const [index, vertex] = useState(0),
    [show, display] = useState(true)
  const [preview, set] = useState<Project>()
  const [line, stretch] = useState<[Point, Point]>()
  const [socket, equip] = useState(false)
  const [ox, x] = useState(0),
    [oy, y] = useState(0)
  const [influence, weight] = useState(100)
  const [side, bend] = useState<'left' | 'right'>('right')
  const [links, chain] = useState(2)
  const [bindAuto, auto] = useState(false)
  const [keyMode, key] = useState(true)
  const source = preview ?? p
  const bones = rigOf(source) ?? empty
  const scene = useMemo(
    () => (source.production ? { ...source, production: { ...source.production, cameras: {} } } : source),
    [source],
  )
  const poses = useMemo(() => solve(resolveMixer(scene, [], time, bones)!, scene, time), [bones, scene, time])
  const frameView = useMemo(() => evaluate(scene, time), [scene, time])
  const layerTransform = (id?: string) => {
    const l = frameView.p.layers.find((a) => a.id === id)
    return l ? transform(l, frameView.p, frameView.t) : identity
  }
  const parentMatrix = (id: string) => {
    const link = scene.production?.links?.find((l) => Object.values(l.bones ?? {}).includes(id))
    const binding = bones.bindings.find((a) => a.bone === id && a.root)
    return layerTransform(binding?.root ?? link?.id)
  }
  const handles = new Map(
    [...poses].map(([id, j]) => {
      const m = parentMatrix(id),
        toScene = ({ x, y }: Point) => point(m, x, y)
      return [id, { ...j, head: toScene(j.head), tail: toScene(j.tail), target: j.target && toScene(j.target) }]
    }),
  )
  const bone = rig.bones.find((b) => b.id === id) ?? rig.bones.at(-1)
  const head = bone ? poses.get(bone.id) : undefined
  const attach = rig.bindings.find((a) => a.layer === active)
  const mesh = bones.meshes.find((m) => m.layer === active)
  const grid = useMemo(() => (mesh ? gridAt(mesh, poses, scene, time) : undefined), [mesh, poses, scene, time])
  const gridMatrix = layerTransform(active)
  const nodes = grid?.dst.map((pt) => point(gridMatrix, pt.x, pt.y))
  const ix = mesh && index < mesh.vertices.length ? index : 0
  useEffect(() => {
    if (bone?.ik) {
      chain(bone.ik.chain)
      bend(bone.ik.bend === 1 ? 'right' : 'left')
    }
  }, [bone?.id, bone?.ik])
  useEffect(() => {
    equip(attach?.mode === 'socket')
    x(attach?.offset[0] ?? 0)
    y(attach?.offset[1] ?? 0)
    weight((attach?.weight ?? 1) * 100)
  }, [attach, active])
  const frame = keyMode ? time : undefined
  const drag = useRef<
    | {
        id: string
        root: Point
        angle: number
        dx: number
        dy: number
        i: number
        startAngle: number
        local: Matrix
        parentAngle: number
      }
    | undefined
  >(undefined)
  const commit = (op: RigCommand | MeshEdit, phase: string) => {
    if (phase === 'end') {
      set(undefined)
      dispatch(op)
    } else if (phase === 'move') {
      try {
        set(execute(p, op).p)
      } catch (e) {
        drag.current = undefined
        set(undefined)
        problem(e)
      }
    }
  }
  function fk(part: Partial<Extract<RigCommand, { op: 'bone' }>>) {
    if (bone) dispatch({ op: 'bone', id: bone.id, ...part })
  }
  const gesture: Gesture = (a, b, phase) => {
    if (phase === 'cancel') {
      drag.current = undefined
      stretch(undefined)
      set(undefined)
      return
    }
    if (mode === 'add') {
      const q = handles.get(parent)?.tail ?? a
      if (phase === 'end') {
        stretch(undefined)
        if (Math.hypot(q.x - b.x, q.y - b.y) < 2) return
        const joint = poses.get(parent)
        const local = joint ? inverse(mul(parentMatrix(parent), joint.m)) : identity
        const tail = point(local, b.x, b.y)
        const r = dispatch({
          op: 'bone',
          name: label.trim() || undefined,
          parent: joint ? parent : undefined,
          head: joint ? undefined : [q.x, q.y],
          tail: [tail.x, tail.y],
        })
        if (r) {
          const next = String(r.results[0])
          select(next)
          choose(next)
          name('')
          if (bindAuto) dispatch({ op: 'attach', layers: [active], bone: next })
        }
      } else stretch([q, b])
      return
    }
    if (phase === 'start') {
      if (mode === 'mesh') {
        if (!mesh || !nodes) return
        let closest = 0,
          dist = Infinity
        nodes.forEach((pt, i) => {
          const d = Math.hypot(pt.x - a.x, pt.y - a.y)
          if (d < dist) {
            closest = i
            dist = d
          }
        })
        vertex(closest)
        const v = mesh.vertices[closest]
        drag.current = {
          id: active,
          i: closest,
          root: a,
          angle: 0,
          startAngle: 0,
          local: inverse(gridMatrix),
          parentAngle: 0,
          dx: value(v.x, time, p),
          dy: value(v.y, time, p),
        }
        return
      }
      if (!bone) return
      let target = bone,
        dist = 0.035 * Math.min(p.width, p.height)
      for (const b of rig.bones) {
        const tip = handles.get(b.id)!.tail,
          d = Math.hypot(tip.x - a.x, tip.y - a.y)
        if (d < dist) {
          target = b
          dist = d
        }
      }
      select(target.id)
      const q = poses.get(target.id)!,
        local = inverse(parentMatrix(target.id))
      const origin = point(local, a.x, a.y)
      const parentAngle = target.parent ? ((poses.get(target.parent)?.delta ?? 0) * Math.PI) / 180 : 0
      drag.current = {
        id: target.id,
        i: 0,
        root: q.head,
        angle: q.angle,
        local,
        parentAngle,
        dx: value(target.x, time, p),
        dy: value(target.y, time, p),
        startAngle: Math.atan2(origin.y - q.head.y, origin.x - q.head.x),
      }
      return
    }
    const d = drag.current
    if (!d) return
    if (phase === 'end') drag.current = undefined
    if (mode !== 'ik' && Math.hypot(b.x - a.x, b.y - a.y) < 0.25) {
      set(undefined)
      return
    }
    const pt = point(d.local, b.x, b.y)
    const change = vector(d.local, b.x - a.x, b.y - a.y)
    if (mode === 'mesh')
      commit(
        { op: 'vertex', layer: active, index: d.i, frame, offset: [d.dx + change.x, d.dy + change.y] },
        phase,
      )
    else if (mode === 'ik')
      commit(
        { op: 'ik', bone: d.id, chain: links, target: [pt.x, pt.y], bend: side, frame, enabled: true },
        phase,
      )
    else if (mode === 'move') {
      const co = Math.cos(d.parentAngle),
        si = Math.sin(d.parentAngle)
      commit(
        {
          op: 'bone',
          id: d.id,
          x: d.dx + change.x * co + change.y * si,
          y: d.dy + change.y * co - change.x * si,
          frame,
        },
        phase,
      )
    } else {
      const delta = Math.atan2(pt.y - d.root.y, pt.x - d.root.x) - d.startAngle
      commit(
        {
          op: 'bone',
          id: d.id,
          rotation: d.angle + (Math.atan2(Math.sin(delta), Math.cos(delta)) * 180) / Math.PI,
          frame,
        },
        phase,
      )
    }
  }
  const guide: Guide = (c, k) => {
    const path = (a: Point, b: Point, color: string, width: number) => {
      c.beginPath()
      c.moveTo(a.x, a.y)
      c.lineTo(b.x, b.y)
      c.strokeStyle = color
      c.lineWidth = width * k
      c.stroke()
    }
    const dot = (pt: Point, color: string, r: number) => {
      c.beginPath()
      c.arc(pt.x, pt.y, r * k, 0, 2 * Math.PI)
      c.fillStyle = color
      c.fill()
      c.strokeStyle = '#101a24'
      c.lineWidth = 1.4 * k
      c.stroke()
    }
    if (mode === 'mesh' && grid && nodes) {
      nodes.forEach((q, i) => {
        if (i % (grid.cols + 1)) path(nodes[i - 1], q, '#88fff1', 1.1)
        if (i > grid.cols) path(nodes[i - grid.cols - 1], q, '#88fff1', 1.1)
      })
      nodes.forEach((q, i) => dot(q, i === ix ? '#ffac67' : '#d0fff9', i === ix ? 6 : 3))
      return
    }
    for (const [ref, q] of handles) {
      const active = ref === bone?.id,
        color = active ? '#ffbd76' : '#8effd3'
      path(q.head, q.tail, '#13202fcc', active ? 7 : 5)
      path(q.head, q.tail, color, active ? 3.5 : 2)
      dot(q.head, color, 5)
      dot(q.tail, '#faf9f1', 4)
      if (q.target) {
        path(q.tail, q.target, '#f5ac7d', 1)
        c.strokeStyle = '#ff966f'
        c.lineWidth = 2 * k
        c.strokeRect(q.target.x - 7 * k, q.target.y - 7 * k, 14 * k, 14 * k)
      }
      const mid = { x: (q.head.x + q.tail.x) / 2 + 6 * k, y: (q.head.y + q.tail.y) / 2 - 7 * k }
      c.font = 11 * k + 'px "Microsoft YaHei"'
      const title = bones.bones.find((b) => b.id === ref)!.name
      c.strokeStyle = '#101a24'
      c.lineWidth = 3 * k
      c.strokeText(title, mid.x, mid.y)
      c.fillStyle = color
      c.fillText(title, mid.x, mid.y)
    }
    if (line) {
      path(...line, '#b9abff', 2)
      dot(line[1], '#fff', 5)
    }
  }
  const opts = rig.bones.map((b) => [b.id, b.name] as const)
  const keys = bone
    ? [
        ...new Set(
          [
            bone.rotation,
            bone.x,
            bone.y,
            bone.length,
            ...(bone.follow ? [bone.follow.offset] : []),
            ...(bone.ik ? [bone.ik.x, bone.ik.y] : []),
          ].flatMap((tr) => tr.keys.map((k) => k.t)),
        ),
      ].sort((a, b) => a - b)
    : []
  const tips = {
    add: '从根到末端拖动 · 连续拖动可建立骨链',
    fk: '拖动骨端旋转 · 调整角度与关节限制',
    ik: '拖到目标位置 · 可固定手脚',
    move: '拖动平移骨骼根部',
    mesh: '拖动网格顶点 · 右侧调整权重',
  }
  return (
    <Layout
      compact
      showing={show ? scene : undefined}
      guide={show ? guide : undefined}
      gesture={show ? gesture : undefined}
      hint={show ? tips[mode] : undefined}
      header={
        <>
          {(
            [
              ['add', '建骨'],
              ['fk', 'FK 旋转'],
              ['ik', 'IK 目标'],
              ['move', '平移'],
              ['mesh', '网格'],
            ] as [Tool, string][]
          ).map(([v, n]) => (
            <Btn
              key={v}
              onClick={() => {
                tool(v)
                display(true)
              }}
              active={show && mode === v}
            >
              {n}
            </Btn>
          ))}
          <span className="grow" />
          <Btn active={!show} onClick={() => display(!show)}>
            成片
          </Btn>
        </>
      }
      tools={
        <>
          <Section
            title="绑定工具"
            actions={
              <label className="check">
                <input type="checkbox" checked={keyMode} onChange={(e) => key(e.target.checked)} />
                记录帧键
              </label>
            }
          >
            {mode === 'add' ? (
              <>
                <input
                  aria-label="新骨名称"
                  placeholder={'新骨名称 · 骨骼 ' + (rig.bones.length + 1)}
                  value={label}
                  onChange={(e) => name(e.target.value)}
                />
                <Field title="从这里连接">
                  <Select
                    label="新骨父级"
                    options={[['', '独立根骨'], ...opts]}
                    value={parent}
                    onChange={choose}
                  />
                </Field>
                <Btn className="secondary" onClick={() => choose('')}>
                  <Plus />
                  下一根从空白处开始
                </Btn>
                <label className="check">
                  <input type="checkbox" checked={bindAuto} onChange={(e) => auto(e.target.checked)} />
                  建骨同时绑定当前层
                </label>
              </>
            ) : bone ? (
              <Field title="当前骨骼">
                <Select label="当前骨骼" value={bone.id} onChange={select} options={opts} />
              </Field>
            ) : (
              <Btn className="secondary" onClick={() => tool('add')}>
                先拖出一根骨骼
              </Btn>
            )}
          </Section>
          {mode === 'mesh' ? (
            <MeshControls rig={rig} m={mesh} idx={ix} select={vertex} />
          ) : (
            <>
              {bone && head && (
                <Section
                  title={bone.name}
                  actions={
                    <Btn
                      className="trash"
                      icon
                      title="删除骨骼"
                      onClick={() => {
                        if (fkDelete(bone)) choose('')
                      }}
                    >
                      <Trash2 />
                    </Btn>
                  }
                >
                  <input
                    key={bone.id + bone.name}
                    aria-label="骨骼名称"
                    defaultValue={bone.name}
                    onBlur={(e) => {
                      if (e.target.value.trim() && e.target.value !== bone.name) fk({ name: e.target.value })
                    }}
                  />
                  <Field title="父级">
                    <Select
                      label="修改父骨"
                      options={[['', '无'], ...opts.filter(([id]) => id !== bone.id)]}
                      value={bone.parent ?? ''}
                      onChange={(v) => fk({ parent: v || null })}
                    />
                  </Field>
                  <div className="pair">
                    <Num
                      label="骨骼旋转"
                      prefix="旋转"
                      value={value(bone.rotation, time, p)}
                      onChange={(rotation) => fk({ rotation, frame })}
                      suffix="°"
                    />
                    <Num
                      label="骨骼长度"
                      prefix="长度"
                      min={1}
                      value={value(bone.length, time, p)}
                      onChange={(length) => fk({ length, frame })}
                      suffix="%"
                    />
                    <Num
                      label="最小关节角"
                      prefix="最小"
                      value={bone.min}
                      max={bone.max}
                      onChange={(min) => fk({ min })}
                      suffix="°"
                    />
                    <Num
                      label="最大关节角"
                      prefix="最大"
                      min={bone.min}
                      value={bone.max}
                      onChange={(max) => fk({ max })}
                      suffix="°"
                    />
                  </div>
                  <small>
                    实际 {fmt(head.angle, 2)}°　末端 {fmt(head.tail.x, 2)}, {fmt(head.tail.y, 2)}
                  </small>
                  <details>
                    <summary>精确骨位与位移</summary>
                    <div className="pFields">
                      <div className="pair">
                        <Num
                          label="骨骼位移 X"
                          prefix="移 X"
                          value={value(bone.x, time, p)}
                          onChange={(x) => fk({ x, frame })}
                        />
                        <Num
                          label="骨骼位移 Y"
                          prefix="移 Y"
                          value={value(bone.y, time, p)}
                          onChange={(y) => fk({ y, frame })}
                        />
                        <Num
                          label="骨骼起点 X"
                          prefix="起 X"
                          value={bone.head[0]}
                          onChange={(v) => fk({ head: [v, bone.head[1]] })}
                        />
                        <Num
                          label="骨骼起点 Y"
                          prefix="起 Y"
                          value={bone.head[1]}
                          onChange={(v) => fk({ head: [bone.head[0], v] })}
                        />
                        <Num
                          label="骨骼终点 X"
                          prefix="终 X"
                          value={bone.tail[0]}
                          onChange={(v) => fk({ tail: [v, bone.tail[1]] })}
                        />
                        <Num
                          label="骨骼终点 Y"
                          prefix="终 Y"
                          value={bone.tail[1]}
                          onChange={(v) => fk({ tail: [bone.tail[0], v] })}
                        />
                      </div>
                      <small>起点与终点调整整段动作的静止骨架，位移可记录帧键。</small>
                    </div>
                  </details>
                  {keys.some((t) => near(t, time)) && (
                    <Btn onClick={() => fk({ frame: time, deleteKey: true })}>删除当前 FK 键</Btn>
                  )}
                </Section>
              )}
              {bone && head && (
                <Section title="IK · 固定末端" actions={<Magnet />}>
                  <div className="pair">
                    <Num
                      prefix="链长"
                      label="IK 链长"
                      integer
                      min={1}
                      value={links}
                      onChange={(v) => {
                        chain(v)
                        if (bone.ik) dispatch({ op: 'ik', bone: bone.id, chain: v })
                      }}
                    />
                    <Select
                      label="弯曲方向"
                      value={side}
                      onChange={(v) => {
                        bend(v)
                        if (bone.ik) dispatch({ op: 'ik', bone: bone.id, bend: v })
                      }}
                      options={[
                        ['right', '正向弯曲'],
                        ['left', '反向弯曲'],
                      ]}
                    />
                  </div>
                  <div className="pair">
                    <Btn
                      className="secondary"
                      onClick={() => {
                        tool('ik')
                        dispatch({
                          op: 'ik',
                          bone: bone.id,
                          chain: links,
                          bend: side,
                          target: [head.tail.x, head.tail.y],
                          enabled: true,
                        })
                      }}
                    >
                      <LockKeyhole />
                      钉住手脚
                    </Btn>
                    <Btn
                      className="secondary"
                      disabled={!bone.ik}
                      onClick={() => dispatch({ op: 'ik', bone: bone.id, enabled: !bone.ik?.enabled })}
                    >
                      {bone.ik?.enabled ? '关闭 IK' : '开启 IK'}
                    </Btn>
                  </div>
                  {bone.ik && (
                    <>
                      <div className="pair">
                        <Num
                          label="IK 目标 X"
                          prefix="X"
                          value={value(bone.ik.x, time, p)}
                          onChange={(n) =>
                            dispatch({
                              op: 'ik',
                              bone: bone.id,
                              frame,
                              target: [n, value(bone.ik!.y, time, p)],
                            })
                          }
                        />
                        <Num
                          label="IK 目标 Y"
                          prefix="Y"
                          value={value(bone.ik.y, time, p)}
                          onChange={(n) =>
                            dispatch({
                              op: 'ik',
                              bone: bone.id,
                              frame,
                              target: [value(bone.ik!.x, time, p), n],
                            })
                          }
                        />
                      </div>
                      <Field title="目标影响">
                        <Num
                          label="IK 影响"
                          min={0}
                          max={100}
                          value={bone.ik.weight * 100}
                          suffix="%"
                          onChange={(v) => dispatch({ op: 'ik', bone: bone.id, weight: v / 100 })}
                        />
                      </Field>
                      <Btn onClick={() => dispatch({ op: 'ik', bone: bone.id, deleteKey: true, frame: time })}>
                        删除当前 IK 键
                      </Btn>
                    </>
                  )}
                </Section>
              )}
              <Section title="图层与道具" actions={<Link2 />}>
                <LayerChoice p={p} selected={active} label="要绑定的部件" onChange={pick} />
                <label className="check">
                  <input type="checkbox" checked={socket} onChange={(e) => equip(e.target.checked)} />
                  作为道具挂在末端
                </label>
                {socket && (
                  <div className="pair">
                    <Num label="挂点偏移 X" prefix="X" value={ox} onChange={x} />
                    <Num label="挂点偏移 Y" prefix="Y" value={oy} onChange={y} />
                  </div>
                )}
                <Field title="骨骼权重">
                  <Num label="绑定权重" min={0} max={100} value={influence} suffix="%" onChange={weight} />
                </Field>
                <div className="row">
                  <Btn
                    className="primary"
                    disabled={!bone}
                    onClick={() =>
                      bone &&
                      dispatch({
                        op: 'attach',
                        layers: [active],
                        bone: bone.id,
                        mode: socket ? 'socket' : 'rigid',
                        offset: [ox, oy],
                        weight: influence / 100,
                      })
                    }
                  >
                    绑定当前层
                  </Btn>
                  {attach && (
                    <Btn
                      icon
                      title="解除部件绑定"
                      onClick={() => dispatch({ op: 'attach', layers: [active], bone: null })}
                    >
                      <Unlink2 />
                    </Btn>
                  )}
                </div>
                {attach && (
                  <small>
                    已绑定 · {rig.bones.find((b) => b.id === attach.bone)?.name} ·{' '}
                    {attach.mode === 'socket' ? '挂点' : '部件'}
                  </small>
                )}
              </Section>
              {bone && (
                <Joint
                  bone={bone}
                  rig={rig}
                  key={
                    bone.id +
                    '-' +
                    rig.bindings.length +
                    '-' +
                    (rig.seams.find((j) => j.bone === bone.id)?.id ?? '')
                  }
                />
              )}
              {bone && <Springs bone={bone} rig={rig} key={bone.id} />}
            </>
          )}
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <BoneIcon />
            骨骼层级
          </h2>
          <small>
            {rig.bones.length} 根 · {rig.bindings.length} 个绑定
          </small>
        </div>
        <div className="rigReel">
          {!rig.bones.length && <p className="muted">在画面上拖出第一根骨骼。末端可以接下一根。</p>}
          {rig.bones.map((b) => (
            <button
              key={b.id}
              aria-pressed={b.id === bone?.id}
              onClick={() => {
                select(b.id)
                choose(b.id)
                if (b.ik) {
                  chain(b.ik.chain)
                  bend(b.ik.bend === 1 ? 'right' : 'left')
                }
              }}
            >
              <strong>{b.name}</strong>
              <small>
                {rig.bones.find((q) => q.id === b.parent)?.name ?? '根骨'} → {b.ik?.enabled ? 'IK' : 'FK'} ·{' '}
                {fmt(poses.get(b.id)?.angle ?? 0, 1)}°
              </small>
            </button>
          ))}
        </div>
        <div className="camKeys">
          <Diamond />
          骨骼键
          {keys.map((k) => (
            <Btn key={k} active={near(k, time)} onClick={() => seek(k)}>
              {fmt(k)}
            </Btn>
          ))}
        </div>
      </div>
    </Layout>
  )
}
function fkDelete(b: Bone) {
  return dispatch({ op: 'bone', id: b.id, remove: true })
}
