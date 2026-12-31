import { useRef, useState } from 'react'
import { Columns2, Copy, Diamond, FileInput, Layers, Plus, Trash2 } from 'lucide-react'
import { type Project, fmt, uid } from '../../core/model'
import { actions, clipProject } from '../../core/clips'
import { Footage } from './Footage'
import { type Panel, type PanelInput, panelReading, rectCorners, type Quad } from '../../core/ink/panel-data'
import { readProjectFile } from '../../core/project-file'
import { readStored } from '../../core/production/references'
import { shotFrame } from '../../core/production/cuts'
import { evaluate } from '../../core/production/evaluate'
import { transform, inverse, point, identity } from '../../core/motion'
import { type StudioCommand } from '../../core/production/edit'
import { dispatch, dispatchAsync } from '../../production'
import { problem } from '../../studio'
import { Btn, Num, Select } from '../parts'
import { Field, LayerChecks, Layout, Section, useDesk, type Guide, type Gesture } from './Workspace'
import './panels.css'

type Box = Panel['rect']
type Change = Omit<Extract<StudioCommand, { op: 'panel' }>, 'op' | 'layer'>
const full = (p: Project): Box => ({ x: 0, y: 0, w: p.width, h: p.height })
function Bounds({ rect, change }: { rect: Box; change: (b: Box) => void }) {
  const { p } = useDesk()
  const { w, h } = full(p)
  const areas: [string, Box][] = [
    ['左', { x: 0, y: 0, w: w / 2, h }],
    ['右', { x: w / 2, y: 0, w: w / 2, h }],
    ['上', { x: 0, y: 0, w, h: h / 2 }],
    ['下', { x: 0, y: h / 2, w, h: h / 2 }],
    ['全幅', full(p)],
  ]
  return (
    <Section title="窗口位置" actions={<small>拖动画面可重画窗口</small>}>
      <div className="windowAreas">
        {areas.map(([name, box]) => (
          <Btn
            key={name}
            title={name + '窗'}
            active={(Object.keys(box) as (keyof Box)[]).every((k) => rect[k] === box[k])}
            onClick={() => change(box)}
          >
            {name}
          </Btn>
        ))}
      </div>
      <div className="pair">
        {(
          [
            ['x', 'X'],
            ['y', 'Y'],
            ['w', '宽'],
            ['h', '高'],
          ] as const
        ).map(([id, title]) => (
          <Num
            key={id}
            label={'分窗' + title}
            value={rect[id]}
            min={id === 'w' || id === 'h' ? 0.01 : undefined}
            prefix={title}
            onChange={(n) => change({ ...rect, [id]: n })}
          />
        ))}
      </div>
    </Section>
  )
}

