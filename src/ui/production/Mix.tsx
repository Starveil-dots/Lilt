import { useRef, useState } from 'react'
import {
  Plus,
  Trash2,
  Slice,
  Copy,
  Lock,
  FlipHorizontal2,
  UserRound,
  Link2,
  ChevronUp,
  ChevronDown,
  PencilLine,
} from 'lucide-react'
import { type Layer, type Project, type PoseChannel, poseChannels, labels, fmt, clamp } from '../../core/model'
import { type Strip, type Instance, clipID } from '../../core/production/data'
import { localClips } from '../../core/production/relations'
import { rigOf } from '../../core/production/rig'
import { stripsAt, stripLength } from '../../core/production/mixer'
import { type StudioCommand } from '../../core/production/edit'
import { clipProject, actions } from '../../core/clips'
import { type Dispatch, type SetStateAction } from 'react'
import { useDesk, Field, LayerChecks, LayerChoice, Section, Layout } from './Workspace'
import { Btn, Select, Num } from '../parts'
import { switchClip } from '../../controls'
import { dispatch } from '../../production'
import { notify } from '../../studio'
type M = Record<string, string>
type X = Pick<Layer, 'id' | 'name'>
type Change = Extract<StudioCommand, { op: 'strip' }>

function MatchList({
  available,
  source,
  map,
  set,
  role,
}: {
  available: X[]
  source: X[]
  map: M
  set: (v: M) => void
  role: string
}) {
  const [a, target] = useState(available[0]?.id ?? ''),
    [b, origin] = useState(source[0]?.id ?? '')
  if (!available.length || !source.length) return null
  return (
    <details>
      <summary>
        {role}映射 · {Object.keys(map).length || '自动同名'}
      </summary>
      <div className="pFields">
        <Field title="目标">
          <Select
            label={'接收' + role}
            value={a}
            options={available.map((l) => [l.id, l.name])}
            onChange={target}
          />
        </Field>
        <Field title="来源">
          <Select
            label={'来源' + role}
            value={b}
            options={source.map((l) => [l.id, l.name])}
            onChange={origin}
          />
        </Field>
        <div className="pair">
          <Btn className="secondary" onClick={() => set({ ...map, [a]: b })}>
            <Link2 />
            配对
          </Btn>
          <Btn onClick={() => set({})}>恢复自动</Btn>
        </div>
        {Object.entries(map).map(([x, y]) => (
          <button
            className="mapItem"
            key={x}
            onClick={() => {
              const next = { ...map }
              delete next[x]
              set(next)
            }}
          >
            <span>
              {available.find((l) => l.id === x)?.name} ← {source.find((l) => l.id === y)?.name}
            </span>
            <Trash2 />
          </button>
        ))}
      </div>
    </details>
  )
}
const choices = (m: M) => (Object.keys(m).length ? m : undefined)
function targets(p: Project, actor?: Instance) {
  if (!actor) return {}
  const layers = p.layers.filter((l) => Object.values(actor.layers).includes(l.id)).map((l) => l.id)
  const bones = (rigOf(p)?.bones ?? [])
    .filter((b) => Object.values(actor.bones ?? {}).includes(b.id))
    .map((b) => b.id)
  return { layers, bones }
}
function Poses({ actor }: { actor?: Instance }) {
  const { p, time, active } = useDesk()
  const rig = rigOf(p),
    all = p.production?.poses ?? []
  const [title, name] = useState(''),
    [index, pick] = useState('')
  const [mirror, flip] = useState(false),
    [weight, setWeight] = useState(100)
  const [scope, change] = useState<'full' | 'layer' | 'rig'>('full')
  const [map, pair] = useState<M>({}),
    [bones, skeleton] = useState<M>({})
  const pose = all.find((e) => e.id === index) ?? all[0]
  const role = targets(p, actor)
  const data = {
    frame: time,
    layers: scope === 'full' ? role.layers : scope === 'layer' ? [active] : [],
    bones: scope === 'layer' ? [] : role.bones,
  }
  return (
    <>
      <Section title="姿势库" actions={<UserRound />}>
        <Select
          label="姿势范围"
          value={scope}
          options={[
            ['full', '图层、表情与骨骼'],
            ['layer', '仅当前图层'],
            ['rig', '仅骨骼'],
          ]}
          onChange={change}
        />
        <input
          aria-label="姿势名称"
          placeholder={'第 ' + fmt(time) + ' 帧的姿势'}
          value={title}
          onChange={(e) => name(e.target.value)}
        />
        <Btn
          className="secondary"
          disabled={scope === 'rig' && !rig?.bones.length}
          onClick={() => {
            const res = dispatch({ op: 'pose', name: title.trim() || undefined, ...data })
            if (res) {
              pick(String(res.results[0]))
              name('')
              notify('姿势已保存')
            }
          }}
        >
          <Plus />
          保存当前姿势
        </Btn>
        {pose && (
          <>
            <Select
              label="选择姿势"
              value={pose.id}
              options={all.map((a) => [a.id, a.name])}
              onChange={(id) => {
                pick(id)
                pair({})
                skeleton({})
              }}
            />
            <div className="row">
              <Btn active={mirror} onClick={() => flip(!mirror)}>
                <FlipHorizontal2 />
                左右镜像
              </Btn>
              <Num
                label="姿势强度"
                prefix="混入"
                min={0}
                max={100}
                value={weight}
                onChange={setWeight}
                suffix="%"
              />
            </div>
            <MatchList
              key={'part' + pose.id}
              available={p.layers}
              source={pose.layers}
              map={map}
              set={pair}
              role="部件"
            />
            <MatchList
              key={'rig' + pose.id}
              available={rig?.bones ?? []}
              source={pose.bones}
              map={bones}
              set={skeleton}
              role="骨骼"
            />
            <div className="row split">
              <Btn
                className="primary"
                onClick={() => {
                  const r = dispatch({
                    op: 'applyPose',
                    pose: pose.id,
                    mirror,
                    weight: weight / 100,
                    ...data,
                    map: choices(map),
                    boneMap: choices(bones),
                  })
                  if (r) notify('已匹配 ' + r.results[0] + ' 个部件或骨骼')
                }}
              >
                写入当前帧
              </Btn>
              <Btn
                icon
                title="删除姿势"
                className="trash"
                onClick={() => dispatch({ op: 'pose', id: pose.id, remove: true })}
              >
                <Trash2 />
              </Btn>
            </div>
            <small>同名部件自动匹配。切换角色后也可手工配对；位移按骨长折算。</small>
          </>
        )}
      </Section>
    </>
  )
}
function Controls({ s, p, select }: { s: Strip; p: Project; select: Dispatch<SetStateAction<string>> }) {
  const src = clipProject(p, s.source)
  const all = p.production!.strips!,
    index = all.indexOf(s)
  const prev = all.slice(0, index).findLast((v) => v.clip === s.clip)
  const next = all.slice(index + 1).find((v) => v.clip === s.clip)
  const [cross, fade] = useState(6)
  const update = (v: Partial<Change>) => {
    const r = dispatch({ op: 'strip', id: s.id, extend: true, ...v })
    if (r) {
      const id = r.results[0]
      if (typeof id === 'string') select(id)
    }
  }
  const [use, set] = useState(Object.keys(s.map))
  const [map, pair] = useState<M>(s.map),
    [bm, skeleton] = useState<M>(s.bones)
  return (
    <>
      <Section
        title="片段属性"
        actions={
          <div className="row">
            <Btn
              icon
              title="向下层混合"
              disabled={!prev}
              onClick={() => prev && update({ index: all.indexOf(prev) })}
            >
              <ChevronDown />
            </Btn>
            <Btn
              icon
              title="向上层混合"
              disabled={!next}
              onClick={() => next && update({ index: all.indexOf(next) })}
            >
              <ChevronUp />
            </Btn>
            <Btn icon title="复制动作片段" onClick={() => update({ duplicate: true })}>
              <Copy />
            </Btn>
            <Btn icon title="删除动作片段" className="trash" onClick={() => update({ remove: true })}>
              <Trash2 />
            </Btn>
          </div>
        }
      >
        <input
          aria-label="片段名称"
          key={s.name}
          defaultValue={s.name}
          onBlur={(e) => {
            if (e.target.value.trim() && e.target.value !== s.name) update({ name: e.target.value.trim() })
          }}
        />
        <Field title="动作来源">
          <Select
            label="更换来源动作"
            value={s.source}
            options={actions(p).map((a) => [a.action.id, a.action.name])}
            onChange={(source) => update({ source })}
          />
        </Field>
        <div className="pair">
          <Num prefix="起帧" label="片段起帧" min={0} value={s.at} onChange={(at) => update({ at })} />
          <Num
            prefix="循环"
            label="片段循环次数"
            min={0.01}
            value={s.repeat}
            onChange={(repeat) => update({ repeat })}
          />
          <Num
            prefix="截入"
            label="来源入帧"
            min={0}
            max={s.to - 1}
            value={s.from}
            onChange={(from) => update({ from })}
          />
          <Num
            prefix="截出"
            label="来源出帧"
            min={s.from + 1}
            max={src.frames}
            value={s.to}
            onChange={(to) => update({ to })}
          />
          <Num
            prefix="速度"
            label="动作片段速度"
            step={0.1}
            min={0.01}
            value={s.speed}
            onChange={(speed) => update({ speed })}
            suffix="×"
          />
          <Num
            prefix="幅度"
            label="动作片段幅度"
            min={0}
            value={s.amplitude * 100}
            suffix="%"
            onChange={(n) => update({ amplitude: n / 100 })}
          />
          <Num
            prefix="淡入"
            label="动作过渡帧"
            min={0}
            value={s.fadeIn}
            onChange={(fadeIn) => update({ fadeIn })}
          />
          <Num
            prefix="淡出"
            label="动作淡出帧"
            min={0}
            value={s.fadeOut}
            onChange={(fadeOut) => update({ fadeOut })}
          />
        </div>
        <div className="row split">
          <label className="check">
            <input
              type="checkbox"
              checked={s.reverse}
              onChange={(e) => update({ reverse: e.target.checked })}
            />
            反向播放
          </label>
          <label className="check">
            <input type="checkbox" checked={s.muted} onChange={(e) => update({ muted: e.target.checked })} />
            暂时停用
          </label>
        </div>
        <Field title="混合方式">
          <Select
            label="动作混合方式"
            value={s.blend}
            onChange={(blend) => update({ blend })}
            options={[
              ['replace', '替换'],
              ['add', '叠加偏移'],
            ]}
          />
        </Field>
        {prev && (
          <div className="pair">
            <Num label="交叠帧数" prefix="交叠" min={0.01} suffix="帧" value={cross} onChange={fade} />
            <Btn
              title={'接在「' + prev.name + '」末尾并交叉淡化'}
              className="secondary"
              onClick={() => update({ crossfade: { after: prev.id, frames: cross } })}
            >
              接上前一段
            </Btn>
          </div>
        )}
        <Field title="影响权重">
          <Num
            min={0}
            max={100}
            value={s.influence * 100}
            suffix="%"
            label="动作混合权重"
            onChange={(n) => update({ influence: n / 100 })}
          />
        </Field>
        <Field title="播放内容">
          <Select
            label="播放内容"
            value={s.content}
            onChange={(content) => update({ content })}
            options={[
              ['both', '动作与画格'],
              ['motion', '仅运动'],
              ['cells', '仅画格'],
            ]}
          />
        </Field>
        <details>
          <summary>限定图层和通道</summary>
          <LayerChecks p={p} ids={use} set={set} label="应用动作的图层" />
          <Btn onClick={() => update({ layers: use })}>仅应用勾选部件</Btn>
          <div className="pLayerChecks">
            {poseChannels.map((ch: PoseChannel) => (
              <label key={ch}>
                <input
                  type="checkbox"
                  checked={!s.channels || s.channels.includes(ch)}
                  onChange={(e) => {
                    const old = s.channels ?? [...poseChannels]
                    update({ channels: e.target.checked ? [...old, ch] : old.filter((k) => k !== ch) })
                  }}
                />
                {labels[ch]}
              </label>
            ))}
          </div>
        </details>
        <MatchList available={p.layers} source={src.layers} map={map} set={pair} role="部件" />
        <MatchList
          available={rigOf(p)?.bones ?? []}
          source={rigOf(src)?.bones ?? []}
          map={bm}
          set={skeleton}
          role="骨骼"
        />
        <Btn
          className="secondary"
          onClick={() =>
            update({
              map: choices(map),
              boneMap: choices(bm),
              source: s.source,
              layers: choices(map) ? undefined : p.layers.map((l) => l.id),
              bones: choices(bm) ? undefined : rigOf(p)?.bones.map((b) => b.id),
            })
          }
        >
          应用配对关系
        </Btn>
        {s.clock && <Btn onClick={() => update({ resetClock: true })}>清除摄影表对本段的调时</Btn>}
        <Btn disabled={s.repeat <= 1} onClick={() => update({ split: true })}>
          <Slice />
          拆开每次循环
        </Btn>
        <div className="pair">
          <Btn
            title="为这个片段复制一份独立源动作"
            className="secondary"
            onClick={() => update({ unique: true })}
          >
            <Lock />
            独立副本
          </Btn>
          <Btn className="secondary" onClick={() => switchClip(s.source, s.from)}>
            <PencilLine />
            编辑源动作
          </Btn>
        </div>
        <small>编辑源动作会同步影响引用它的片段。只改某次播放，先拆开循环并建立独立副本。</small>
      </Section>
    </>
  )
}
export function MixPage() {
  const { p, time, seek, active, pick } = useDesk()
  const [id, select] = useState('')
  const [choose, source] = useState(actions(p).find((a) => a.action.id !== clipID(p))?.action.id ?? clipID(p))
  const [lane, name] = useState(''),
    [tab, panel] = useState<'strips' | 'poses'>('strips')
  const [only, limit] = useState(false)
  const roles = p.production?.links?.filter((l) => localClips(l).includes(clipID(p))) ?? []
  const [actorID, focus] = useState(
    roles.find((l) => l.id === active || Object.values(l.layers).includes(active))?.id ?? '',
  )
  const actor = roles.find((v) => v.id === actorID)
  const strips = stripsAt(p)
  const s = strips.find((t) => t.id === id) ?? strips.at(-1)
  const donor = actions(p).find((a) => a.action.id === choose) ?? actions(p)[0]
  const [preview, previewAt] = useState<number>()
  const drag = useRef<{ start: number; at: number } | undefined>(undefined)
  const [scale, zoom] = useState(1)
  return (
    <Layout
      header={
        <>
          <Btn active={tab === 'strips'} onClick={() => panel('strips')}>
            动作片段
          </Btn>
          <Btn active={tab === 'poses'} onClick={() => panel('poses')}>
            姿势库
          </Btn>
          <span className="grow" />
          {!!roles.length && (
            <Select
              label="目标角色"
              value={actor?.id ?? ''}
              options={[['', '全部角色'], ...roles.map((l) => [l.id, l.name] as const)]}
              onChange={(value) => {
                focus(value)
                const actor = roles.find((l) => l.id === value)
                const first = actor && p.layers.find((l) => Object.values(actor.layers).includes(l.id))
                if (first) pick(first.id)
              }}
            />
          )}
          <LayerChoice
            p={p}
            selected={active}
            onChange={(v) => {
              pick(v)
              focus(roles.find((l) => Object.values(l.layers).includes(v))?.id ?? '')
            }}
            label="当前动作部件"
          />
        </>
      }
      tools={
        tab === 'poses' ? (
          <Poses actor={actor} key={actor?.id} />
        ) : (
          <>
            <Section title="添加动作">
              {actor && !only && <small>只作用于「{actor.name}」的部件与骨骼。</small>}
              <Select
                label="要加入的动作"
                options={actions(p).map((a) => [a.action.id, a.action.name])}
                value={donor.action.id}
                onChange={source}
              />
              <input
                aria-label="动作轨名称"
                placeholder="轨道名称，例如：身体、表情"
                value={lane}
                onChange={(e) => name(e.target.value)}
              />
              <label className="check">
                <input type="checkbox" checked={only} onChange={(e) => limit(e.target.checked)} />
                只作用于当前部件
              </label>
              <Btn
                className="primary"
                onClick={() => {
                  const res = dispatch({
                    op: 'strip',
                    source: donor.action.id,
                    at: time,
                    extend: true,
                    lane: lane.trim() || undefined,
                    ...(only ? { layers: [active] } : targets(p, actor)),
                  })
                  if (res) select(String(res.results[0]))
                }}
              >
                <Plus />
                从当前帧加入动作
              </Btn>
            </Section>
            {s && <Controls key={s.id + s.source} p={p} s={s} select={select} />}
          </>
        )
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>动作混合</h2>
          <small>上层优先 · 拖动片段调整起点</small>
          <span className="grow" />
          <Btn onClick={() => zoom(Math.max(1, scale / 2))}>−</Btn>
          <small>{scale}×</small>
          <Btn onClick={() => zoom(Math.min(16, scale * 2))}>＋</Btn>
        </div>
        <div className="stripScroll">
          <div className="stripTrack" style={{ width: 100 * scale + '%' }}>
            <div className="stripNumbers">
              {Array.from({ length: 11 }, (_, i) => (
                <button key={i} onClick={() => seek(Math.round((i * (p.frames - 1)) / 10))}>
                  {fmt((i * p.frames) / 10, 0)}
                </button>
              ))}
            </div>
            {!strips.length && (
              <p className="muted">在右侧加入已有动作。可以叠加不同部件的运动，原动作仍可单独编辑。</p>
            )}
            {strips
              .slice()
              .reverse()
              .map((item) => {
                const duration = stripLength(p, item)
                const at = preview !== undefined && item === s ? preview : item.at
                return (
                  <div key={item.id} className="stripItem">
                    <button
                      onClick={() => {
                        select(item.id)
                        panel('strips')
                      }}
                      aria-pressed={item === s}
                    >
                      {item.lane}
                    </button>
                    <div
                      className="stripBed"
                      onClick={(e) => {
                        if (e.currentTarget === e.target)
                          seek((e.nativeEvent.offsetX * p.frames) / e.currentTarget.clientWidth)
                      }}
                    >
                      <button
                        className={'nlaBlock ' + item.blend + (item.muted ? ' muted' : '')}
                        aria-pressed={s === item}
                        aria-label={item.name + ' 从第 ' + fmt(at) + ' 帧开始'}
                        style={{
                          left: (100 * at) / p.frames + '%',
                          width: (duration / p.frames) * 100 + '%',
                          backgroundSize: 100 / item.repeat + '% 100%',
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return
                          select(item.id)
                          drag.current = { start: e.clientX, at: item.at }
                          e.currentTarget.setPointerCapture(e.pointerId)
                        }}
                        onPointerMove={(e) => {
                          if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
                            previewAt(
                              clamp(
                                Math.round(
                                  drag.current.at +
                                    ((e.clientX - drag.current.start) * p.frames) /
                                      e.currentTarget.parentElement!.clientWidth,
                                ),
                                0,
                                p.frames - 1,
                              ),
                            )
                        }}
                        onPointerUp={() => {
                          panel('strips')
                          if (preview !== undefined && preview !== item.at)
                            dispatch({ op: 'strip', id: item.id, at: preview, extend: true })
                          else seek(item.at)
                        }}
                        onLostPointerCapture={() => {
                          drag.current = undefined
                          previewAt(undefined)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                            e.preventDefault()
                            dispatch({
                              op: 'strip',
                              id: item.id,
                              at: clamp(item.at + (e.key === 'ArrowRight' ? 1 : -1), 0, p.frames - 1),
                              extend: true,
                            })
                          }
                        }}
                      >
                        <i
                          className="fadeIn"
                          style={{ width: Math.min(100, (item.fadeIn / duration) * 100) + '%' }}
                        />
                        <i
                          className="fadeOut"
                          style={{ width: Math.min(100, (item.fadeOut / duration) * 100) + '%' }}
                        />
                        <span>
                          {item.reverse ? '← ' : ''}
                          {item.name}　{fmt(at)} · {fmt(duration, 1)} f
                        </span>
                      </button>
                      <i className="pHead" style={{ left: (time / p.frames) * 100 + '%' }} />
                    </div>
                  </div>
                )
              })}
          </div>
        </div>
      </div>
    </Layout>
  )
}
