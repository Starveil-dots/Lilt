import { memo, useEffect, useState, useRef, useMemo } from 'react'
import { Plus, Trash2, LocateFixed, Layers2, Pencil } from 'lucide-react'
import { blank, track, near, fmt, uid, type Shape, type Layer, type Moment } from '../../../core/model'
import { handles, paint } from '../../../core/art'
import { point, inverse, transform } from '../../../core/motion'
import { evaluate } from '../../../core/production/evaluate'
import { partFrames } from '../../../core/ink/stage'
import type { Drawing, Vec, PoseCel, Contact } from '../../../core/ink/schema'
import { Btn, Num, Select } from '../../parts'
import { Layout, Section, Field, LayerChoice, useDesk, type Guide, type Gesture } from '../Workspace'
import { dispatch, openDesk } from '../../../production'
import { notify, tool } from '../../../studio'
import {
  Clock,
  Target,
  useTarget,
  usePlacement,
  Toggle,
  RefChoice,
  When,
  XY,
  callouts,
  Fold,
  parseList,
  lines,
  safe,
} from './kit'
const boxCache = new WeakMap<Drawing, { paths: Shape[]; x: number; y: number; scale: number }>()
function box(a: Drawing) {
  const hit = boxCache.get(a)
  if (hit) return hit
  const paths = a.paths.concat(...Object.values(a.parts ?? {}))
  let x0 = Infinity,
    y0 = x0,
    x1 = -Infinity,
    y1 = x1
  for (const s of paths) {
    for (const v of handles(s.d)) {
      const q = s.matrix ? point(s.matrix, v.x, v.y) : v
      x0 = Math.min(x0, q.x)
      x1 = Math.max(x1, q.x)
      y0 = Math.min(y0, q.y)
      y1 = Math.max(y1, q.y)
    }
  }
  if (!Number.isFinite(x0)) x0 = y0 = x1 = y1 = 0
  const item = { paths, x: (x0 + x1) / 2, y: (y0 + y1) / 2, scale: 1 / Math.max(1, x1 - x0, y1 - y0) }
  boxCache.set(a, item)
  return item
}
const Thumb = memo(function Thumb({ item }: { item: Drawing }) {
  const el = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const board = el.current!
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      observer.disconnect()
      const { paths, x, y, scale } = box(item),
        k = scale * 116
      const c = board.getContext('2d')!
      c.resetTransform()
      c.clearRect(0, 0, 160, 128)
      c.setTransform(k, 0, 0, k, 80 - x * k, 64 - y * k)
      for (const s of paths) paint(c, s)
    })
    observer.observe(board)
    return () => observer.disconnect()
  }, [item])
  return <canvas ref={el} width={160} height={128} className="checker" style={{ objectFit: 'contain' }} />
})
function CardPanel({
  item,
  layer,
  id,
  change,
}: {
  item: Drawing
  layer?: Layer
  id: string
  change: (id: string) => void
}) {
  const { p, time, seek } = useDesk()
  const cards = layer?.live?.cards ?? []
  const { target, placement } = usePlacement(id)
  const key = cards.find((k) => near(k.t, time)),
    prev = cards.findLast((k) => k.t <= time)
  const keys = Object.keys(item.points)
  const initial = key ?? prev
  const [style, setStyle] = useState<'pose' | 'swap' | 'face'>(
    layer?.live?.dock ? 'face' : key && !key.force ? 'swap' : 'pose',
  )
  const [when, bind] = useState<Moment>()
  const [align, setAlign] = useState(
    initial?.align ?? keys.find((s) => ['脚', 'foot', '脸', 'eye'].includes(s)) ?? '',
  )
  const [fixed, place] = useState(!!initial?.position)
  const [xy, pos] = useState<Vec>(initial?.position ?? item.points[align] ?? [p.width / 2, p.height / 2])
  const [values, patch] = useState<Partial<PoseCel>>(key ?? {})
  const [ref, setRef] = useState<Contact | undefined>(layer?.live?.dock?.source)
  const [half, setHalf] = useState('')
  const [route, path] = useState(key?.route?.map((row) => row.join(', ')).join('\n') ?? '')
  const [hit, pulse] = useState(1)
  const set = (e: Partial<PoseCel>) => patch((v) => ({ ...v, ...e }))
  const write = () =>
    safe(() => {
      const dest = target(style === 'face' ? '表情' : item.name)
      const steps = lines(route).map(parseList)
      if (steps.some((v) => v.length < 3 || v.length > 6))
        throw Error('走位每行：经过帧, 横移, 纵移，可再填旋转角、宽比、高比')
      const base = {
        ...dest,
        frame: when ?? key?.when ?? time,
        from: key && when !== undefined ? key.t : undefined,
        art: item.id,
        align: align || undefined,
        clearPosition: !fixed || !align,
        position: fixed && align ? xy : undefined,
        rotation: values.rotation,
        size: values.size,
        dir: values.dir,
        flip: values.flip,
        still: values.still,
        route: steps as PoseCel['route'],
      }
      const res =
        style === 'face'
          ? dispatch({ op: 'face', ...base, source: ref, half: half || undefined, duration: hit })
          : style === 'swap'
            ? dispatch({ op: 'swap', ...base })
            : dispatch({
                op: 'perform',
                ...base,
                lift: values.lift,
                lead: values.lead,
                force: values.force,
                settle: values.settle,
              })
      if (res) {
        const result = res.results[0] as { frame: number; replaced?: { name: string } }
        change(dest.layer)
        seek(result.frame)
        notify(
          (result.replaced ? '已替换「' + result.replaced.name + '」' : '已放置「' + item.name + '」') +
            ' · ' +
            fmt(result.frame) +
            ' F',
        )
      }
    })
  return (
    <Section
      title={key ? '调整落点' : '放入动作'}
      actions={
        key && (
          <Btn
            icon
            title="删除当前落点"
            onClick={() => dispatch({ op: 'swap', layer: id, frame: time, remove: true })}
          >
            <Trash2 />
          </Btn>
        )
      }
    >
      <div className="three">
        {(
          [
            ['pose', '换姿势'],
            ['swap', '直接换画'],
            ['face', '表情'],
          ] as const
        ).map(([s, title]) => (
          <Btn key={s} active={style === s} onClick={() => setStyle(s)}>
            {title}
          </Btn>
        ))}
      </div>
      {placement}
      <When value={when ?? key?.when ?? time} change={bind} />
      <Field title="对齐接点">
        <Select
          label="对齐接点"
          value={align}
          onChange={(v) => {
            setAlign(v)
            if (!fixed && item.points[v]) pos(item.points[v])
          }}
          options={[['', '原坐标'], ...keys.map((k) => [k, k] as const)]}
        />
      </Field>
      {style === 'face' ? (
        <>
          <RefChoice value={ref} label="脸部" change={setRef} exclude={id} />
          <Field title="半闭眼">
            <Select
              label="过渡画稿"
              value={half}
              onChange={setHalf}
              options={[['', '不插过渡'], ...p.production!.flat!.drawings.map((a) => [a.id, a.name] as const)]}
            />
          </Field>
          {half && <Num label="过渡时长" prefix="提前" suffix="帧" value={hit} onChange={pulse} min={0.001} />}
        </>
      ) : (
        align && (
          <>
            <Toggle label="指定落点坐标" value={fixed} change={place} />
            {fixed && <XY value={xy} label="落点" change={pos} />}
          </>
        )
      )}
      {style === 'pose' && (
        <>
          <div className="pair">
            <Num
              label="腾空高度"
              prefix="腾空"
              min={0}
              value={values.lift ?? 0}
              onChange={(lift) => set({ lift })}
            />
            <Num
              label="换姿势力度"
              prefix="力度"
              min={0}
              max={6}
              step={0.1}
              value={values.force ?? 1}
              onChange={(force) => set({ force })}
            />
          </div>
          <div className="pair">
            <Num
              label="预备帧数"
              prefix="预备"
              min={0}
              value={values.lead ?? Math.max(1, Math.round(p.fps * 0.15))}
              onChange={(lead) => set({ lead })}
            />
            <Num
              label="回弹帧数"
              prefix="回弹"
              min={0}
              value={values.settle ?? Math.max(1, Math.round(p.fps * 0.19))}
              onChange={(settle) => set({ settle })}
            />
          </div>
          <Field title="冲刺方向">
            <Select
              value={values.dir?.toString() ?? ''}
              label="冲刺方向"
              options={[
                ['', '按位移'],
                ['-1', '向左'],
                ['0', '不倾斜'],
                ['1', '向右'],
              ]}
              onChange={(v) => set({ dir: v ? Number(v) : undefined })}
            />
          </Field>
        </>
      )}
      <Fold title="旋转、大小与落地走位">
        <div className="pair">
          <Num
            label="绕接点旋转"
            prefix="旋转"
            suffix="°"
            value={values.rotation ?? 0}
            onChange={(rotation) => set({ rotation })}
          />
          <Num
            label="画稿大小"
            prefix="大小"
            suffix="%"
            min={0.00001}
            value={values.size ?? 100}
            onChange={(size) => set({ size })}
          />
        </div>
        <div className="pair">
          <Toggle label="左右翻转" value={!!values.flip} change={(flip) => set({ flip })} />
          <Toggle label="完全静止" value={!!values.still} change={(still) => set({ still })} />
        </div>
        <textarea
          aria-label="落地走位"
          value={route}
          rows={3}
          onChange={(e) => path(e.target.value)}
          placeholder={'0, 0, 0\n12, 80, -6'}
        />
        <small>每行：经过帧、横移、纵移，后面可加角度、宽比、高比。</small>
      </Fold>
      <Btn className="primary" onClick={write}>
        {key ? (when !== undefined ? '移动落点' : '替换落点') : '放置画稿'} · {item.name}
      </Btn>
    </Section>
  )
}
function Attachment({ layer }: { layer: Layer }) {
  const dock = layer.live?.dock
  const [ref, set] = useState(dock?.source)
  const [own, setOwn] = useState(dock?.own ?? '')
  const [offset, move] = useState<Vec>(dock?.offset ?? [0, 0])
  const [orient, angle] = useState(!!dock?.orient)
  const [scale, size] = useState(!!dock?.scale)
  return (
    <Fold title="挂在另一层接点上">
      <RefChoice label="挂接" exclude={layer.id} value={ref} change={set} />
      <input
        aria-label="本层接点"
        placeholder="本层接点，空白表示轴心"
        value={own}
        onChange={(e) => setOwn(e.target.value)}
      />
      <XY label="挂接偏移" value={offset} change={move} />
      <div className="pair">
        <Toggle label="跟随角度" value={orient} change={angle} />
        <Toggle label="跟随大小" value={scale} change={size} />
      </div>
      <div className="pair">
        <Btn
          disabled={!ref?.point}
          onClick={() =>
            dispatch({
              op: 'dock',
              layer: layer.id,
              source: ref!,
              own: own || undefined,
              offset,
              orient,
              scale,
            })
          }
        >
          应用挂接
        </Btn>
        <Btn disabled={!dock} onClick={() => dispatch({ op: 'dock', layer: layer.id, source: null })}>
          解除
        </Btn>
      </div>
    </Fold>
  )
}
export function Drawings() {
  const { p, time, active, pick, seek, playing } = useDesk()
  const { id, layer, change } = useTarget('cards')
  const all = p.production?.flat?.drawings ?? []
  const [selected, choose] = useState('')
  const [mode, edit] = useState<'act' | 'anchor'>('act')
  const [scope, setScope] = useState<'art' | 'layer'>('art')
  const [keyword, search] = useState('')
  const [input, source] = useState(active)
  const [name, setName] = useState('')
  const [key, field] = useState('')
  const [xy, pos] = useState<Vec>([0, 0])
  const [piece, part] = useState('')
  const [index, order] = useState(p.layers.length)
  const list = layer?.live?.cards ?? []
  const here = list.findLast((a) => a.t <= time + 1e-8)
  const art = all.find((a) => a.id === (selected || here?.art)) ?? all[0]
  const editArt = mode === 'anchor' && scope === 'art' && !!art
  const item = p.layers.find((l) => l.id === input) ?? p.layers[0]
  const create = () => {
    const id = uid()
    const r = dispatch({
      op: 'drawing',
      id,
      name: name.trim() || item.name,
      source: item.id,
      frame: time,
      points: item.live?.points,
    })
    if (r) {
      choose(id)
      edit('anchor')
      setScope('art')
      field('')
      setName('')
      pos([0, 0])
    }
  }
  const drawing = useMemo(() => {
    if (!editArt) return
    const { x, y, scale, paths } = box(art)
    const k = Math.min(p.width, p.height) * scale * 0.84,
      dx = p.width / 2 - k * x,
      dy = p.height / 2 - k * y
    const q = blank(art.name, p.width, p.height, p.frames, p.fps),
      l = q.layers[0]
    Object.assign(l, {
      pivotX: 0,
      pivotY: 0,
      x: track(dx),
      y: track(dy),
      scaleX: track(100 * k),
      scaleY: track(100 * k),
    })
    l.cells[0].paths = paths
    return { scene: q, m: [k, 0, 0, k, dx, dy] as [number, number, number, number, number, number] }
  }, [editArt, art, p.width, p.height, p.frames, p.fps])
  const view = mode === 'anchor' && !drawing ? evaluate(p, time) : undefined
  const sceneLayer = view?.p.layers.find((l) => l.id === item.id)
  const matrix = drawing?.m ?? (sceneLayer ? transform(sceneLayer, view!.p, view!.t) : undefined)
  const points = editArt ? art.points : (item.live?.points ?? {})
  const ref = editArt ? { art: art.id } : { layer: item.id }
  const adjust = (name: string) => {
    field(name)
    if (points[name]) pos(points[name])
  }
  const guide: Guide = (c, m) => {
    if (playing) return
    const anchors: { x: number; y: number; name: string }[] = []
    if (matrix) {
      for (const [name, at] of Object.entries(points))
        if (name !== key) anchors.push({ ...point(matrix, ...at), name })
      if (key.trim()) anchors.push({ ...point(matrix, ...xy), name: key })
    } else if (layer) {
      const { p: v, t } = evaluate(p, time)
      const controller = v.layers.find((l) => Object.values(l.live?.program?.cards ?? {}).includes(layer.id))
      const alias = Object.entries(controller?.live?.program?.cards ?? {}).find(([, k]) => k === layer.id)?.[0]
      const l = controller ?? v.layers.find((l) => l.id === layer.id)
      if (l)
        for (const a of partFrames.get(l)?.points.values() ?? []) {
          if (controller && alias && (!a.name.startsWith(alias) || !/手|脚|发|头|袖|脸/.test(a.name))) continue
          const q = point(transform(l, v, t), a.local.x, a.local.y)
          anchors.push({ ...q, name: a.name })
        }
    }
    callouts(c, m, anchors, key)
  }
  const gesture: Gesture = (_, q, phase) => {
    if (!matrix || phase === 'cancel') return
    const local = point(inverse(matrix), q.x, q.y)
    pos([local.x, local.y])
    if (!key.trim()) field('接点' + (Object.keys(points).length + 1))
  }
  const openDrawing = (part?: string) => {
    const id = uid()
    const r = dispatch({ op: 'sketch', layer: id, art: art.id, part })
    if (r) {
      pick(id)
      tool('node')
      openDesk()
      notify('修改后回到演出，选择原画稿并更新线稿')
    }
  }
  const parts = Object.keys(art?.parts ?? {})
  const filtered = all.filter((d) => d.name.includes(keyword) || d.id.includes(keyword))
  const timeline = layer?.live?.cards
  const chooseArt = (a: Drawing) => {
    choose(a.id)
    field('')
    pos([0, 0])
    part('')
  }
  const showPart = (part: string) => {
    const dest = uid()
    if (
      dispatch({
        op: 'part',
        layer: dest,
        create: (layer?.name ?? '') + ' · ' + part,
        owner: id,
        name: part,
        index,
      })
    )
      notify('已插入「' + part + '」图层')
  }
  return (
    <Layout
      compact
      guide={guide}
      gesture={mode === 'anchor' ? gesture : undefined}
      showing={drawing?.scene}
      hint={mode === 'anchor' ? '点击画面定位 · 拖动微调，确认后写入接点' : undefined}
      header={
        <>
          <Btn active={mode === 'act'} onClick={() => edit('act')}>
            演出
          </Btn>
          <Btn
            active={mode === 'anchor'}
            onClick={() => {
              edit('anchor')
              if (!art) setScope('layer')
            }}
          >
            <LocateFixed />
            标接点
          </Btn>
          {mode === 'act' && (
            <Target
              kind="cards"
              id={id}
              onChange={(v) => {
                change(v)
                choose('')
              }}
              title="画稿层"
            />
          )}
          <Clock />
        </>
      }
      tools={
        <>
          {mode === 'anchor' && (
            <Section title="命名接点">
              <div className="pair">
                <Btn
                  active={editArt}
                  disabled={!art}
                  onClick={() => {
                    setScope('art')
                    field('')
                  }}
                >
                  随画稿换
                </Btn>
                <Btn
                  active={!editArt}
                  onClick={() => {
                    setScope('layer')
                    field('')
                  }}
                >
                  固定在图层
                </Btn>
              </div>
              {editArt ? (
                <b>{art.name}</b>
              ) : (
                <LayerChoice p={p} selected={item.id} onChange={source} label="接点所属图层" />
              )}
              <div className="inkPills">
                {Object.keys(points).map((k) => (
                  <Btn key={k} active={key === k} onClick={() => adjust(k)}>
                    {k}
                  </Btn>
                ))}
                <Btn
                  icon
                  title="新标接点"
                  onClick={() => {
                    field('')
                    pos([0, 0])
                  }}
                >
                  <Plus />
                </Btn>
              </div>
              <input
                value={key}
                aria-label="接点名称"
                placeholder="名称，如 脚、手指、袖口"
                onChange={(e) => field(e.target.value)}
              />
              <XY value={xy} label="接点位置" change={pos} />
              <div className="pLine">
                <Btn
                  className="primary"
                  disabled={!key.trim()}
                  onClick={() => {
                    if (dispatch({ op: 'anchor', ...ref, name: key, position: xy }))
                      notify('已保存接点 · ' + key)
                  }}
                >
                  {points[key] ? '更新接点' : '保存接点'}
                </Btn>
                {points[key] && (
                  <Btn
                    icon
                    title="移除所选接点"
                    onClick={() => {
                      if (dispatch({ op: 'anchor', ...ref, name: key, remove: true })) field('')
                    }}
                  >
                    <Trash2 />
                  </Btn>
                )}
              </div>
              <Btn className="secondary" onClick={() => edit('act')}>
                返回演出
              </Btn>
            </Section>
          )}
          {art && mode === 'act' && (
            <CardPanel
              key={JSON.stringify([id, art.id, here, time === here?.t])}
              item={art}
              layer={layer}
              id={id}
              change={change}
            />
          )}
          {!!timeline?.length && mode === 'act' && (
            <Section title={'换画键 · ' + timeline.length}>
              <div className="inkPills">
                {timeline.map((k) => (
                  <Btn
                    active={here === k}
                    key={k.t}
                    title={all.find((a) => a.id === k.art)?.name}
                    onClick={() => {
                      choose(k.art)
                      seek(k.t)
                    }}
                  >
                    {fmt(k.t, 2)} F
                  </Btn>
                ))}
              </div>
            </Section>
          )}
          <Section title="原画与分件">
            <Field title="原画层">
              <LayerChoice p={p} label="取稿图层" selected={item.id} onChange={source} />
            </Field>
            <div className="pLine">
              <input
                value={name}
                aria-label="新画稿名称"
                placeholder={item.name}
                onChange={(e) => setName(e.target.value)}
              />
              <Btn className={art ? 'secondary' : 'primary'} onClick={create}>
                <Plus />
                存为画稿
              </Btn>
            </div>
            {!art && <small>取当前帧的矢量线稿。手画或 AI 绘制都能入库；随后标出脚和手等接点。</small>}
            {art && (
              <Fold title={'编辑「' + art.name + '」'}>
                <div className="pair">
                  <Btn onClick={() => openDrawing()}>
                    <Pencil />
                    取出线稿
                  </Btn>
                  <Btn onClick={() => dispatch({ op: 'drawing', id: art.id, source: item.id, frame: time })}>
                    更新主线稿
                  </Btn>
                </div>
                <div className="pLine">
                  <input
                    value={piece}
                    aria-label="分件名称"
                    placeholder="分件名，如 前臂"
                    onChange={(e) => part(e.target.value)}
                  />
                  <Btn
                    disabled={!piece.trim()}
                    onClick={() =>
                      dispatch({ op: 'drawing', id: art.id, part: piece, source: item.id, frame: time })
                    }
                  >
                    {parts.includes(piece) ? '更新分件' : '加入分件'}
                  </Btn>
                </div>
                {!!parts.length && (
                  <>
                    <Num
                      label="分件插入层序"
                      prefix="从底部起"
                      min={0}
                      max={p.layers.length}
                      integer
                      value={index}
                      onChange={order}
                    />
                    {parts.map((k) => (
                      <div key={k} className="pLine">
                        <b className="pEllipsis">{k}</b>
                        <span className="grow" />
                        <Btn icon title={'取出分件 ' + k} onClick={() => openDrawing(k)}>
                          <Pencil />
                        </Btn>
                        <Btn disabled={!id} onClick={() => showPart(k)}>
                          <Layers2 />
                          单列图层
                        </Btn>
                      </div>
                    ))}
                  </>
                )}
                <Btn className="trash" onClick={() => dispatch({ op: 'drawing', id: art.id, remove: true })}>
                  移除未引用的画稿
                </Btn>
              </Fold>
            )}
            <Attachment key={item.id} layer={item} />
          </Section>
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>矢量画稿 · {all.length}</h2>
          {all.length > 3 && (
            <input
              aria-label="查找画稿"
              placeholder="按名称或 ID 查找"
              value={keyword}
              onChange={(e) => search(e.target.value)}
            />
          )}
          <span className="grow" />
          {art && (
            <small>
              {art.name} · {Object.keys(art.points).length} 个接点 · {parts.length} 个分件
            </small>
          )}
        </div>
        <div className="inkDeck">
          {filtered.map((a) => (
            <button
              key={a.id}
              className={'inkTile' + (here?.art === a.id ? ' current' : '')}
              title={a.name + ' · ' + a.id}
              aria-pressed={a === art}
              onClick={() => chooseArt(a)}
            >
              <Thumb item={a} />
              <span>{a.name}</span>
            </button>
          ))}
          {!filtered.length && (
            <p className="inkEmpty">
              {all.length ? '没有匹配的画稿' : '先选右侧原画层，存一张画稿。切换姿势时，同名接点会自动对齐。'}
            </p>
          )}
        </div>
      </div>
    </Layout>
  )
}