function Source({
  submit,
  busy,
  shared,
}: {
  submit: (input: PanelInput, name: string) => void
  busy: boolean
  shared?: string
}) {
  const { p } = useDesk()
  const [file, setFile] = useState<{ text: string; root: Project }>()
  const [kind, mode] = useState(shared ? 'shared' : 'here')
  const [scope, choose] = useState('')
  const [ids, select] = useState<string[]>([])
  const [partial, limit] = useState(false)
  const [loading, setLoading] = useState(false)
  const open = useRef<HTMLInputElement>(null)
  const root = kind === 'file' && file ? file.root : p
  const shots = root.production?.shots ?? []
  const shot = shots.find((s) => scope === 's:' + s.id)
  const action = scope.startsWith('a:') ? scope.slice(2) : undefined
  const source = clipProject(
    root,
    shot && !shot.external ? shot.clip : scope === 'film' ? shots[0]?.clip : action,
  )
  const available = { ...source, layers: source.layers.filter((l) => !l.live?.panel) }
  const reuse = shared && p.layers.find((l) => l.id === shared)
  const change = (v: string) => {
    choose(v)
    select([])
    limit(false)
  }
  async function read(f: File) {
    try {
      setLoading(true)
      const text = await readProjectFile(f)
      const root = await readStored(text)
      setFile({ text, root })
      mode('file')
      change('')
    } catch (e) {
      problem(e)
    } finally {
      setLoading(false)
    }
  }
  const sourceName = kind === 'shared' && reuse ? reuse.live!.panel!.source.name : (shot?.name ?? source.name)
  const all: PanelInput =
    kind === 'shared'
      ? { panel: shared }
      : {
          action,
          shot: shot?.id,
          film: scope === 'film',
          layers: partial ? ids : undefined,
          text: kind === 'file' ? file?.text : undefined,
        }
  return (
    <Section title="冻结原画" actions={<small>内嵌到当前工程</small>}>
      <input
        hidden
        ref={open}
        type="file"
        accept=".lilt"
        aria-label="分窗源工程"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void read(f)
        }}
      />
      <div className="pair">
        <Btn
          active={kind === 'here'}
          onClick={() => {
            mode('here')
            change('')
          }}
        >
          <Layers />
          本工程
        </Btn>
        <Btn active={kind === 'file'} onClick={() => open.current?.click()} disabled={loading}>
          <FileInput />
          {loading ? '读取中…' : '选 .lilt'}
        </Btn>
      </div>
      {reuse && (
        <Btn active={kind === 'shared'} onClick={() => mode('shared')}>
          <Copy />
          共用「<span className="pEllipsis">{reuse.name}</span>」的源版
        </Btn>
      )}
      {kind !== 'shared' && (
        <>
          {kind === 'file' && <strong className="pEllipsis">{root.name}</strong>}
          <Field title="范围">
            <Select
              label="分窗来源范围"
              value={scope}
              options={[
                ['', '当前动作'],
                ...(shots.length ? [['film', '整片'] as const] : []),
                ...actions(root).map((c) => ['a:' + c.action.id, '动作 · ' + c.action.name] as const),
                ...shots.map((s) => ['s:' + s.id, '镜头 · ' + s.name] as const),
              ]}
              onChange={change}
            />
          </Field>
          {!shot?.external && (
            <label className="check">
              <input type="checkbox" checked={partial} onChange={(e) => limit(e.target.checked)} />
              只显示指定图层
            </label>
          )}
          {partial && <LayerChecks p={available} ids={ids} set={select} label="分窗可见图层" />}
          <small>
            {partial
              ? '带入必要的接点、字形与遮罩，依赖层不单独显示。'
              : '冻结图像及其依赖，声音由主工程统一编排。'}
          </small>
        </>
      )}
      <Btn
        className="primary"
        disabled={
          busy || loading || (partial && kind !== 'shared' && !ids.length) || (kind === 'shared' && !reuse)
        }
        onClick={() => submit(all, sourceName)}
      >
        <Plus />
        {busy ? '正在嵌入…' : '添加矢量分窗'}
      </Btn>
    </Section>
  )
}
function upsert<T extends { frame: number }>(items: T[], key: T) {
  return [...items.filter((k) => k.frame !== key.frame), key].sort((a, b) => a.frame - b.frame)
}

