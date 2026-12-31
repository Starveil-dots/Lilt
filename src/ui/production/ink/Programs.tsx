import { useRef, useState } from 'react'
import { bindSprite, type SpriteSheet } from '../../../core/ink/sprite'
import { fmt } from '../../../core/model'
import { Typeface } from './Typeface'
import { Braces, Check, Plus, Trash2, RotateCcw } from 'lucide-react'
import { uid, near, type Moment, type Ease, type Layer } from '../../../core/model'
import { value } from '../../../core/motion'
import type { Program, Contact } from '../../../core/ink/schema'
import { Btn, Num, Slider, Select, KeyButton } from '../../parts'
import { useDesk, Layout, Section } from '../Workspace'
import { dispatch, dispatchAsync } from '../../../production'
import { notify, problem } from '../../../studio'
import {
  Clock,
  Target,
  useTarget,
  usePlacement,
  Toggle,
  RefChoice,
  When,
  sourceKey,
  Fold,
  EasePick,
  LoadText,
  contacts,
} from './kit'

const drafts = new Map<string, { base: string; text: string }>()
const blankCode = 'function draw(c, frame, p) {\n  \n}'
function BrushSlider({
  q,
  n,
  apply,
  sequence,
}: {
  q: Program['parameters'][string]
  n: number
  apply: (v: number) => void
  sequence?: boolean
}) {
  const [reading, set] = useState<number>()
  const drag = useRef<{ v?: number } | undefined>(undefined)
  const finish = (keep: boolean) => {
    const pending = drag.current?.v
    drag.current = undefined
    set(undefined)
    if (keep && pending !== undefined && pending !== n) apply(pending)
  }
  return (
    <div
      className="inkScrub"
      onPointerDownCapture={(e) => {
        if (sequence && e.target instanceof HTMLInputElement) {
          drag.current = {}
          e.target.setPointerCapture(e.pointerId)
        }
      }}
      onPointerUpCapture={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => finish(false)}
    >
      <Slider
        label={q.name + '滑杆'}
        value={reading ?? n}
        min={q.min}
        max={q.max}
        step={q.step}
        onChange={(v) => {
          if (drag.current) {
            drag.current.v = v
            set(v)
          } else apply(v)
        }}
      />
      {reading !== undefined && <output>{reading} · 松手应用</output>}
    </div>
  )
}
function Params({ layer, program }: { layer: Layer; program: Program }) {
  const { time, p, seek } = useDesk()
  const [key, name] = useState(''),
    [min, setMin] = useState(0),
    [max, setMax] = useState(100),
    [initial, setInitial] = useState(1)
  const [ease, setEase] = useState<Ease>('hold')
  const [bind, setBind] = useState<Moment>()
  const at = bind ?? time
  return (
    <Section title="参数" actions={<EasePick value={ease} change={setEase} />}>
      {Object.entries(program.parameters).map(([id, q]) => {
        const tr = q.track,
          n = value(tr, time, p),
          kn = tr.keys.find((k) => near(k.t, time))
        const keyAt = (x: number, remove = false) =>
          dispatch({
            op: 'param',
            layer: layer.id,
            param: id,
            frame: remove ? time : (bind ?? kn?.when ?? time),
            value: x,
            ease: kn?.ease ?? ease,
            remove,
          })
        const adjust = (x: number) =>
          tr.keys.length || bind !== undefined
            ? keyAt(x)
            : dispatch({ op: 'program', layer: layer.id, params: { [id]: x } })
        return (
          <div className="inkCaption" key={id}>
            <div className="pLine">
              <b className="pEllipsis" title={id}>
                {q.name}
              </b>
              <span className="grow" />
              <small>{tr.keys.length ? tr.keys.length + ' 键' : '常数'}</small>
              <Btn
                icon
                title={'删除参数和全部键 · ' + id}
                onClick={() => dispatch({ op: 'program', layer: layer.id, params: { [id]: null } })}
              >
                <Trash2 />
              </Btn>
            </div>
            <div className="inkValue">
              <BrushSlider q={q} n={n} apply={adjust} sequence={program.sequence} />
              <Num
                label={'参数 ' + q.name}
                min={q.autoMin ? undefined : q.min}
                max={q.autoMax ? undefined : q.max}
                step={q.step}
                value={n}
                onChange={adjust}
              />
              <KeyButton
                title={q.name}
                current={!!kn}
                keyed={!!tr.keys.length}
                onClick={() => keyAt(n, !!kn)}
              />
            </div>
            {!!tr.keys.length && (
              <div className="inkPills">
                {tr.keys.slice(0, 36).map((k) => (
                  <Btn active={k === kn} key={k.t} onClick={() => seek(k.t)}>
                    {Number(k.t.toFixed(3))} F
                  </Btn>
                ))}
              </div>
            )}
          </div>
        )
      })}
      <Fold title="按节拍打键">
        <When value={at} change={setBind} />
        {bind !== undefined && <Btn onClick={() => setBind(undefined)}>恢复用播放头</Btn>}
      </Fold>
      <Fold title="添加可调参数" open={!Object.keys(program.parameters).length || undefined}>
        <div className="pair">
          <input value={key} aria-label="参数名" placeholder="参数名" onChange={(e) => name(e.target.value)} />
          <Num label="参数初值" prefix="值" value={initial} onChange={setInitial} />
        </div>
        <div className="pair">
          <Num label="最小值" prefix="最小" value={min} onChange={setMin} />
          <Num label="最大值" prefix="最大" value={max} onChange={setMax} />
        </div>
        <Btn
          className="secondary"
          disabled={!key.trim() || Object.hasOwn(program.parameters, key.trim())}
          onClick={() => {
            if (
              dispatch({
                op: 'program',
                layer: layer.id,
                params: { [key.trim()]: { value: initial, min, max } },
              })
            )
              name('')
          }}
        >
          <Plus />
          添加参数
        </Btn>
      </Fold>
    </Section>
  )
}
export function Programs() {
  const { p, playing } = useDesk()
  const { layer, id, change } = useTarget('program')
  return <Editor key={sourceKey(p, id)} layer={layer} id={id} change={change} playing={playing} />
}
function Editor({
  layer,
  id,
  change,
  playing,
}: {
  layer?: Layer
  id: string
  change: (v: string) => void
  playing: boolean
}) {
  const { p, time } = useDesk()
  const pr = layer?.live?.program
  const { target, placement } = usePlacement(id)
  const [mode, choose] = useState('')
  const [name, setName] = useState('程序图层')
  const [file, setFile] = useState('')
  const [params, setParams] = useState('')
  const [alias, setAlias] = useState('')
  const [inputs, link] = useState(pr?.inputs ?? {})
  const [uses, art] = useState(pr?.uses ?? {})
  const [images, setImages] = useState<Record<string, SpriteSheet>>()
  const [picture, pointTo] = useState('')
  const [tile, tileAt] = useState(0)
  const [stamp, rename] = useState('')
  const sheets = images ?? pr?.images ?? {}
  const bitmaps = p.layers.filter((l) => !!l.image)
  const chosen = bitmaps.find((l) => l.id === picture) ?? bitmaps[0]
  const tiles = chosen?.image ? chosen.image.cols * chosen.image.rows : 0
  const aliasOf = stamp.trim() || chosen?.name || ''
  const bound = Object.hasOwn(sheets, aliasOf)
  const bindSheet = () => {
    if (!chosen || !aliasOf) return
    const ref = bindSprite(
      p,
      { layer: chosen.id, tile: Math.min(tiles - 1, tile) },
      () => chosen,
      pr?.outputScale,
    )
    setImages({ ...sheets, [aliasOf]: ref })
    rename('')
  }
  const [ref, setRef] = useState<Contact>()
  const [asset, setAsset] = useState('')
  const [seq, sequence] = useState(!!pr?.sequence)
  const [fixed, freeze] = useState(!!pr?.static)
  const [windows, setWindows] = useState(
    pr?.appearance?.ranges.map((r) => r.from + '-' + r.to).join(', ') ?? '',
  )
  const [skip, setSkip] = useState(!!pr?.appearance?.skipOutside)
  const [upgrade, changeAPI] = useState(false)
  const modern = !pr || pr.api === 3 || upgrade
  const [bank, glyphs] = useState(pr?.glyphs?.text ?? '')
  const [appendGlyphs, append] = useState(true)
  const [font, setFont] = useState(pr?.glyphs?.font ?? 'msyhbd.ttc')
  const [fallback, substitute] = useState(pr?.glyphs?.fallback ?? '')
  const [weight, bold] = useState(pr?.glyphs?.weight)
  const [override, names] = useState(pr?.override?.join(', ') ?? '')
  const [mods, include] = useState(pr?.modules ?? [])
  const [busy, working] = useState(false)
  const [rawSeed, changeSeed] = useState(pr?.seed?.toString() ?? '')
  const [local, refresh] = useState(0)
  const files = p.production?.flat?.modules ?? [],
    library = files.find((v) => v.id === mode)
  const source = mode ? (library?.code ?? '') : (pr?.code ?? blankCode)
  const token = sourceKey(p, mode ? 'file:' + mode : 'program:' + id)
  const draft = drafts.get(token)
  const code = draft?.text ?? source
  const edit = (text: string) => {
    if (text === source) drafts.delete(token)
    else drafts.set(token, { base: draft?.base ?? source, text })
    while (drafts.size > 20) drafts.delete(drafts.keys().next().value!)
    refresh((n) => n + 1)
  }
  const save = async () => {
    if (busy) return
    try {
      working(true)
      if (draft && draft.base !== source) throw Error('这段代码已被更改，请先复制草稿，再点「重新读取」核对。')
      if (mode) {
        const key = library?.id ?? uid()
        const saved = await dispatchAsync({ op: 'module', id: key, name: library?.name ?? file, code })
        if (saved) {
          drafts.delete(token)
          choose(key)
          setFile('')
          notify('已写入公用代码库 · ' + (library?.name ?? file))
        }
        return
      }
      const dest = target(name)
      const init: Record<string, number> = Object.create(null)
      for (const row of params
        .trim()
        .split(/[\n;；]+/)
        .filter(Boolean)) {
        const [k, n] = row.split('=').map((s) => s.trim())
        if (!k || !n || !Number.isFinite(Number(n))) throw Error('参数写成 名称=数值，每行一个')
        init[k] = Number(n)
      }
      const ranges = windows.trim()
        ? windows.split(/[,，;；]/).map((text) => {
            const pair = text.trim().match(/^(\d+(?:\.\d+)?)\s*[-–~～]\s*(\d+(?:\.\d+)?)$/)
            if (!pair) throw Error('出场窗请写成 12-48, 80-96，结束帧不含在内')
            return { from: Number(pair[1]), to: Number(pair[2]) }
          })
        : []
      const saved = await dispatchAsync({
        op: 'program',
        ...dest,
        code,
        appearance: ranges.length ? { ranges, skipOutside: skip } : pr?.appearance ? null : undefined,
        sequence: seq,
        static: fixed || pr?.static ? fixed : undefined,
        ...(modern && {
          images: images ? (Object.keys(images).length ? images : null) : undefined,
          appendGlyphs: appendGlyphs && !!bank && !!pr?.glyphs,
          override: override || pr?.override ? override.split(/[，,\s]+/).filter(Boolean) : undefined,
          glyphs: bank
            ? pr?.glyphs?.text === bank &&
              pr.glyphs.font === font &&
              pr.glyphs.weight === weight &&
              (pr.glyphs.fallback ?? '') === fallback
              ? undefined
              : { text: bank, font, weight, fallback: fallback || undefined }
            : pr?.glyphs
              ? null
              : undefined,
        }),
        ...(upgrade && { api: 3 as const }),
        seed: rawSeed.trim() ? Number(rawSeed) : null,
        params: init,
        modules: mods,
        inputs,
        uses,
        enabled: true,
      })
      if (saved) {
        drafts.delete(token)
        setParams('')
        setImages(undefined)
        change(dest.layer)
        if (!saved.warnings.length) notify('程序已应用 · ' + Math.min(9, p.frames) + ' 帧试画通过')
      }
    } catch (e) {
      problem(e)
    } finally {
      working(false)
    }
  }
  const roles = Object.entries(inputs)
  const title = mode ? '公用代码' : '绘图程序'
  return (
    <Layout
      header={
        <>
          <Target id={id} onChange={change} title="程序层" kind="program" />
          <Clock />
        </>
      }
      guide={!playing && roles.length ? contacts(p, time, Object.values(inputs)) : undefined}
      tools={
        <>
          <Section
            title={mode ? '公用代码库' : (layer?.name ?? '新建程序图层')}
            actions={
              pr && !mode ? (
                <Toggle
                  label="启用"
                  value={pr.enabled}
                  change={(enabled) => dispatch({ op: 'program', layer: id, enabled })}
                />
              ) : undefined
            }
          >
            {!mode && placement}
            {!mode && !layer && (
              <input value={name} aria-label="程序层名称" onChange={(e) => setName(e.target.value)} />
            )}
            {mode ? (
              <>
                {!library && (
                  <input
                    aria-label="模块名称"
                    placeholder="公用代码名称"
                    value={file}
                    onChange={(e) => setFile(e.target.value)}
                  />
                )}
                {library && (
                  <small>
                    已被{' '}
                    {
                      [p, ...(p.clips ?? [])]
                        .flatMap((q) => q.layers)
                        .filter((l) => l.live?.program?.modules?.includes(mode)).length
                    }{' '}
                    个程序层引用，修改会同步。
                  </small>
                )}
                <Btn onClick={() => choose('')}>返回图层代码</Btn>
              </>
            ) : (
              <>
                {!pr && (
                  <textarea
                    rows={2}
                    aria-label="初始参数"
                    value={params}
                    placeholder="可选参数，每行一个。如：风速=5"
                    onChange={(e) => setParams(e.target.value)}
                  />
                )}
                <div className="pLine">
                  <Toggle
                    label="按顺序预跑"
                    value={seq}
                    change={(v) => {
                      sequence(v)
                      if (v) freeze(false)
                    }}
                  />
                  <input
                    aria-label="随机种子"
                    inputMode="numeric"
                    placeholder="种子 · 默认按图层"
                    value={rawSeed}
                    onChange={(e) => changeSeed(e.target.value)}
                  />
                </div>
                <Toggle
                  label="静态层 · 只计算第 0 帧"
                  value={fixed}
                  change={(v) => {
                    freeze(v)
                    if (v) sequence(false)
                  }}
                />
                {modern && (
                  <Fold title={'程序贴图 · ' + Object.keys(sheets).length}>
                    {Object.entries(sheets).map(([name, s]) => (
                      <div className="row" key={name}>
                        <img
                          width={32}
                          height={32}
                          className="stampThumb checker"
                          src={p.assets[s.asset]}
                          alt=""
                        />
                        <span className="pEllipsis" title={name}>
                          {name}
                        </span>
                        <small>
                          {fmt(s.w, 1)} × {fmt(s.h, 1)}
                          {s.cols * s.rows > 1 ? ' · 格 ' + (s.tile ?? 0) : ''}
                        </small>
                        <Btn
                          icon
                          title={'解除贴图 ' + name}
                          onClick={() =>
                            setImages(Object.fromEntries(Object.entries(sheets).filter(([n]) => n !== name)))
                          }
                        >
                          <Trash2 />
                        </Btn>
                      </div>
                    ))}
                    {chosen ? (
                      <>
                        <label className="inkBlock">
                          图片来源
                          <Select
                            label="贴图来源"
                            value={chosen.id}
                            options={bitmaps.map((l) => [l.id, l.name])}
                            onChange={(id) => {
                              pointTo(id)
                              tileAt(0)
                            }}
                          />
                        </label>
                        <label className="inkBlock">
                          代码里的名字 · 留空用图层名
                          <input aria-label="贴图别名" value={stamp} onChange={(e) => rename(e.target.value)} />
                        </label>
                        {tiles > 1 && (
                          <Num
                            label="默认图格"
                            prefix="图格"
                            integer
                            min={0}
                            max={tiles - 1}
                            value={Math.min(tile, tiles - 1)}
                            onChange={tileAt}
                          />
                        )}
                        <Btn className="secondary" onClick={bindSheet}>
                          {bound ? '替换同名贴图' : '绑定贴图'}
                        </Btn>
                      </>
                    ) : (
                      <small>要新增贴图，先在画布中导入图片。</small>
                    )}
                    <small>
                      用 c.sprite("名字", x, y) 从中心盖印。试画并应用后，即使移除来源层也能继续用。
                    </small>
                  </Fold>
                )}
                <Fold title={windows.trim() ? '出场窗 · ' + windows : '出场窗'}>
                  <label className="inkBlock">
                    动作帧范围 · 不含结束帧
                    <input
                      value={windows}
                      placeholder="12-48, 80-96"
                      onChange={(e) => setWindows(e.target.value)}
                    />
                  </label>
                  <Toggle label="窗外无图形、接点或标记，允许跳算" value={skip} change={setSkip} />
                  <small>留空不限制。顺序程序或有接点依赖时仍逐帧计算。</small>
                </Fold>
                {pr && pr.api !== 3 ? (
                  <>
                    <Toggle
                      label={'从画笔 ' + (pr.api ?? 1) + ' 升级到 3'}
                      value={upgrade}
                      change={changeAPI}
                    />
                    {upgrade && (
                      <small role="status">升级可能改变路径和圆角，1.10.0 无法打开。请另存副本。</small>
                    )}
                  </>
                ) : (
                  <small>画笔 API 3</small>
                )}
                {modern && (
                  <Fold title={bank ? '程序字库 · ' + [...new Set(bank)].length + ' 字' : '程序字库'}>
                    {pr?.glyphs && (
                      <Toggle label="保留原字库，仅增补缺字" value={appendGlyphs} change={append} />
                    )}
                    {pr?.glyphs?.outlines.some((g) => g.fallback) && (
                      <small>
                        替代字体：
                        {pr.glyphs.outlines
                          .filter((g) => g.fallback)
                          .slice(0, 8)
                          .map((g) => g.char + ' → ' + g.fallback)
                          .join('，')}
                      </small>
                    )}
                    <label className="inkBlock">
                      需要的字
                      <input value={bank} onChange={(e) => glyphs(e.target.value)} placeholder="文字" />
                    </label>
                    <Typeface {...{ font, setFont, weight, bold, fallback, substitute }} />
                    <small>用 c.text("文字", 60, 120, 80) 在基线上排字，或用 c.glyph("文") 取路径。</small>
                  </Fold>
                )}
                <Fold title={'引用公用代码 · ' + mods.length}>
                  {files.map((m) => (
                    <Toggle
                      key={m.id}
                      label={m.name}
                      value={mods.includes(m.id)}
                      change={(b) => include(b ? [...mods, m.id] : mods.filter((k) => k !== m.id))}
                    />
                  ))}
                  {modern && !!(mods.length || override) && (
                    <label className="inkBlock">
                      替换模块内的函数
                      <input
                        value={override}
                        onChange={(e) => names(e.target.value)}
                        placeholder="多个函数名用逗号分隔"
                      />
                    </label>
                  )}
                  <Btn onClick={() => choose('+')}>
                    <Plus />
                    添加公用代码
                  </Btn>
                </Fold>
                <Fold title={'接点输入 · ' + roles.length}>
                  {roles.map(([key, v]) => (
                    <div key={key} className="pLine">
                      <span className="pEllipsis" title={'c.anchor("' + key + '")'}>
                        {key} ← {p.layers.find((l) => l.id === v.layer)?.name} · {v.point}
                      </span>
                      <span className="grow" />
                      <Btn
                        icon
                        title={'移除输入 ' + key}
                        onClick={() => link(Object.fromEntries(roles.filter(([k]) => k !== key)))}
                      >
                        <Trash2 />
                      </Btn>
                    </div>
                  ))}
                  <RefChoice label="程序输入" value={ref} change={setRef} exclude={id} />
                  <div className="pLine">
                    <input
                      value={alias}
                      aria-label="输入名"
                      placeholder={ref?.point ?? '输入名'}
                      onChange={(e) => setAlias(e.target.value)}
                    />
                    <Btn
                      disabled={!ref?.point}
                      onClick={() => {
                        if (ref) link({ ...inputs, [alias || ref.point]: ref })
                        setAlias('')
                      }}
                    >
                      加入
                    </Btn>
                  </div>
                  <small>c.anchor("输入名") 读取接点。连线输入还可用 c.cord("输入名").at(0.3) 沿线取点。</small>
                </Fold>
                <Fold title={'画稿引用 · ' + Object.keys(uses).length}>
                  <Select
                    label="引用画稿"
                    value={asset}
                    onChange={setAsset}
                    options={[
                      ['', '选择画稿'],
                      ...(p.production?.flat?.drawings ?? []).map((a) => [a.id, a.name] as const),
                    ]}
                  />
                  <Btn
                    disabled={!asset}
                    onClick={() => {
                      const a = p.production?.flat?.drawings.find((a) => a.id === asset)
                      if (a) art({ ...uses, [a.name]: a.id })
                    }}
                  >
                    加入引用
                  </Btn>
                  <div className="inkPills">
                    {Object.entries(uses).map(([k]) => (
                      <Btn
                        key={k}
                        title={'移除 c.art("' + k + '")'}
                        onClick={() =>
                          art(Object.fromEntries(Object.entries(uses).filter(([key]) => key !== k)))
                        }
                      >
                        {k} ×
                      </Btn>
                    ))}
                  </div>
                </Fold>
              </>
            )}
            <Btn
              className="primary"
              disabled={busy || !code.trim() || (mode === '+' && !file.trim())}
              onClick={save}
            >
              <Check />
              {busy ? '正在试画…' : mode ? '保存公用代码' : '试画并应用'}
            </Btn>
            {library && (
              <Btn
                className="trash"
                onClick={() => {
                  if (dispatch({ op: 'module', id: mode, remove: true })) choose('')
                }}
              >
                删除未引用的模块
              </Btn>
            )}
          </Section>
          {pr && layer && !mode && <Params layer={layer} program={pr} />}
          {pr && !mode && (
            <Section title="转为普通画格">
              <small>
                {pr.images
                  ? '盖印贴图请保留程序层或导出 PNG 序列。'
                  : '保留程序和参数，停用实时计算。连续相同的画面只存一格。'}
              </small>
              <Btn
                className="secondary"
                disabled={!pr.enabled || busy || !!pr.images}
                onClick={async () => {
                  working(true)
                  const r = await dispatchAsync({ op: 'bake', layer: id })
                  working(false)
                  if (r) notify('烘焙完成 · ' + (r.results[0] as { cells: number }).cells + ' 格')
                }}
              >
                烘焙 {p.frames} 帧
              </Btn>
            </Section>
          )}
          {!mode && (
            <Section title="画笔接口">
              <small>
                c.width / height / fps · c.time（秒）· c.beat（拍）
                <br />
                c.path(d, 填色, 线色, 线宽)
                <br />
                c.circle(x, y, 半径, 填色)
                <br />
                c.point("名称", x, y) · c.art("画稿名")
                <br />
                {modern && (
                  <>
                    贴图：c.sprite("名字", x, y, &#123;rotation: 0, scale: 1&#125;)。旋转用弧度，叠光用
                    lighter。
                    <br />
                  </>
                )}
                支持 Canvas 路径、裁切、变换和分件。
                <br />
                本层挖洞：先 c.save()，设 c.globalCompositeOperation = "destination-out"，画完 c.restore()。
              </small>
            </Section>
          )}
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <Braces size={17} />
          <Select
            label="编辑的代码"
            value={mode}
            options={[
              ['', '本层 · draw'],
              ...files.map((v) => [v.id, '公用 · ' + v.name] as const),
              ['+', '＋ 新建公用代码'],
            ]}
            onChange={choose}
          />
          <small>
            {draft ? '未应用 · ' : ''}
            {code.length.toLocaleString()} 字符
          </small>
          <span className="grow" />
          <LoadText
            label="读入 JS"
            accept=".js,.txt"
            read={(text, name) => {
              edit(text)
              if (mode === '+') setFile(name)
            }}
          />
          <Btn
            title="重新读取"
            disabled={!draft}
            onClick={() => {
              drafts.delete(token)
              refresh(local + 1)
            }}
          >
            <RotateCcw />
            重新读取
          </Btn>
        </div>
        <textarea
          aria-label={title}
          className="inkCode"
          spellCheck={false}
          value={code}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
      </div>
    </Layout>
  )
}
