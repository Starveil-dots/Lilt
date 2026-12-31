import { useMemo, useState, useEffect, useRef, memo } from 'react'
import {
  Camera as Lens,
  Copy,
  Plus,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Diamond,
  LocateFixed,
  Clapperboard,
} from 'lucide-react'
import { type Project, fmt, type Moment, near } from '../../core/model'
import { When } from './ink/kit'
import { score } from '../../core/ink/score'
import { actions } from '../../core/clips'
import { library } from '../../library'
import { displayFrame as render } from '../../core/render'
import { loaded } from '../../core/production/external'
import { catalog, type CatalogItem } from '../../core/production/references'
import { problem } from '../../studio'
import { type Shot, clipID } from '../../core/production/data'
import {
  type CutCommand,
  defaultCamera,
  cameraAt,
  cameraPose,
  shotCamera,
  timeline,
  shotFrame,
  productionView,
} from '../../core/production/cuts'
import { execute } from '../../core/production/edit'
import { dispatch } from '../../production'
import { Btn, Num, Select } from '../parts'
import { type Gesture, Section, Field, LayerChoice, LayerChecks, Layout, useDesk } from './Workspace'

// Render small storyboard covers only when they enter the rail. Unopened
// external shots use their catalog poster, not a full project load.
const Cover = memo(function Cover({ p, shot, ready }: { p: Project; shot: Shot; ready: boolean }) {
  const paper = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = paper.current!
    const ctx = el.getContext('2d')!
    let idle = 0,
      stop = false
    const paint = async () => {
      const ext = shot.external
      if (ext && !loaded(ext)) {
        if (ext.embedded) return
        const rows = await catalog<CatalogItem[]>('list', { id: ext.asset, preview: true })
        const poster = rows.find((v) => v.version === ext.version)?.preview
        if (!poster || stop) return
        const img = new Image()
        img.src = poster
        await img.decode()
        if (!stop) {
          ctx.clearRect(0, 0, el.width, el.height)
          ctx.drawImage(img, 0, 0, el.width, el.height)
        }
      } else {
        const view = productionView(p, { shot: shot.id })
        render(ctx, view, Math.floor(view.frames / 2))
      }
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return
      observer.disconnect()
      idle = requestIdleCallback(
        () =>
          paint().catch((e) => {
            if (!stop) el.title = String(e.message)
          }),
        { timeout: 400 },
      )
    })
    observer.observe(el)
    return () => {
      stop = true
      observer.disconnect()
      cancelIdleCallback(idle)
    }
  }, [p, shot, ready])
  const scale = 240 / Math.max(p.width, p.height)
  return (
    <canvas
      className="shotCover"
      ref={paper}
      aria-hidden="true"
      width={Math.max(1, Math.round(p.width * scale))}
      height={Math.max(1, Math.round(p.height * scale))}
    />
  )
})
function ShotEdit({ shot, scene, go }: { shot: Shot; scene: Project; go: (s: string) => void }) {
  const { p, show } = useDesk()
  const [local, target] = useState(scene.layers[0].id)
  const override = shot.overrides?.[local]
  const patch = (fields: Partial<Extract<CutCommand, { op: 'shot' }>>) =>
    dispatch({ op: 'shot', id: shot.id, ...fields })
  const index = p.production!.shots.indexOf(shot)
  return (
    <Section
      title="镜头属性"
      actions={
        <div className="row">
          <Btn icon title="往前排" disabled={!index} onClick={() => patch({ index: index - 1 })}>
            <ChevronLeft />
          </Btn>
          <Btn
            icon
            title="往后排"
            disabled={index === p.production!.shots.length - 1}
            onClick={() => patch({ index: index + 1 })}
          >
            <ChevronRight />
          </Btn>
          <Btn
            icon
            title="复制机位"
            onClick={() => {
              const id = patch({ duplicate: true })?.results[0]
              if (id) go(String(id))
            }}
          >
            <Copy />
          </Btn>
          <Btn
            icon
            title="移除镜头"
            className="trash"
            onClick={() => {
              if (patch({ remove: true })) show({})
            }}
          >
            <Trash2 />
          </Btn>
        </div>
      }
    >
      <input
        key={shot.id + shot.name}
        aria-label="镜头名称"
        defaultValue={shot.name}
        onBlur={(e) => {
          if (e.target.value.trim()) patch({ name: e.target.value.trim() })
          else e.target.value = shot.name
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
      {shot.external?.embedded ? (
        <small>已内嵌镜头 · v{shot.external.version} · 无需源资产</small>
      ) : shot.external ? (
        <div className="pReview">
          <strong>独立镜头工程 · v{shot.external.version}</strong>
          <div className="pair">
            <Btn
              onClick={() =>
                library(shot.external?.locked ? 'unlock' : 'lock', { instance: shot.id }).catch(problem)
              }
            >
              {shot.external.locked ? '解锁版本' : '锁定版本'}
            </Btn>
            <Btn
              disabled={shot.external.locked}
              onClick={() => library('update', { instance: shot.id }).catch(problem)}
            >
              同步最新
            </Btn>
          </div>
        </div>
      ) : (
        <Field title="源动作">
          <Select
            label="镜头源动作"
            value={shot.clip}
            onChange={(source) => patch({ source })}
            options={actions(p).map((a) => [a.action.id, a.action.name])}
          />
        </Field>
      )}
      <div className="pair">
        <Num
          prefix="入"
          label="镜头入点"
          value={shot.from}
          min={0}
          max={shot.to - 1}
          onChange={(from) => patch({ from })}
        />
        <Num
          prefix="出"
          label="镜头出点"
          value={shot.to}
          min={shot.from + 1}
          max={scene.frames}
          onChange={(to) => patch({ to })}
        />
      </div>
      <Field title="播放速度">
        <Num
          label="镜头速度"
          min={0.01}
          suffix="×"
          step={0.1}
          value={shot.speed}
          onChange={(speed) => patch({ speed })}
        />
      </Field>
      <div className="row split">
        <label className="check">
          <input
            type="checkbox"
            checked={shot.reverse}
            onChange={(e) => patch({ reverse: e.target.checked })}
          />
          倒放
        </label>
        <label className="check">
          <input type="checkbox" checked={shot.muted} onChange={(e) => patch({ muted: e.target.checked })} />
          静音原声
        </label>
      </div>
      <details>
        <summary>仅此镜头隐藏的图层</summary>
        <LayerChecks
          p={scene}
          label="镜头隐藏图层"
          ids={shot.hidden ?? []}
          set={(hidden) => patch({ hidden })}
        />
      </details>
      <details>
        <summary>本镜局部覆盖 · 不改源动作</summary>
        <div className="pFields">
          <LayerChoice p={scene} selected={local} onChange={target} label="镜头覆盖图层" />
          <div className="pair">
            <Num
              label="镜头局部 X"
              prefix="X"
              value={override?.x ?? 0}
              onChange={(x) => patch({ overrides: { [local]: { x } } })}
            />
            <Num
              label="镜头局部 Y"
              prefix="Y"
              value={override?.y ?? 0}
              onChange={(y) => patch({ overrides: { [local]: { y } } })}
            />
            <Num
              label="镜头局部旋转"
              prefix="转角"
              value={override?.rotation ?? 0}
              suffix="°"
              onChange={(rotation) => patch({ overrides: { [local]: { rotation } } })}
            />
            <Num
              label="镜头局部缩放"
              prefix="缩放"
              min={0.01}
              value={override?.scale ?? 100}
              suffix="%"
              onChange={(scale) => patch({ overrides: { [local]: { scale } } })}
            />
          </div>
          <Field title="不透明度">
            <Num
              label="本镜不透明度"
              min={0}
              max={100}
              value={override?.opacity ?? 100}
              suffix="%"
              onChange={(opacity) => patch({ overrides: { [local]: { opacity } } })}
            />
          </Field>
          {scene.layers.find((l) => l.id === local)?.image && (
            <Field title="本镜图块">
              <Select
                label="镜头替换图块"
                value={String(override?.tile ?? '')}
                options={[
                  ['', '跟随原动作'],
                  ...(() => {
                    const r = scene.layers.find((l) => l.id === local)!.image!
                    return Array.from(
                      { length: r.rows * r.cols },
                      (_, i) => [String(i), scene.tileNames?.[r.asset]?.[i] || '图块 ' + (i + 1)] as const,
                    )
                  })(),
                ]}
                onChange={(v) => {
                  const { tile, ...other } = override ?? {}
                  if (!v)
                    dispatch([
                      { op: 'shot', id: shot.id, overrides: { [local]: null } },
                      { op: 'shot', id: shot.id, overrides: { [local]: other } },
                    ])
                  else patch({ overrides: { [local]: { tile: Number(v) } } })
                }}
              />
            </Field>
          )}
          <Btn
            className="secondary"
            disabled={!override}
            onClick={() => patch({ overrides: { [local]: null } })}
          >
            恢复这个部件
          </Btn>
        </div>
      </details>
    </Section>
  )
}

export function CameraPage() {
  const { p, view, time, seek, scope, show, active } = useDesk()
  const list = useMemo(() => timeline(p), [p])
  const current = shotFrame(view, time),
    shot = current.shot,
    scene = current.p
  const ctl = useMemo(
    () => (shot ? shotCamera(scene, shot, view.fps) : cameraAt(scene)) ?? defaultCamera(scene),
    [scene, shot, view.fps],
  )
  const local = shot ? current.local : time
  const [at, bind] = useState<Moment>()
  useEffect(() => bind(undefined), [shot?.id])
  const bound = [ctl.x, ctl.y, ctl.rotation, ctl.zoom]
    .flatMap((tr) => tr.keys)
    .find((k) => near(k.t, local) && k.when)?.when
  const target = at ?? bound ?? local
  const pose = cameraPose(ctl, scene, local, shot)
  const [par, layer] = useState(active),
    [drag, setDrag] = useState<{ x: number; y: number }>()
  const depth = scene.layers.some((l) => l.id === par) ? par : scene.layers[0].id
  const [method, change] = useState<'smooth' | 'linear' | 'hold'>('hold')
  const [strength, power] = useState(9),
    [decay, falloff] = useState(8)
  const [pulse, adjust] = useState({
    hz: undefined as number | undefined,
    seed: 0,
    angle: 0,
    rotation: 0,
    zoom: 0,
  })
  const frequency = pulse.hz ?? Math.min(8, view.fps * 0.4)
  const invalid = frequency >= view.fps / 2 || (!strength && !pulse.rotation && !pulse.zoom)
  const add = () => {
    const r = dispatch({
      op: 'shot',
      source: clipID(p),
      name: '镜头 ' + String(list.length + 1).padStart(2, '0') + ' · ' + (p.action?.name ?? p.name),
    })
    if (r?.changed) show({ shot: String(r.results[0]) })
  }
  const patch = (c: Partial<Extract<CutCommand, { op: 'camera' }>>) =>
    dispatch({ op: 'camera', shot: shot?.id, ...c })
  const mark = (c: Partial<Extract<CutCommand, { op: 'camera' }>>) =>
    patch({ frame: target, ease: method, enabled: true, ...c })
  const gesture: Gesture = (a, b, phase) => {
    if (phase === 'cancel') {
      setDrag(undefined)
      return
    }
    const r = (-pose.rotation * Math.PI) / 180,
      z = pose.zoom / 100
    const x = (b.x - a.x) / z,
      y = (b.y - a.y) / z
    const pos = { x: pose.x - x * Math.cos(r) - y * Math.sin(r), y: pose.y + x * Math.sin(r) - y * Math.cos(r) }
    if (phase === 'end') {
      setDrag(undefined)
      if (x * x + y * y > 0.0001) mark(pos)
    } else setDrag(pos)
  }
  const preview = drag
    ? productionView(
        execute(p, { op: 'camera', shot: shot?.id, frame: target, enabled: true, ...drag }).p,
        scope,
      )
    : undefined
  const go = (id: string) => show({ shot: id })
  const total = list.at(-1)?.end ?? 0
  const keys = [...new Set([ctl.x, ctl.y, ctl.rotation, ctl.zoom].flatMap((t) => t.keys.map((k) => k.t)))].sort(
    (a, b) => a - b,
  )
  const fps = p.production?.filmFps ?? p.fps
  const audio: [string, string][] = [
    ['shots', '逐镜头原声'],
    ['none', '整片静音'],
    ...actions(p)
      .filter((a) => !!a.audio)
      .map((a) => [a.action.id, '锁定 · ' + a.audio!.name] as [string, string]),
  ]
  return (
    <Layout
      compact
      showing={preview}
      gesture={gesture}
      hint="拖动画面设置当前帧机位"
      header={
        <>
          <Btn active={!scope.shot && !scope.film} onClick={() => show({})}>
            动作原机位
          </Btn>
          <Btn active={!!scope.film} disabled={!list.length} onClick={() => show({ film: true })}>
            整片预览
          </Btn>
          <span className="grow" />
          <span className="pEllipsis">{shot?.name ?? scene.action?.name ?? scene.name}</span>
          <small>源 {fmt(current.t, 2)} f</small>
        </>
      }
      tools={
        <>
          <Section
            title={shot ? '本镜摄影机' : '动作摄影机'}
            actions={
              <label className="check">
                <input
                  type="checkbox"
                  checked={ctl.enabled}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                />
                启用
              </label>
            }
          >
            {score(scene) && (
              <div className="inkBlock">
                <small>机位与震动落点</small>
                <When value={target} change={bind} label="机位落点" scene={scene} sample={current.t} />
                {at !== undefined && <Btn onClick={() => bind(undefined)}>跟随播放头</Btn>}
              </div>
            )}
            <div className="pair">
              <Num label="摄影机中心 X" prefix="X" value={drag?.x ?? pose.x} onChange={(x) => mark({ x })} />
              <Num label="摄影机中心 Y" prefix="Y" value={drag?.y ?? pose.y} onChange={(y) => mark({ y })} />
            </div>
            <div className="pair">
              <Num
                label="摄影机缩放"
                prefix="推拉"
                min={0.01}
                suffix="%"
                value={pose.zoom}
                onChange={(zoom) => mark({ zoom })}
              />
              <Num
                label="摄影机旋转"
                prefix="旋转"
                suffix="°"
                step={0.5}
                value={pose.rotation}
                onChange={(rotation) => mark({ rotation })}
              />
            </div>
            <div className="row">
              <Select
                label="摄影机缓动"
                value={method}
                onChange={change}
                options={[
                  ['smooth', '平滑'],
                  ['linear', '线性'],
                  ['hold', '保持'],
                ]}
              />
              <Btn
                className="primary"
                onClick={() => mark({ x: pose.x, y: pose.y, zoom: pose.zoom, rotation: pose.rotation })}
              >
                <Diamond />
                记录机位
              </Btn>
              <Btn icon title="删除当前机位键" onClick={() => patch({ deleteKey: true, frame: local })}>
                <Trash2 />
              </Btn>
            </div>
            <Field title="跟随">
              <LayerChoice
                p={scene}
                selected={ctl.follow ?? ''}
                none="不跟随"
                label="跟随图层"
                onChange={(v) => patch({ follow: v || null })}
              />
            </Field>
            {ctl.follow && (
              <Field title="跟随强度">
                <Num
                  label="跟随强度"
                  min={0}
                  max={100}
                  suffix="%"
                  value={ctl.strength * 100}
                  onChange={(v) => patch({ strength: v / 100 })}
                />
              </Field>
            )}
            <div className="row split">
              <small>当前键 · {fmt(local, 2)} 帧</small>
              <Btn className="textLink" onClick={() => patch({ reset: true })}>
                <LocateFixed />
                {shot ? '恢复源机位' : '重置机位'}
              </Btn>
            </div>
          </Section>
          {shot && <ShotEdit key={shot.id + shot.clip} shot={shot} scene={scene} go={go} />}
          <Section title="镜头震动">
            <div className="pair">
              <Num label="震动强度" prefix="强度" suffix="px" min={0} value={strength} onChange={power} />
              <Num
                label="衰减帧数"
                prefix="衰减"
                suffix="帧"
                integer
                min={1}
                value={decay}
                onChange={falloff}
              />
            </div>
            <div className="pair">
              <Num
                label="震动频率"
                prefix="频率"
                suffix="Hz"
                min={0.01}
                step={0.5}
                value={frequency}
                onChange={(hz) => adjust({ ...pulse, hz })}
              />
              <Num
                label="震动主方向"
                prefix="方向"
                suffix="°"
                value={pulse.angle}
                onChange={(angle) => adjust({ ...pulse, angle })}
              />
              <Num
                label="震动旋转"
                prefix="旋转"
                suffix="°"
                step={0.1}
                value={pulse.rotation}
                onChange={(rotation) => adjust({ ...pulse, rotation })}
              />
              <Num
                label="震动变焦"
                prefix="变焦"
                suffix="%"
                step={0.5}
                value={pulse.zoom}
                onChange={(zoom) => adjust({ ...pulse, zoom })}
              />
            </div>
            <Field title="随机种子">
              <Num
                label="震动种子"
                integer
                value={pulse.seed}
                onChange={(seed) => adjust({ ...pulse, seed })}
              />
            </Field>
            <small role="status">
              {frequency >= view.fps / 2
                ? '频率需小于 ' + fmt(view.fps / 2) + ' Hz。'
                : invalid
                  ? '请设置位移、旋转或变焦。'
                  : '持续 ' + fmt(decay / view.fps, 3) + ' 秒，震完回到原机位。'}
            </small>
            <Btn
              className="secondary"
              disabled={invalid}
              onClick={() => mark({ shake: { strength, decay, ...pulse, hz: frequency } })}
            >
              {typeof target === 'number' && target === local ? '从当前帧写入震动键' : '从选定落点写入震动键'}
            </Btn>
          </Section>
          <Section title="图层视差">
            <LayerChoice p={scene} selected={depth} label="视差图层" onChange={layer} />
            <Field title="移动倍率">
              <Num
                label="视差倍率"
                value={ctl.depth[depth] ?? 1}
                step={0.1}
                suffix="×"
                onChange={(v) => patch({ depth: { [depth]: v } })}
              />
            </Field>
            <div className="four">
              {[0, 0.35, 1, 1.4].map((n, i) => (
                <Btn className="secondary" key={n} onClick={() => patch({ depth: { [depth]: n } })}>
                  {['固定', '远景', '主体', '前景'][i]}
                </Btn>
              ))}
            </div>
          </Section>
          <Section title="全片设置">
            <Field title="全片帧率">
              <Num label="全片帧率" value={fps} min={1} onChange={(v) => dispatch({ op: 'film', fps: v })} />
            </Field>
            <Field title="声音">
              <Select
                label="整片音轨"
                options={audio}
                value={p.production?.music ?? 'shots'}
                onChange={(music) => dispatch({ op: 'film', music })}
              />
            </Field>
            <small>
              {list.length} 个镜头 · {total} 帧 · {fmt(total / fps, 3)} 秒
            </small>
          </Section>
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <Clapperboard />
            分镜
          </h2>
          <small>{fmt(total / fps, 2)} s</small>
          <span className="grow" />
          <Btn className="secondary" onClick={add}>
            <Plus />
            加入当前动作
          </Btn>
        </div>
        <div className="shotRail">
          {!list.length ? (
            <button className="pEmpty" onClick={add}>
              <Plus />
              把当前动作加入第一个镜头
            </button>
          ) : (
            list.map(({ shot: s, start, frames }, i) => (
              <button
                key={s.id}
                className={'shotStrip' + (shot?.id === s.id ? ' current' : '')}
                style={{ flexGrow: frames }}
                onClick={() => go(s.id)}
              >
                <Cover p={p} shot={s} ready={!s.external || loaded(s.external)} />
                <span className="shotLabel">
                  <small>
                    {String(i + 1).padStart(2, '0')}　{fmt(start / fps, 2)} s
                  </small>
                  <strong>{s.name}</strong>
                  <small>
                    {frames} f · {s.speed}×{s.reverse ? ' · 倒放' : ''}
                  </small>
                </span>
                {shot?.id === s.id && <i style={{ width: ((local + 1) / frames) * 100 + '%' }} />}
              </button>
            ))
          )}
        </div>
        <div className="camKeys">
          <Lens />
          <span>机位</span>
          {keys.length ? (
            keys.map((n) => (
              <Btn
                key={n}
                onClick={() => {
                  if (shot) show({ shot: shot.id }, n)
                  else seek(n)
                }}
              >
                <Diamond />
                {fmt(n)}
              </Btn>
            ))
          ) : (
            <small>记录两个不同机位，播放即可预览运镜。</small>
          )}
        </div>
      </div>
    </Layout>
  )
}