function Controls({ v, layer, update }: { v: Panel; layer: string; update: (cmd: Change) => void }) {
  const { p, view, scope, time, show, seek } = useDesk()
  const film = v.clock === 'film'
  const sourceTime = shotFrame(view, time)
  const frame = Math.round(film ? sourceTime.filmTime : sourceTime.t)
  const { f, turn, curl, camera, quad } = panelReading(v, frame, film ? view.fps : p.fps)
  const cornerKey = v.quad?.find((k) => k.frame === frame)
  const putQuad = (points: Quad, ease = cornerKey?.ease) =>
    update({ quad: upsert(v.quad ?? [], { frame, points, ease }) })
  const revise = (i: number, j: number, n: number) => {
    const points = structuredClone(quad!)
    points[i][j] = n
    putQuad(points)
  }
  const { source } = v
  const t = v.timeKeys.find((k) => k.frame === frame)
  const cam = v.camera.find((k) => k.frame === frame)
  const setSource = (value: number, ease = t?.ease) =>
    update({ timeKeys: upsert(v.timeKeys, { frame, source: value, ease }) })
  const setCamera = (key: Partial<typeof camera>) =>
    update({ camera: upsert(v.camera, { ...camera, frame, ease: cam?.ease, ...key }) })
  const jump = (n: number) => {
    if (film && !scope.film && p.production?.shots.length) show({ film: true }, n)
    else if (!film && scope.film) show({}, n)
    else seek(n)
  }
  const [back, setBack] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const anchor = v.paper?.anchor ?? [0.5, 0.5]
  const setPaper = (a = turn, b = curl) =>
    update({
      paper: {
        anchor,
        keys: upsert(v.paper?.keys ?? [], {
          frame,
          turn: a,
          curl: b,
          ease: v.paper?.keys.find((k) => k.frame === frame)?.ease,
        }),
      },
    })
  const keys = (rows: { frame: number }[], drop: (f: number) => void) => (
    <div className="windowKeys">
      {rows.map(({ frame: n }) => (
        <div key={n}>
          <Btn active={frame === n} onClick={() => jump(n)}>
            F{fmt(n)}
          </Btn>
          <Btn icon title={'移除 F' + n + ' 键'} onClick={() => drop(n)}>
            <Trash2 />
          </Btn>
        </div>
      ))}
    </div>
  )
  return (
    <>
      <Section
        title="时钟与源帧"
        actions={
          <small>
            F{frame} → F{fmt(Math.min(source.frames - 1, f), 2)}
          </small>
        }
      >
        <Field title="跟随">
          <Select
            label="分窗时钟"
            value={v.clock}
            options={[
              ['film', '全片帧号'],
              ['action', '当前动作'],
            ]}
            onChange={(clock) => update({ clock })}
          />
        </Field>
        <div className="pair">
          <Num label="分窗起帧" prefix="从" min={0} value={v.from} onChange={(from) => update({ from })} />
          <Num
            label="分窗止帧（不含），0 为不限"
            prefix={v.to ? '到' : '不限'}
            min={0}
            value={v.to ?? 0}
            onChange={(to) => update({ to: to || null })}
          />
        </div>
        <Field title="源帧">
          <Num
            label="源帧"
            min={0}
            max={source.frames - 1}
            value={Math.min(f, source.frames - 1)}
            onChange={(n) => setSource(n)}
          />
          <Btn
            icon
            title="在此帧锁定源帧"
            active={!!t}
            onClick={() => setSource(Math.min(f, source.frames - 1))}
          >
            <Diamond />
          </Btn>
        </Field>
        {t && (
          <Field title="到下一键">
            <Select
              label="源帧插值"
              value={t.ease ?? 'linear'}
              options={[
                ['linear', '匀速'],
                ['smooth', '缓入缓出'],
                ['hold', '保持'],
              ]}
              onChange={(ease) => setSource(t.source, ease)}
            />
          </Field>
        )}
        {keys(v.timeKeys, (n) => update({ timeKeys: v.timeKeys.filter((k) => k.frame !== n) }))}
        <small>
          {!v.timeKeys.length
            ? '未设键时按原速播放，止帧不含，0 为不限。'
            : v.timeKeys.length === 1
              ? '一个键会定格。再到别帧改源帧即可变速。'
              : '键外保持首尾帧。源帧递减时倒放。'}
        </small>
      </Section>
      <Section
        title="独立机位"
        actions={
          <Btn icon title="记录当前机位" active={!!cam} onClick={() => setCamera({})}>
            <Diamond />
          </Btn>
        }
      >
        <Field title="适配">
          <Select
            label="窗口适配"
            value={v.fit}
            options={[
              ['cover', '填满裁切'],
              ['contain', '完整显示'],
              ['stretch', '铺满拉伸'],
            ]}
            onChange={(fit) => update({ fit })}
          />
        </Field>
        <div className="pair">
          {(
            [
              ['x', '中心 X'],
              ['y', '中心 Y'],
              ['zoom', '缩放 %'],
              ['rotation', '旋转 °'],
            ] as const
          ).map(([k, n]) => (
            <Num
              key={k}
              label={'分窗机位' + n}
              prefix={n}
              min={k === 'zoom' ? 0.01 : undefined}
              value={camera[k]}
              onChange={(value) => setCamera({ [k]: value })}
            />
          ))}
        </div>
        {keys(v.camera, (n) => update({ camera: v.camera.filter((k) => k.frame !== n) }))}
        <label className="check">
          <input
            type="checkbox"
            checked={v.background}
            onChange={(e) => update({ background: e.target.checked })}
          />
          保留源背景色
        </label>
      </Section>
      <Section
        title="四角透视"
        actions={
          <Btn
            active={!!v.quad}
            disabled={!!v.paper}
            onClick={() => (v.quad ? update({ quad: null }) : putQuad(rectCorners(v.rect)))}
          >
            {v.quad ? '关闭透视' : '启用透视'}
          </Btn>
        }
      >
        {v.paper && <small>先关闭双面翻页，再设置四角。</small>}
        {quad && v.quad && (
          <>
            <small>在画面上拖角即可写键，坐标为分窗层的局部像素。</small>
            {['左上', '右上', '右下', '左下'].map((name, i) => (
              <div className="pair" key={name}>
                <Num
                  prefix={name + ' X'}
                  label={'透视' + name + ' X'}
                  value={quad[i][0]}
                  onChange={(x) => revise(i, 0, x)}
                />
                <Num
                  prefix="Y"
                  label={'透视' + name + ' Y'}
                  value={quad[i][1]}
                  onChange={(y) => revise(i, 1, y)}
                />
              </div>
            ))}
            <div className="pair">
              <Btn className="accentGhost" onClick={() => putQuad(quad)}>
                <Diamond />
                写入四角键
              </Btn>
              <Btn className="secondary" onClick={() => putQuad(rectCorners(v.rect))}>
                此帧还原矩形
              </Btn>
            </div>
            {cornerKey && (
              <Field title="到下一键">
                <Select
                  label="四角插值"
                  value={cornerKey.ease ?? 'linear'}
                  options={[
                    ['linear', '线性'],
                    ['smooth', '平滑'],
                    ['hold', '保持'],
                  ]}
                  onChange={(ease) => putQuad(quad, ease)}
                />
              </Field>
            )}
            {keys(v.quad, (n) =>
              update({ quad: v.quad!.length === 1 ? null : v.quad!.filter((k) => k.frame !== n) }),
            )}
          </>
        )}
      </Section>
      <Section
        title="双面翻页"
        actions={
          <Btn
            active={!!v.paper}
            disabled={!!v.quad}
            onClick={() => (v.paper ? update({ paper: null }) : setPaper(0, 0))}
          >
            {v.paper ? '关闭翻页' : '启用'}
          </Btn>
        }
      >
        {v.paper && (
          <>
            <Field title="背面">
              <Select
                label="背面来源"
                value={back}
                options={[
                  ['', v.back ? v.back.name : '透明'],
                  ...p.layers.filter((l) => l.id !== layer).map((l) => [l.id, l.name] as const),
                ]}
                onChange={(id) => {
                  setBack(id)
                  if (id)
                    void dispatchAsync({
                      op: 'panel',
                      layer,
                      back: p.layers.find((l) => l.id === id)?.live?.panel ? { panel: id } : { layers: [id] },
                    })
                }}
              />
            </Field>
            <input
              type="file"
              hidden
              accept=".lilt"
              ref={pick}
              aria-label="翻页背面工程"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file)
                  try {
                    const text = await readProjectFile(file)
                    if (await dispatchAsync({ op: 'panel', layer, back: { text } })) setBack('')
                  } catch (e) {
                    problem(e)
                  }
              }}
            />
            <div className="pair">
              <Btn onClick={() => pick.current?.click()}>背面 .lilt</Btn>
              <Btn
                disabled={!v.back}
                onClick={() => {
                  setBack('')
                  update({ back: null })
                }}
              >
                清空背面
              </Btn>
            </div>
            <div className="pair">
              {[0, 1].map((i) => (
                <Num
                  key={i}
                  label={i ? '拇指纵坐标' : '拇指横坐标'}
                  prefix={i ? '锚 Y %' : '锚 X %'}
                  value={anchor[i] * 100}
                  min={0}
                  max={100}
                  onChange={(n) =>
                    update({ paper: { ...v.paper!, anchor: i ? [anchor[0], n / 100] : [n / 100, anchor[1]] } })
                  }
                />
              ))}
            </div>
            <div className="pair">
              <Num
                label="翻转百分比"
                prefix="翻面 %"
                min={-100}
                max={100}
                value={turn * 100}
                onChange={(n) => setPaper(n / 100)}
              />
              <Num
                label="纸张卷曲"
                prefix="卷边 %"
                min={-100}
                max={100}
                value={curl * 100}
                onChange={(n) => setPaper(turn, n / 100)}
              />
            </div>
            <div className="three">
              <Btn onClick={() => setPaper(0, 0)}>正面</Btn>
              <Btn onClick={() => setPaper(0.5, 0.45)}>侧立</Btn>
              <Btn onClick={() => setPaper(1, 0)}>背面</Btn>
            </div>
            {keys(v.paper.keys, (n) =>
              update({
                paper:
                  v.paper!.keys.length === 1
                    ? null
                    : { anchor, keys: v.paper!.keys.filter((k) => k.frame !== n) },
              }),
            )}
            <small>中线侧立时不显示任一面。文字与纸张一起弯曲。</small>
          </>
        )}
      </Section>
      <Section title="锁定的源版">
        <small className="pEllipsis">
          {source.name} · {source.width} × {source.height} · {source.frames} 帧 / {source.fps} fps
          {source.version != null ? ' · ' + (source.asset ? 'v' : 'r') + source.version : ''}
        </small>
        <Btn className="secondary" onClick={() => update({ remove: true })}>
          <Trash2 />
          移除分窗内容
        </Btn>
      </Section>
    </>
  )
}

