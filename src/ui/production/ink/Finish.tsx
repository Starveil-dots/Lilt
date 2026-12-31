import { useEffect, useRef, useState } from 'react'
import { Contrast, Palette, Download, Plus, Trash2, ScanEye } from 'lucide-react'
import { fmt, clamp, type Moment, type Ease } from '../../../core/model'
import { clipID } from '../../../core/production/data'
import type { Grade as Look, CheckException } from '../../../core/ink/schema'
import { rimAngle } from '../../../core/ink/rim'
import type { FlatReport } from '../../../core/ink/audit'
import { Btn, Num, Select, Color } from '../../parts'
import { Layout, useDesk, Section, Field, LayerChecks } from '../Workspace'
import { dispatch } from '../../../production'
import { problem, notify } from '../../../studio'
import { download } from '../../../io'
import { ScopeChoice, Toggle, Fold, lines, safe, marker, When, EasePick, CueRange } from './kit'
import { FlashFile } from './FlashFile'
import { useRim } from './Rim'

const colorsOf = (s: string) =>
  s
    .trim()
    .split(/[,，、;\s]+/)
    .filter(Boolean)
export function StyleForm({
  description,
  set,
  colors,
  palette,
}: {
  description: string
  set: (v: string) => void
  colors: string
  palette: (v: string) => void
}) {
  const list = colorsOf(colors)
  return (
    <div className="inkBlock">
      <textarea
        aria-label="工程画风说明"
        maxLength={10000}
        placeholder="画风说明，AI 画图时会读取"
        value={description}
        rows={3}
        onChange={(e) => set(e.target.value)}
      />
      <textarea
        rows={2}
        aria-label="工程色表"
        placeholder="色表 · 每色一个 #RRGGBB，明暗两色在前"
        value={colors}
        onChange={(e) => palette(e.target.value)}
      />
      {!!list.length && (
        <div className="inkPills">
          {list.map((v, i) =>
            /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(v) ? (
              <Color
                key={i}
                label={'色表 ' + (i + 1)}
                color={v}
                onChange={(s) => palette(list.map((x, j) => (i === j ? s : x)).join(' '))}
              />
            ) : (
              <span key={i} className="inkIssue">
                {v}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  )
}
function Style() {
  const { p } = useDesk()
  const b = p.production?.flat
  const [description, set] = useState(b?.style ?? '')
  const [colors, palette] = useState(b?.colors.join(' ') ?? '')
  return (
    <Section title="工程画风" actions={<Palette size={16} />}>
      <StyleForm {...{ description, set, colors, palette }} />
      <Btn
        className="secondary"
        onClick={() => {
          if (dispatch({ op: 'style', description, colors: colorsOf(colors) })) notify('画风说明与色表已保存')
        }}
      >
        保存画风与色表
      </Btn>
    </Section>
  )
}
export function Grade() {
  const { p, scope, active } = useDesk()
  const [id, change] = useState('')
  const effects =
    p.production?.flat?.grades.filter((a) =>
      scope.shot ? a.shot === scope.shot : a.clip === clipID(p) && !a.shot,
    ) ?? []
  const g = effects.find((q) => q.id === id)
  return <Appearance key={JSON.stringify([g, active, scope.shot, clipID(p)])} {...{ g, effects, change }} />
}
function Appearance({ g, change, effects }: { g?: Look; change: (id: string) => void; effects: Look[] }) {
  const { p, active, scope, show, seek, pick, time } = useDesk()
  const b = p.production?.flat
  const [all, whole] = useState(!g?.layers.length)
  const [ids, set] = useState(g?.layers ?? [active])
  const [width, line] = useState(g?.outline ?? 4)
  const [outline, enable] = useState(!!g?.outline)
  const [color, ink] = useState(g?.color ?? b?.colors[1] ?? '#ffffff')
  const [blend, swapBlend] = useState(g?.blend ?? false)
  const [at, bind] = useState<Moment>()
  const [ease, tween] = useState<Ease>('linear')
  const crops = p.layers.find((l) => l.id === active)?.live?.clipKeys
  const [on, toggle] = useState(false)
  const [from, begin] = useState<Moment>(g?.fromWhen ?? g?.from ?? 0)
  const [to, end] = useState<Moment>(g?.toWhen ?? g?.to ?? p.frames)
  const [input, write] = useState(
    Object.entries(g?.map ?? {})
      .map(([a, b]) => a + ' → ' + b)
      .join('\n'),
  )
  const [path, clip] = useState(g?.clipPath ?? '')
  const [local, localPath] = useState(p.layers.find((l) => l.id === active)?.live?.clip ?? '')
  const shot = p.production?.shots.find((s) => s.id === scope.shot)
  const rim = useRim({
    g,
    all,
    ids,
    from: shot?.from ?? from,
    to: shot?.to ?? to,
    selectLayer: () => whole(false),
  })
  const removeLight = !!g?.rim && !rim.value && !outline && !input.trim() && !path.trim() && !g.clipKeys?.length
  const writeGrade = (invert: boolean) =>
    safe(() => {
      if (g && removeLight && !invert) {
        if (dispatch({ op: 'grade', id: g.id, remove: true })) change('')
        return
      }
      const pairs = lines(input).map((s) => s.split(/\s*(?:→|->|=|,|，|\s)\s*/))
      if (!invert && pairs.some((r) => r.length !== 2)) throw Error('每行需要一对颜色，如 #161420 → #fffbed')
      const result = dispatch({
        op: 'grade',
        id: g?.id,
        shot: g?.shot ?? scope.shot,
        layers: all ? [] : ids,
        from: shot ? (g?.fromWhen ?? g?.from ?? shot.from) : from,
        to: shot ? (g?.toWhen ?? g?.to ?? shot.to) : to,
        color,
        outline: outline ? width : null,
        rim: rim.value,
        clipPath: g?.clipKeys?.length && path.trim() === (g.clipPath ?? '') ? undefined : path.trim() || null,
        blend,
        invert,
        map: invert ? undefined : pairs.length ? Object.fromEntries(pairs) : null,
      })
      if (result) {
        change((result.results[0] as Look).id)
        notify('外观已应用，原始线稿未修改')
      }
    })
  const apply = (
    <Btn className="primary" disabled={!all && !ids.length} onClick={() => writeGrade(false)}>
      {removeLight ? '移除亮边' : g ? '更新外观' : '添加外观'}
    </Btn>
  )
  const controls = (
    <Section title={g ? '调整外观' : '添加外观'}>
      <Toggle label={shot ? '整个镜头' : '整个动作'} value={all} change={whole} />
      {!all && <LayerChecks p={p} ids={ids} set={set} label="轮廓组" />}
      {!shot && <CueRange title="效果" from={from} to={to} begin={begin} end={end} />}
      {rim.tools}
      {rim.value && apply}
      <Toggle label="整组外轮廓" value={outline} change={enable} />
      {outline && (
        <div className="pLine">
          <Color label="外轮廓颜色" color={color} onChange={ink} />
          <Num label="外轮廓宽度" prefix="外扩" min={0.001} suffix="px" value={width} onChange={line} />
        </div>
      )}
      <Btn className="secondary" onClick={() => writeGrade(true)}>
        <Contrast />
        对调色表前两色
      </Btn>
      <Toggle label="对调时互换正片叠底与滤色" value={blend} change={swapBlend} />
      <Fold title="自定义换色与组裁切" open={on || undefined}>
        <textarea
          aria-label="换色映射"
          value={input}
          rows={3}
          placeholder={'每行一对颜色\n#181820 → #fdf0cb'}
          onChange={(e) => {
            toggle(true)
            write(e.target.value)
          }}
        />
        <textarea
          aria-label="组裁切路径"
          value={path}
          rows={2}
          placeholder="画布坐标的 SVG 路径"
          onChange={(e) => clip(e.target.value)}
        />
      </Fold>
      {!rim.value && apply}
      {!shot && (
        <Fold title="当前图层局部裁切">
          <small>{p.layers.find((l) => l.id === active)?.name}</small>
          <textarea
            value={local}
            aria-label="图层裁切路径"
            onChange={(e) => localPath(e.target.value)}
            placeholder="图层坐标的 SVG 路径"
          />
          <When value={at ?? time} change={bind} label="裁切时刻" />
          <EasePick value={ease} change={tween} />
          <Btn
            className="secondary"
            onClick={() =>
              dispatch({ op: 'crop', layer: active, path: local.trim() || null, frame: at ?? time, ease })
            }
          >
            写入裁切键
          </Btn>
          {at !== undefined && <Btn onClick={() => bind(undefined)}>跟随播放头</Btn>}
          {crops?.map((k) => (
            <div className="pLine" key={k.t}>
              <Btn
                onClick={() => {
                  seek(k.t)
                  bind(k.when ?? k.t)
                  localPath(k.path ?? '')
                  tween(k.ease)
                }}
              >
                {fmt(k.t)} F · {k.path ? '裁切' : '取消裁切'}
              </Btn>
              <Btn
                icon
                title="删除裁切键"
                onClick={() => dispatch({ op: 'crop', layer: active, frame: k.t, remove: true })}
              >
                <Trash2 />
              </Btn>
            </div>
          ))}
          <Btn onClick={() => dispatch({ op: 'crop', layer: active, path: local.trim() || null })}>
            {crops?.length ? '替换全部裁切键为静态设置' : local ? '应用图层裁切' : '清除图层裁切'}
          </Btn>
        </Fold>
      )}
    </Section>
  )
  return (
    <Layout
      compact
      showing={rim.showing}
      hint={rim.hint}
      guide={rim.guide}
      gesture={rim.gesture}
      header={
        <>
          <Select
            label="外观范围"
            value={scope.shot ?? ''}
            options={[['', '当前动作'], ...(p.production?.shots.map((s) => [s.id, s.name] as const) ?? [])]}
            onChange={(v) => {
              change('')
              show(v ? { shot: v } : {})
            }}
          />
          {!scope.shot && (
            <Select
              label="局部裁切图层"
              value={active}
              options={p.layers.map((l) => [l.id, l.name])}
              onChange={pick}
            />
          )}
          {rim.header}
        </>
      }
      tools={
        <>
          {controls}
          <Style key={JSON.stringify([b?.style, b?.colors])} />
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>分层外观</h2>
          <Btn onClick={() => change('')}>
            <Plus />
            新外观
          </Btn>
          <span className="grow" />
          {g && (
            <Btn
              className="trash"
              onClick={() => {
                if (dispatch({ op: 'grade', id: g.id, remove: true })) change('')
              }}
            >
              <Trash2 />
              移除选中效果
            </Btn>
          )}
        </div>
        <div className="inkDeck vertical">
          {effects.map((e) => (
            <button
              type="button"
              className="inkRow"
              key={e.id}
              aria-pressed={g === e}
              onClick={() => {
                change(e.id)
                seek(scope.shot ? 0 : e.from)
              }}
            >
              <strong>
                {fmt(e.from, 1)}–{fmt(e.to, 1)} F
              </strong>
              <span className="pEllipsis">
                {[
                  e.rim
                    ? '自动亮边 · ' + fmt(e.rim.angle ?? rimAngle, 1) + '°' + (e.rim.fill ? ' + 补光' : '')
                    : '',
                  e.outline ? '外边 ' + e.outline + ' px' : '',
                  e.map ? Object.keys(e.map).length + ' 色映射' : '',
                  e.clipPath ? '裁切' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <small>{e.layers.length ? e.layers.length + ' 层' : scope.shot ? '整镜' : '整个动作'}</small>
            </button>
          ))}
          {!effects.length && (
            <p className="inkEmpty">给人物打亮边时，把头发、衣服和手脚勾在同一组，不选背景。</p>
          )}
        </div>
      </div>
    </Layout>
  )
}
type Report = Omit<FlatReport, 'montage'> & { montage?: string }
const names: Record<string, string> = {
  freeze: '停帧',
  flash: '分区闪烁',
  windowFlash: '滑窗闪烁',
  windowRed: '滑窗红闪',
  jump: '跳变',
  gap: '闪没',
  cut: '切点',
  empty: '空画',
  size: '数据量',
  program: '程序错误',
  red: '红闪',
  transparent: '透明',
  undeclaredText: '未报字框',
  speed: '限速',
  corner: '尖角',
  detach: '线头',
  margin: '字距',
  palette: '表外色',
}
export function Audit() {
  const { p, view, scope, seek, pause, time } = useDesk()
  const [report, result] = useState<Report>()
  const [filter, choose] = useState(''),
    [current, select] = useState(-1)
  const [progress, set] = useState<number>()
  const [from, begin] = useState(0),
    [to, end] = useState(view.frames)
  const [freeze, n] = useState(8),
    [degrees, angle] = useState(85),
    [margin, space] = useState(Math.min(view.width, view.height) * 0.04)
  const [gap, limit] = useState(2),
    [span, width] = useState(Math.min(view.width, view.height) * 0.16)
  const [count, amount] = useState(36)
  const abort = useRef<AbortController>(undefined)
  const [gallery, open] = useState(false)
  const [reason, explain] = useState('')
  const [keywords, setKeywords] = useState('')
  const [corners, showCorners] = useState(false)
  const [restrict, limitArea] = useState(true)
  const [radius, setRadius] = useState(30)
  const exceptions = p.production?.flat?.ignores ?? []
  const running = progress !== undefined
  useEffect(() => {
    result(undefined)
    select(-1)
    begin(0)
    end(view.frames)
    set(undefined)
    return () => abort.current?.abort()
  }, [p, view, scope.shot, scope.film])
  const check = async () => {
    pause()
    set(0)
    choose('')
    open(false)
    select(-1)
    const token = new AbortController()
    abort.current = token
    try {
      const { audit } = await import('../../../core/ink/audit')
      const { montage, ...data } = await audit(
        view,
        {
          from,
          to,
          freeze,
          gap,
          degrees,
          margin,
          span,
          limit: count,
          montage: true,
          corners,
          points: keywords.trim()
            ? keywords
                .trim()
                .split(/[，,\s]+/)
                .filter(Boolean)
            : undefined,
        },
        set,
        () => token.signal.aborted,
        true,
      )
      if (!token.signal.aborted) result({ ...data, montage: montage?.toDataURL() })
    } catch (e) {
      if (!token.signal.aborted) problem(e)
    } finally {
      if (abort.current === token) set(undefined)
    }
  }
  const save = async () => {
    if (!report?.montage) return
    const name = p.name + '-接点放大-' + report.contacts.page
    try {
      if (!window.lilt) return download(await (await fetch(report.montage)).blob(), name + '.png')
      const v = await window.lilt.saveBitmap(report.montage, name)
      if (v) notify('已保存 · ' + v.path)
    } catch (e) {
      problem(e)
    }
  }
  const pageTo = async (page: number) => {
    const c = report?.contacts
    if (!report || !c?.other || page < 1 || page > c.pages || running) return
    const token = abort.current
    if (!token || token.signal.aborted) return
    set(0)
    try {
      const { contactSheet } = await import('../../../core/ink/audit')
      const tiles = c.other.slice((page - 1) * c.limit, page * c.limit)
      const image = await contactSheet(view, tiles, c.size, c.span, () => token.signal.aborted)
      if (!token.signal.aborted)
        result({ ...report, contacts: { ...c, page, tiles }, montage: image?.toDataURL() })
    } catch (e) {
      if (!token.signal.aborted) problem(e)
    } finally {
      if (abort.current === token) set(undefined)
    }
  }
  const issue = report?.issues[current]
  return (
    <Layout
      header={
        <>
          <ScopeChoice />
          <span className="grow" />
          {report && (
            <small>
              已检 {report.frames} 帧 · {report.total} 处问题 · {report.reviewCount} 处待看 ·{' '}
              {report.ignoredCount} 处例外
            </small>
          )}
        </>
      }
      guide={(c, r) => {
        if (issue?.where && (issue.at ?? issue.frame) === time)
          marker(c, r, issue.where.x, issue.where.y, issue.label, '#ffab8c')
      }}
      tools={
        <>
          <Section title="检查范围">
            <div className="pair">
              <Num
                label="检查起帧"
                prefix="起"
                value={from}
                min={0}
                integer
                max={view.frames - 1}
                onChange={begin}
              />
              <Num label="检查止帧" prefix="止" value={to} min={1} integer max={view.frames} onChange={end} />
            </div>
            <Fold title="阈值与拼图尺寸">
              <div className="pair">
                <Num
                  label="连续冻结帧数"
                  prefix="冻结"
                  min={2}
                  integer
                  suffix="帧"
                  value={freeze}
                  onChange={n}
                />
                <Num
                  label="线条最小夹角"
                  prefix="角度"
                  min={0}
                  max={180}
                  suffix="°"
                  value={degrees}
                  onChange={angle}
                />
              </div>
              <div className="pair">
                <Num label="脱手距离" prefix="脱手" min={0} suffix="px" value={gap} onChange={limit} />
                <Num label="安全字距" prefix="字距" min={0} suffix="px" value={margin} onChange={space} />
              </div>
              <div className="pair">
                <Num label="放大范围" prefix="取景" min={1} suffix="px" value={span} onChange={width} />
                <Num
                  label="拼图上限"
                  prefix="最多"
                  min={1}
                  max={96}
                  integer
                  value={count}
                  suffix="格"
                  onChange={amount}
                />
              </div>
              <label className="inkBlock">
                放大接点关键词
                <input
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder="默认手部，也可填 脚，膝，发根"
                />
              </label>
              <label className="check">
                <input type="checkbox" checked={corners} onChange={(e) => showCorners(e.target.checked)} />
                将尖角放进拼图
              </label>
            </Fold>
            {running ? (
              <>
                <progress value={progress} max={1} />
                <Btn onClick={() => abort.current?.abort()}>停止检查</Btn>
              </>
            ) : (
              <Btn className="primary" onClick={check}>
                <ScanEye />
                逐帧检查
              </Btn>
            )}
            <small>滑窗检查局部闪烁和缓变；仅分区触发的画面列为待看。</small>
          </Section>
          <FlashFile disabled={running} />
          {(exceptions.length > 0 || issue) && (
            <Section title="检查例外">
              {issue && !scope.shot && issue.kind !== 'program' && (
                <>
                  <small>
                    {names[issue.kind]} · {issue.frame}–{issue.end ?? issue.frame} F
                  </small>
                  {issue.kind === 'corner' && issue.where && (
                    <>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={restrict}
                          onChange={(e) => limitArea(e.target.checked)}
                        />
                        只放行这个尖角附近
                      </label>
                      {restrict && (
                        <Field title="中心向外">
                          <Num label="尖角例外半边长" value={radius} min={1} suffix="px" onChange={setRadius} />
                        </Field>
                      )}
                    </>
                  )}
                  {/flash|red/i.test(issue.kind) && (
                    <small>最多放行每秒 {issue.amount} 次，超过后重新提示。</small>
                  )}
                  <label className="inkBlock">
                    例外原因
                    <input
                      value={reason}
                      onChange={(e) => explain(e.target.value)}
                      placeholder="例如：片尾海报静止"
                    />
                  </label>
                  <Btn
                    disabled={!reason.trim()}
                    onClick={() => {
                      const layer = issue.layer
                      const ids =
                        layer && layer !== '背景' && (scope.film || p.layers.some((l) => l.id === layer))
                          ? [layer]
                          : []
                      if (
                        dispatch({
                          op: 'checkIgnore',
                          film: !!scope.film,
                          kind: issue.kind as CheckException['kind'],
                          reason: reason.trim(),
                          max: /flash|red/i.test(issue.kind) ? issue.amount : undefined,
                          region:
                            issue.kind === 'corner' && issue.where && restrict
                              ? [issue.where.x - radius, issue.where.y - radius, radius * 2, radius * 2]
                              : undefined,
                          from: issue.frame,
                          to: (issue.end ?? issue.frame) + 1,
                          layers: ids,
                        })
                      ) {
                        explain('')
                        notify('已记录例外，请重新检查')
                      }
                    }}
                  >
                    将这段记为例外
                  </Btn>
                </>
              )}
              {exceptions.map((rule) => (
                <div key={rule.id} className="pLine">
                  <small className="grow">
                    {names[rule.kind]} · {rule.from}–{rule.to - 1} F · {rule.reason}
                  </small>
                  <Btn
                    icon
                    title="取消检查例外"
                    onClick={() => dispatch({ op: 'checkIgnore', id: rule.id, remove: true })}
                  >
                    <Trash2 />
                  </Btn>
                </div>
              ))}
            </Section>
          )}
          {report && (
            <>
              <Section title="检查结果">
                <Field title="滑窗明暗 / 红闪">
                  <b>
                    {report.flash.window.peak} / {report.flash.window.red} 次
                  </b>
                </Field>
                <Field title="分区明暗往返">
                  <b>{report.flash.peak} 次</b>
                </Field>
                <Field title="饱和红往返">
                  <b>{report.flash.red} 次 / 秒</b>
                </Field>
                <Field title="含透明区">
                  <b>{report.transparent.count} 帧</b>
                </Field>
                {!!report.reviewCount && (
                  <Fold title={'待看 · ' + report.reviewCount} open>
                    {report.reviews.map((item, i) => (
                      <Btn key={i} onClick={() => seek(item.at ?? item.frame)}>
                        {item.frame} F · {item.label}
                      </Btn>
                    ))}
                  </Fold>
                )}
                <div role="status">
                  {report.warnings.map((v, i) => (
                    <p key={i}>{v}</p>
                  ))}
                  {report.newlyIgnoredCount > 0 && <p>例外内新增 {report.newlyIgnoredCount} 处，请确认。</p>}
                  {report.contacts.notice && (
                    <small>
                      {report.contacts.notice}。{report.contacts.skipped.slice(0, 10).join('、')}
                    </small>
                  )}
                </div>
                {report.ignoredCount > 0 && (
                  <Fold title={'已记录例外 · ' + report.ignoredCount}>
                    {report.ignored.map((v, i) => (
                      <Btn key={i} onClick={() => seek(v.frame)}>
                        {names[v.kind]} · {v.frame} F · {v.reason}
                      </Btn>
                    ))}
                  </Fold>
                )}
                {report.text.unverified.length > 0 && (
                  <small>
                    未申报文字框的程序层：{report.text.unverified.length}。用 c.letter 申报后可查边距。
                  </small>
                )}
                <Field title="线头最大偏差">
                  <b>{report.lines.samples ? fmt(report.lines.largestGap, 2) + ' px' : '未检测到连线'}</b>
                </Field>
                <Field title="文字最小边距">
                  <b>{report.text.count ? fmt(report.text.worst[0].margin, 2) + ' px' : '未检测到文字'}</b>
                </Field>
                <Field title="绘图颜色">
                  <b>
                    {report.palette.distinct} 色 ·{' '}
                    {report.palette.defined ? report.palette.outside.length + ' 色表外' : '未指定色表'}
                  </b>
                </Field>
                <div className="inkPills">
                  {report.palette.colors.map((c) => (
                    <span
                      className="inkSwatch"
                      key={c}
                      title={c}
                      style={{ background: c, minWidth: 17, maxWidth: 38 }}
                    />
                  ))}
                </div>
                {report.text.count > 0 && (
                  <Fold title="查看逐字边距">
                    {report.text.worst.map((w, i) => (
                      <Btn
                        key={i}
                        title={
                          '左 ' +
                          fmt(w.left, 1) +
                          ' · 上 ' +
                          fmt(w.top, 1) +
                          ' · 右 ' +
                          fmt(w.right, 1) +
                          ' · 下 ' +
                          fmt(w.bottom, 1)
                        }
                        onClick={() => seek(w.frame)}
                      >
                        {w.char} · {fmt(w.margin, 2)} px · {w.frame} F
                      </Btn>
                    ))}
                  </Fold>
                )}
              </Section>
              <Section title="接点与局部">
                {report.montage ? (
                  <>
                    <button
                      type="button"
                      className="inkTile"
                      aria-label="查看放大拼图"
                      onClick={() => open(true)}
                    >
                      <img className="inkMontage" alt="接点拼图缩略" src={report.montage} />
                    </button>
                    {report.contacts.pages > 1 && (
                      <div className="pLine">
                        <Btn
                          disabled={running || report.contacts.page <= 1}
                          onClick={() => pageTo(report.contacts.page - 1)}
                        >
                          上一页
                        </Btn>
                        <small>
                          {report.contacts.page} / {report.contacts.pages} · 共 {report.contacts.total} 格
                        </small>
                        <Btn
                          disabled={running || report.contacts.page === report.contacts.pages}
                          onClick={() => pageTo(report.contacts.page + 1)}
                        >
                          下一页
                        </Btn>
                      </div>
                    )}
                    <div className="pair">
                      <Btn onClick={() => open(true)}>放大看 {report.contacts.tiles.length} 格</Btn>
                      <Btn className="secondary" onClick={save}>
                        <Download />
                        存为 PNG
                      </Btn>
                    </div>
                  </>
                ) : (
                  <small>在「阈值与拼图尺寸」里指定接点，或选中尖角再检查。</small>
                )}
              </Section>
            </>
          )}
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <Btn
            active={!filter && !gallery}
            onClick={() => {
              open(false)
              choose('')
            }}
          >
            全部
          </Btn>
          {Object.entries(names)
            .filter(
              ([key]) =>
                ['freeze', 'corner', 'detach', 'margin', 'palette'].includes(key) || report?.counts[key],
            )
            .map(([key, name]) => (
              <Btn
                key={key}
                disabled={!report?.counts[key]}
                active={filter === key && !gallery}
                onClick={() => {
                  open(false)
                  choose(key)
                }}
              >
                {name} {report?.counts[key] ?? 0}
              </Btn>
            ))}
          {report?.montage && (
            <Btn active={gallery} onClick={() => open(!gallery)}>
              拼图
            </Btn>
          )}
        </div>
        <div className="inkDeck vertical">
          {report?.montage && gallery ? (
            <img
              className="inkMontage"
              alt="接点与局部放大拼图，点击定位"
              src={report.montage}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect(),
                  tiles = report.contacts.tiles,
                  cols = Math.min(4, tiles.length)
                const i =
                  Math.floor(((e.clientY - r.top) / r.height) * Math.ceil(tiles.length / cols)) * cols +
                  Math.floor(((e.clientX - r.left) / r.width) * cols)
                seek(tiles[clamp(i, 0, tiles.length - 1)].frame)
              }}
            />
          ) : report?.total ? (
            <>
              {report.issues.map((v, i) =>
                filter && filter !== v.kind ? null : (
                  <button
                    type="button"
                    className="inkRow"
                    key={i}
                    aria-pressed={i === current}
                    onClick={() => {
                      select(i)
                      seek(v.at ?? v.frame)
                    }}
                  >
                    <strong>
                      {v.frame}
                      {v.end && v.end !== v.frame ? '–' + v.end : ''} F
                    </strong>
                    <span className="pEllipsis" title={v.label}>
                      {v.label}
                    </span>
                    <small>
                      {v.shot && v.shot + ' · '}
                      {v.layer === '__lilt_captions'
                        ? '字幕'
                        : (p.layers.find((l) => l.id === v.layer)?.name ?? v.layer)}
                    </small>
                  </button>
                ),
              )}
              {report.issues.length < report.total && (
                <p className="inkEmpty">显示前 {report.issues.length} 处。缩小范围继续检查。</p>
              )}
            </>
          ) : (
            <p className="inkEmpty">
              {report
                ? report.reviewCount
                  ? '还有 ' + report.reviewCount + ' 处闪烁待看，点击右侧条目定位。'
                  : '当前抽样与阈值下没有待复看项。'
                : '检查后点击结果回到对应帧。'}
            </p>
          )}
        </div>
      </div>
    </Layout>
  )
}