export function Panels() {
  const { p, active } = useDesk()
  const [plates, choose] = useState(() => !!p.layers.find((l) => l.id === active)?.live?.media)
  return plates ? <Footage back={() => choose(false)} /> : <Windows plates={() => choose(true)} />
}
function Windows({ plates }: { plates: () => void }) {
  const { p, view, scope, show, time, active, pick, playing, pause } = useDesk()
  const rows = p.layers.filter((l) => l.live?.panel)
  const [selected, setSelected] = useState(rows.find((l) => l.id === active)?.id ?? rows[0]?.id ?? '')
  const [base, shared] = useState('')
  const [busy, pending] = useState(false)
  const [area, resize] = useState(full(p))
  const [drag, outline] = useState<Box>()
  const current = rows.find((l) => l.id === selected)
  const v = current?.live?.panel
  const rect = drag ?? v?.rect ?? area
  const [corners, preview] = useState<Quad>()
  const at = shotFrame(view, time)
  const now = Math.round(v?.clock === 'film' ? at.filmTime : at.t)
  const shape = v?.quad && panelReading(v, now, v.clock === 'film' ? view.fps : p.fps).quad
  const quad = corners ?? shape
  const update = (cmd: Change) => {
    pause()
    if (current) dispatch({ op: 'panel', layer: current.id, ...cmd })
  }
  const change = (r: Box) => (v ? update({ rect: r }) : resize(r))
  const fresh = (id = '') => {
    setSelected('')
    shared(id)
    resize(full(p))
    show({}, time)
  }
  const add = async (source: PanelInput, name: string) => {
    pending(true)
    try {
      const layer = uid()
      const result = await dispatchAsync({
        op: 'panel',
        layer,
        create: ('窗 ' + (rows.length + 1) + ' · ' + name).slice(0, 96),
        rect: area,
        source,
      })
      if (result) {
        pick(layer)
        setSelected(layer)
        shared('')
      }
    } finally {
      pending(false)
    }
  }
  const stage = () => {
    const scene = evaluate(view, time)
    const item = v && scene.p.layers.find((l) => l.id === selected)
    return item ? transform(item, scene.p, scene.t) : identity
  }
  const guide: Guide = (ctx, k) => {
    if (playing) return
    ctx.transform(...stage())
    ctx.lineWidth = 1.5 * k
    ctx.strokeStyle = '#8de8ca'
    ctx.setLineDash([7 * k, 5 * k])
    if (quad) {
      ctx.beginPath()
      quad.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
      ctx.closePath()
      ctx.stroke()
      ctx.setLineDash([])
      for (const [x, y] of quad) {
        ctx.beginPath()
        ctx.fillStyle = '#11282d'
        ctx.arc(x, y, 5 * k, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    } else ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
    if (v?.paper) {
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.arc(rect.x + rect.w * v.paper.anchor[0], rect.y + rect.h * v.paper.anchor[1], 4 * k, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const gesture: Gesture = (a, b, phase) => {
    if (phase === 'cancel') {
      preview(undefined)
      outline(undefined)
      return
    }
    const m = inverse(stage()),
      u = point(m, a.x, a.y),
      q = point(m, b.x, b.y)
    if (shape && v?.quad) {
      const d = shape.map(([x, y]) => Math.hypot(x - u.x, y - u.y))
      const i = d.indexOf(Math.min(...d))
      const next = structuredClone(shape)
      next[i] = [q.x, q.y]
      if (phase === 'move') preview(next)
      else if (phase === 'end') {
        preview(undefined)
        if (Math.hypot(a.x - b.x, a.y - b.y) > 0.01)
          update({
            quad: upsert(v.quad, { frame: now, points: next, ease: v.quad.find((k) => k.frame === now)?.ease }),
          })
      }
      return
    }
    const r = { x: Math.min(u.x, q.x), y: Math.min(u.y, q.y), w: Math.abs(u.x - q.x), h: Math.abs(u.y - q.y) }
    if (phase === 'end') {
      outline(undefined)
      if (r.w >= 1 && r.h >= 1) change(r)
    } else if (phase === 'move') outline(r)
  }
  return (
    <Layout
      compact
      guide={guide}
      gesture={gesture}
      header={
        <>
          <Btn active={!current} onClick={() => fresh()}>
            <Plus />
            新建分窗
          </Btn>
          {current && (
            <Btn onClick={() => fresh(selected)}>
              <Copy />
              同源另开
            </Btn>
          )}
          <Btn
            onClick={() => {
              pause()
              show({}, at.t)
              plates()
            }}
          >
            <FileInput />
            素材片段
          </Btn>
          <span className="grow" />
          {!!p.production?.shots.length && (
            <Btn active={!!scope.film} onClick={() => show(scope.film ? {} : { film: true }, time)}>
              成片预览
            </Btn>
          )}
        </>
      }
      tools={
        <>
          {!v && <Source key={base} shared={base} busy={busy} submit={add} />}
          {!v?.quad && <Bounds rect={rect} change={change} />}
          {v && <Controls key={selected} v={v} layer={selected} update={update} />}
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <Columns2 />
            矢量分窗
          </h2>
          <small>{rows.length} 窗 · 随正片导出</small>
        </div>
        <div className="windowList">
          {!rows.length && (
            <p className="muted">在右侧选择原画，拖出取景窗。添加第二个窗口可并排看两个动作。</p>
          )}
          {rows.map((l) => {
            const w = l.live!.panel!
            const at = shotFrame(view, time)
            const t = w.clock === 'film' ? at.filmTime : at.t
            const r = panelReading(w, t, w.clock === 'film' ? view.fps : p.fps)
            return (
              <button
                key={l.id}
                aria-pressed={l === current}
                onClick={() => {
                  setSelected(l.id)
                  pick(l.id)
                }}
              >
                <b className="pEllipsis">{l.name}</b>
                <span>
                  {w.clock === 'film' ? '全片' : '动作'} F{fmt(t, 1)} → 源 F
                  {fmt(Math.min(w.source.frames - 1, r.f), 1)}
                </span>
                <span>
                  {fmt(w.rect.w, 1)} × {fmt(w.rect.h, 1)}
                </span>
                <span>
                  {w.quad
                    ? '透视'
                    : w.paper
                      ? '翻页'
                      : w.timeKeys.length === 1
                        ? '定格'
                        : w.timeKeys.length
                          ? '变速'
                          : '原速'}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </Layout>
  )
}
