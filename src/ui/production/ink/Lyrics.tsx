import { useEffect, useState } from 'react'
import { Check, Download, Plus, Trash2 } from 'lucide-react'
import { type Moment, type Ease, type Point, fmt, near, clamp } from '../../../core/model'
import { value, transform, inverse, point } from '../../../core/motion'
import { type Lettering, type SubTrack, type Vec } from '../../../core/ink/schema'
import { labelMarks } from '../../../core/ink/letters'
import { parseSRT } from '../../../core/ink/type-edit'
import { clipID } from '../../../core/production/data'
import { evaluate } from '../../../core/production/evaluate'
import { transcript, inheritedTrack } from '../../../core/ink/captions'
import { dispatchAsync, dispatch } from '../../../production'
import { notify, problem } from '../../../studio'
import { download } from '../../../io'
import { Btn, Num, Select, KeyButton, Color } from '../../parts'
import { Layout, useDesk, Section, Field, type Gesture, type Guide } from '../Workspace'
import {
  Target,
  usePlacement,
  Clock,
  Toggle,
  When,
  Fold,
  LoadText,
  EasePick,
  marker,
  XY,
  useTarget,
} from './kit'

import { Font, Typeface } from './Typeface'
function Colors({
  fill,
  ink,
  line,
  edge,
}: {
  fill: string
  ink: (s: string) => void
  line: string
  edge: (s: string) => void
}) {
  return (
    <div className="pair">
      <Field title="字色">
        <Color color={fill} label="字色" onChange={ink} />
      </Field>
      <Field title="包边">
        <Color color={line} label="包边色" onChange={edge} />
      </Field>
    </div>
  )
}
function GlyphPanel({ type, id, i, pos }: { type: Lettering; id: string; i: number; pos?: Point }) {
  const { p, time, seek } = useDesk()
  const char = type.glyphs[i].char
  const g = type.chars[i],
    when = type.onsets[i]
  const [ease, change] = useState<Ease>('hold')
  const [bind, set] = useState<Moment>()
  const base = { op: 'glyph' as const, layer: id, index: i }
  const live = g
    ? {
        dx: value(g.dx, time, p),
        dy: value(g.dy, time, p),
        angle: value(g.angle, time, p),
        scale: value(g.scale, time, p),
      }
    : { dx: 0, dy: 0, angle: 0, scale: 100 }
  const origin: Vec = [g?.x ?? (pos ? pos.x - live.dx : type.x), g?.y ?? (pos ? pos.y - live.dy : type.y)]
  const keys = Array.from(
    new Set(g ? [g.dx, g.dy, g.angle, g.scale].flatMap((q) => q.keys.map((k) => k.t)) : []),
  ).sort((a, b) => a - b)
  const apply = () => {
    const r = dispatch({ ...base, onset: bind ?? when.when ?? when.t })
    if (r) {
      set(undefined)
      const next = r.results[0]
      if (next) notify('已调整「' + char + '」的入场时间')
    }
  }
  return (
    <Section
      title={'第 ' + (i + 1) + ' 字 · ' + char}
      actions={
        <Btn
          title="恢复跟随整行排版并移除该字动作"
          disabled={!g}
          onClick={() => dispatch({ ...base, remove: true })}
        >
          复位单字
        </Btn>
      }
    >
      <When label="单字进场" value={bind ?? when.when ?? when.t} change={set} />
      <div className="pair">
        <Btn
          onClick={() => {
            set(undefined)
            dispatch({ ...base, onset: time })
          }}
        >
          从当前帧进场
        </Btn>
        <Btn className="secondary" onClick={apply} disabled={bind === undefined}>
          应用落点
        </Btn>
      </div>
      <XY value={origin} label="单字中心" change={([x, y]) => dispatch({ ...base, x, y })} />
      <div className="pair">
        <Num
          label="单字大小"
          prefix="字号"
          min={0.01}
          value={g?.size ?? type.size}
          onChange={(size) => dispatch({ ...base, size })}
        />
        <Num
          label="单字角度"
          prefix="角度"
          suffix="°"
          value={g?.rotation ?? 0}
          onChange={(rotation) => dispatch({ ...base, rotation })}
        />
      </div>
      <Field title="单字颜色">
        <Color
          label="单字色"
          color={g?.color ?? type.color}
          onChange={(color) => dispatch({ ...base, color })}
        />
      </Field>
      <Fold title={'单字动作 · ' + keys.length + ' 个落点'}>
        <Field title="插值">
          <EasePick value={ease} change={change} />
        </Field>
        {(
          [
            ['dx', '横移'],
            ['dy', '纵移'],
            ['angle', '旋转'],
            ['scale', '缩放'],
          ] as const
        ).map(([key, title]) => {
          const tr = g?.[key],
            here = tr?.keys.find((k) => near(k.t, time))
          const put = (x: number) =>
            dispatch({ ...base, [key]: x, ease: here?.ease ?? ease, frame: here?.when ?? time })
          return (
            <div className="pLine" key={key}>
              <Num
                label={'单字动作' + title}
                suffix={key === 'angle' ? '°' : key === 'scale' ? '%' : 'px'}
                min={key === 'scale' ? 0.01 : undefined}
                prefix={title}
                value={live[key]}
                onChange={put}
              />
              <KeyButton
                title={'单字' + title}
                current={!!here}
                keyed={!!tr?.keys.length}
                onClick={() =>
                  here ? dispatch({ ...base, channel: key, drop: true, frame: time }) : put(live[key])
                }
              />
            </div>
          )
        })}
        <small className={live.scale < 10 ? 'inkIssue' : ''}>
          {live.scale < 10 ? '当前缩放不足 10%。' : ''}100% 为原大，200% 为两倍。
        </small>
        <div className="inkPills">
          {keys.map((k) => (
            <Btn key={k} active={near(time, k)} onClick={() => seek(k)}>
              {fmt(k, 2)} F
            </Btn>
          ))}
        </div>
      </Fold>
    </Section>
  )
}
export function Lyrics() {
  const { layer, id, change } = useTarget('text')
  const label = layer?.live?.text
  return <Words key={id + '#' + (label?.text ?? '')} id={id} change={change} type={label} />
}
function Words({ id, change, type: g }: { id: string; change: (id: string) => void; type?: Lettering }) {
  const { target, placement } = usePlacement(id)
  const { p, time, seek, playing } = useDesk()
  const [word, set] = useState(g?.text ?? '')
  const [font, setFont] = useState(g?.font ?? 'msyhbd.ttc')
  const [weight, bold] = useState(g?.weight)
  const [fallback, substitute] = useState(g?.fallback ?? '')
  const [span, spanTo] = useState<Vec>(g?.span ?? [0, 1])
  const [flow, setFlow] = useState(!g || !!g.span)
  const [size, textSize] = useState(g?.size ?? Math.round(p.height * 0.13))
  const [xy, move] = useState<Vec>([g?.x ?? p.width / 2, g?.y ?? p.height / 2])
  const [at, bind] = useState<Moment>()
  const [step, delay] = useState(0)
  const [pop, bounce] = useState(g?.pop ?? Math.max(1, Math.round(p.fps * 0.15)))
  const [jitter, shake] = useState(g?.jitter ?? 0)
  const [vertical, turn] = useState(!!g?.vertical),
    [tangent, tilt] = useState(g?.tangent ?? true)
  const [tracking, kern] = useState(g?.tracking ?? 2)
  const [cord, along] = useState(g?.cord ?? ''),
    [path, svg] = useState(g?.guide ?? '')
  const [index, pick] = useState(0)
  const [width, border] = useState(g?.width ?? 0)
  const [color, ink] = useState(g?.color ?? p.production?.flat?.colors[0] ?? '#191726')
  const [edge, stroke] = useState(g?.edge ?? p.production?.flat?.colors[1] ?? '#ffffff')
  const [align, justify] = useState<Lettering['align']>(g?.align ?? 'center')
  const [all, retime] = useState(!g)
  const [end, stop] = useState(g?.end ?? p.frames)
  const [busy, start] = useState(false)
  const [drag, position] = useState<Point>()
  const [single, solo] = useState(true)
  const write = async () => {
    const dest = target(word.slice(0, 24))
    start(true)
    try {
      const result = await dispatchAsync({
        op: 'text',
        ...dest,
        text: word,
        font,
        weight: weight ?? null,
        fallback: fallback || null,
        span: flow ? span : null,
        size,
        x: xy[0],
        y: xy[1],
        tracking,
        align,
        vertical,
        tangent,
        pop,
        jitter,
        width,
        edge,
        color,
        cord: cord || null,
        guide: path || null,
        end: end === p.frames ? null : end,
        frame: all ? (at ?? time) : undefined,
        step: all ? step : undefined,
      })
      if (result) {
        change(dest.layer)
        retime(false)
        const warning = (result.results[0] as { warning?: string }).warning
        notify(warning ?? '已生成 ' + Array.from(word).length + ' 个字的可复用轮廓')
      }
    } finally {
      start(false)
    }
  }
  const { p: q, t } = evaluate(p, time)
  const l = q.layers.find((a) => a.id === id),
    m = l && transform(l, q, t)
  const marks = l && labelMarks.get(l),
    mark = marks?.find((a) => a.index === index)
  const pos = mark?.center
  const guide: Guide = (c, r) => {
    if (playing) return
    if (drag) marker(c, r, drag.x, drag.y, '松开定位')
    else if (pos && m && g && single) {
      const at = point(m, pos.x, pos.y)
      marker(c, r, at.x, at.y, g.glyphs[index].char)
    } else if (!single || !g) marker(c, r, xy[0], xy[1], '整行')
  }
  const gesture: Gesture = (_, b, phase) => {
    if (phase === 'end') {
      const q = m ? point(inverse(m), b.x, b.y) : b
      if (g && single) {
        const spec = g.chars[index]
        dispatch({
          op: 'glyph',
          layer: id,
          index,
          x: q.x - (spec ? value(spec.dx, time, p) : 0),
          y: q.y - (spec ? value(spec.dy, time, p) : 0),
        })
      } else move([q.x, q.y])
    }
    position(phase === 'move' || phase === 'start' ? b : undefined)
  }
  return (
    <Layout
      compact
      gesture={gesture}
      guide={guide}
      header={
        <>
          <Target id={id} onChange={change} title="文字层" kind="text" />
          {g && (
            <>
              <Btn active={single} onClick={() => solo(true)}>
                放单字
              </Btn>
              <Btn active={!single} onClick={() => solo(false)}>
                放整行
              </Btn>
            </>
          )}
          <Clock />
        </>
      }
      tools={
        <>
          <Section title={g ? '整行排版' : '新建歌词大字'}>
            {placement}
            <input
              aria-label="歌词文字"
              placeholder="一行歌词"
              value={word}
              onChange={(e) => set(e.target.value)}
            />
            <Typeface {...{ font, setFont, weight, bold, fallback, substitute }} />
            <div className="pair">
              <Num label="字号" prefix="字号" min={0.001} value={size} onChange={textSize} />
              <Num label="字间距" prefix="间距" value={tracking} onChange={kern} />
            </div>
            <div className="inkPair">
              <Toggle label="竖排" value={vertical} change={turn} />
              <Select
                label="对齐方式"
                value={align}
                options={[
                  ['start', '从起点'],
                  ['center', '居中'],
                  ['end', '向末端'],
                ]}
                onChange={justify}
              />
            </div>
            <Colors fill={color} ink={ink} line={edge} edge={stroke} />
            <Num label="文字包边" prefix="包边" min={0} value={width} suffix="px" onChange={border} />
            <Fold title="位置与沿线排版">
              <XY label="整行坐标" value={xy} change={move} />
              <Select
                label="沿连线排字"
                value={cord}
                options={[
                  ['', '独立排版'],
                  ...p.layers.filter((l) => l.live?.cord).map((l) => [l.id, l.name] as const),
                ]}
                onChange={along}
              />
              {!cord && (
                <textarea
                  rows={2}
                  aria-label="排版路径"
                  value={path}
                  placeholder="可选 · SVG 排版路径 d"
                  onChange={(e) => svg(e.target.value)}
                />
              )}
              <Toggle label="顺着切线旋转" value={tangent} change={tilt} />
              {(cord || path) && (
                <>
                  <Toggle label="按字距、对齐与竖排方向沿线" value={flow} change={setFlow} />
                  {flow && (
                    <div className="pair">
                      <Num
                        label="沿线起点"
                        prefix="从"
                        suffix="%"
                        min={0}
                        max={100}
                        value={100 * span[0]}
                        onChange={(v) => spanTo([v / 100, span[1]])}
                      />
                      <Num
                        label="沿线终点"
                        prefix="至"
                        suffix="%"
                        min={0}
                        max={100}
                        value={100 * span[1]}
                        onChange={(v) => spanTo([span[0], v / 100])}
                      />
                    </div>
                  )}
                </>
              )}
            </Fold>
            <Fold title="逐字入场与抖动" open={!g || undefined}>
              {g && <Toggle label="重排所有字的入场时间" value={all} change={retime} />}
              {all && (
                <>
                  <When label="首字进场" value={at ?? time} change={bind} />
                  <Num label="逐字间隔" prefix="间隔" suffix="F" value={step} min={0} onChange={delay} />
                </>
              )}
              <div className="pair">
                <Num label="弹入帧数" prefix="弹入" min={0} value={pop} onChange={bounce} />
                <Num label="抖动幅度" prefix="抖动" min={0} value={jitter} onChange={shake} />
              </div>
              <Num
                label="整行结束帧"
                value={end}
                min={0.00001}
                max={p.frames}
                prefix="结束"
                suffix="F"
                onChange={stop}
              />
            </Fold>
            <Btn className="primary" onClick={write} disabled={busy || !word.trim()}>
              <Check />
              {busy ? '提取字形…' : g ? '应用整行排版' : '转为轮廓并放入'}
            </Btn>
          </Section>
          {g && <GlyphPanel key={index} id={id} type={g} i={index} pos={pos} />}
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>逐字落点</h2>
          <small>{g ? '选择一个字，拖动画面上的定位点调整位置。' : '保留轮廓，换电脑不需要重装字体。'}</small>
        </div>
        <div className="inkDeck">
          {g ? (
            g.glyphs.map((s, i) => (
              <button
                className={'inkTile' + (Math.floor(g.onsets[i].t) === Math.floor(time) ? ' current' : '')}
                key={i}
                aria-pressed={i === index}
                onClick={() => {
                  pick(i)
                  solo(true)
                  seek(g.onsets[i].t)
                }}
              >
                <span className="inkGlyph">{s.char}</span>
                <small>
                  {fmt(g.onsets[i].t, 3)} F {g.chars[i] ? '◆' : ''}
                </small>
              </button>
            ))
          ) : (
            <p className="inkEmpty">
              输入文字并选择字体，指定首字的拍点和后续间隔。每个字都能再单独移动、旋转、缩放。
            </p>
          )}
        </div>
      </div>
    </Layout>
  )
}
type Language = 'zh' | 'en'
type Cue = SubTrack['items'][number]
async function exportSrt(p: ReturnType<typeof useDesk>['view'], lang: Language) {
  try {
    const data = await transcript(p, lang)
    if (!data.cues.length) throw Error('当前范围没有这种语言的字幕')
    const name = p.name + '-' + lang
    const native = window.lilt
    if (!native) return download(new Blob([data.srt], { type: 'text/plain;charset=utf-8' }), name + '.srt')
    const dest = await native.begin({ name, kind: 'srt', fps: p.fps })
    if (!dest) return
    try {
      await native.append(new TextEncoder().encode(data.srt))
      await native.finish(false)
      notify('字幕已导出 · ' + dest)
    } catch (e) {
      await native.finish(true)
      throw e
    }
  } catch (e) {
    problem(e)
  }
}
export function Subs() {
  const { p, scope, show, view, time, seek } = useDesk()
  const [lang, language] = useState<Language>(p.production?.flat?.language === 'en' ? 'en' : 'zh')
  const [index, select] = useState(-1)
  const clip = scope.film ? '@film' : clipID(p)
  const direct = p.production?.flat?.subtitles.find((k) => k.clip === clip && k.language === lang)
  const [linked, link] = useState<{ source: typeof view; language: Language; track?: SubTrack }>()
  const inherited = scope.film && !direct
  const ready = !inherited || (linked?.source === view && linked.language === lang)
  useEffect(() => {
    if (!inherited) return
    let current = true
    inheritedTrack(view, lang)
      .then((track) => {
        if (current) link({ source: view, language: lang, track })
      })
      .catch((e) => {
        if (current) problem(e)
      })
    return () => {
      current = false
    }
  }, [view, lang, inherited])
  const track = direct ?? (inherited && ready ? linked?.track : undefined)
  const current = track?.items[index]
  const [cue, draft] = useState<Partial<Cue>>()
  const [pos, move] = useState<Point>()
  const [busy, working] = useState(false)
  const [font, setFont] = useState(track?.font ?? 'msyhbd.ttc')
  useEffect(() => {
    setFont(track?.font ?? 'msyhbd.ttc')
    select(-1)
    draft(undefined)
  }, [clip, lang, track?.font])
  const item = {
    from: time / view.fps,
    to: Math.min(view.frames / view.fps, time / view.fps + 2),
    text: '',
    ...current,
    ...cue,
  }
  const [spec, update] = useState<
    Partial<Pick<SubTrack, 'size' | 'outline' | 'edge' | 'color' | 'bottom' | 'weight'>>
  >({})
  useEffect(() => update({}), [clip, lang])
  const style = {
    size: Math.round(p.height / 21),
    bottom: Math.round(p.height * 0.067),
    color: p.production?.flat?.colors[1] ?? '#ffffff',
    edge: p.production?.flat?.colors[0] ?? '#181625',
    outline: p.height / 250,
    ...track,
    ...spec,
  }
  const change = (v: Partial<Cue>) => draft({ ...item, ...v })
  const op = { op: 'subtitle' as const, language: lang, film: !!scope.film, font }
  const save = async (items?: Cue[]) => {
    working(true)
    try {
      const all = items ?? [...(track?.items ?? [])]
      if (!items) {
        if (current) all[index] = item
        else all.push(item)
      }
      all.sort((a, b) => a.from - b.from)
      const source =
        inherited && track
          ? {
              size: track.size,
              color: track.color,
              edge: track.edge,
              bottom: track.bottom,
              outline: track.outline,
              weight: track.weight,
              glyphs:
                track.font === font &&
                all.every((cue) =>
                  [...cue.text].every((ch) => ch === '\n' || track.glyphs.some((g) => g.char === ch)),
                )
                  ? track.glyphs
                  : undefined,
            }
          : {}
      const r = await dispatchAsync([
        { ...op, ...source, ...spec, items: all },
        { op: 'language', language: lang },
      ])
      if (r) {
        const i = items ? 0 : all.indexOf(item)
        select(i)
        draft(undefined)
        update({})
        if (!current || items) seek(all[i].from * view.fps)
        notify(lang === 'zh' ? '中文字幕已更新' : '英文字幕已更新')
      }
    } finally {
      working(false)
    }
  }
  const setLanguage = (v: Language) => {
    language(v)
    if (p.production?.flat?.language !== v) dispatch({ op: 'language', language: v })
  }
  const setPos: Gesture = (_, b, phase) => {
    if (phase === 'end') change({ x: b.x, y: b.y })
    move(phase === 'cancel' || phase === 'end' ? undefined : b)
  }
  const active = track?.items.findIndex((s) => s.from <= time / view.fps && time / view.fps < s.to)
  const pointAt = pos ?? { x: item.x ?? view.width / 2, y: item.y ?? view.height - style.bottom }
  return (
    <Layout
      compact
      gesture={setPos}
      guide={(c, r) => {
        if (pos || cue?.x !== undefined) marker(c, r, pointAt.x, pointAt.y, '本句')
      }}
      header={
        <>
          {p.production?.shots.length ? (
            <Select
              label="字幕范围"
              value={scope.film ? 'film' : 'clip'}
              options={[
                ['clip', '当前动作'],
                ['film', '整片字幕'],
              ]}
              onChange={(key) => show(key === 'film' ? { film: true } : {})}
            />
          ) : null}
          <Btn
            active={lang === 'zh' && p.production?.flat?.language !== 'none'}
            onClick={() => setLanguage('zh')}
          >
            中文
          </Btn>
          <Btn
            active={lang === 'en' && p.production?.flat?.language !== 'none'}
            onClick={() => setLanguage('en')}
          >
            English
          </Btn>
          <Btn
            active={p.production?.flat?.language === 'none'}
            onClick={() => dispatch({ op: 'language', language: 'none' })}
          >
            无字幕
          </Btn>
          <span className="grow" />
          <LoadText label="导入 SRT" accept=".srt,.txt" read={(text) => save(parseSRT(text))} />
          <Btn title="导出当前语言的字幕" onClick={() => exportSrt(view, lang)}>
            <Download />
            SRT
          </Btn>
        </>
      }
      tools={
        <>
          <Section
            title={(lang === 'zh' ? '中文' : '英文') + (current ? ' · 第 ' + (index + 1) + ' 句' : ' · 加一句')}
            actions={
              current &&
              !inherited && (
                <Btn
                  icon
                  title="删除本句"
                  onClick={async () => {
                    if (await dispatchAsync({ ...op, index, remove: true })) {
                      select(-1)
                      draft(undefined)
                    }
                  }}
                >
                  <Trash2 />
                </Btn>
              )
            }
          >
            {inherited && track && (
              <small>
                {track.glyphs.length
                  ? '来自各镜头。应用后生成独立整片轨，原镜字幕保留。'
                  : '各镜头字体不同。独立为整片轨时会改用下方所选字体。'}
              </small>
            )}
            {!ready && <small>正在读取镜头字幕…</small>}
            <textarea
              aria-label="字幕内容"
              placeholder="一条字幕，可换行"
              rows={3}
              value={item.text}
              onChange={(e) => change({ text: e.target.value })}
            />
            <div className="pair">
              <Num
                label="字幕起秒"
                prefix="起"
                value={item.from}
                min={0}
                suffix="s"
                step={0.01}
                onChange={(from) => change({ from })}
              />
              <Num
                label="字幕止秒"
                prefix="止"
                value={item.to}
                min={0.000001}
                suffix="s"
                step={0.01}
                onChange={(to) => change({ to })}
              />
            </div>
            <div className="pair">
              <Btn onClick={() => change({ from: time / view.fps })}>从此帧起</Btn>
              <Btn onClick={() => change({ to: (time + 1) / view.fps })}>到此帧止</Btn>
            </div>
            <XY value={[pointAt.x, pointAt.y]} label="本句位置" change={([x, y]) => change({ x, y })} />
            <small>在画面上点击或拖动，单独摆放这一句。</small>
            <div className="pair">
              <Num
                label="本句大小"
                prefix="字高"
                value={item.size ?? style.size}
                min={0.01}
                onChange={(size) => change({ size })}
              />
              <Toggle label="隐藏本句" value={!!item.hide} change={(hide) => change({ hide })} />
            </div>
            <Btn className="primary" disabled={busy || !ready || !item.text.trim()} onClick={() => save()}>
              <Check />
              {inherited && track ? '独立为整片轨并应用' : current ? '应用本句' : '加入字幕'}
            </Btn>
          </Section>
          <Section title="整条字幕轨">
            <Font current={font} set={setFont} />
            <div className="pair">
              <Num
                label="字幕字高"
                prefix="字高"
                min={0.01}
                value={style.size}
                onChange={(size) => update({ ...spec, size })}
              />
              <Num
                label="字幕离底"
                prefix="离底"
                value={style.bottom}
                onChange={(bottom) => update({ ...spec, bottom })}
              />
            </div>
            <Colors
              fill={style.color}
              ink={(color) => update({ ...spec, color })}
              line={style.edge}
              edge={(edge) => update({ ...spec, edge })}
            />
            <Num
              label="字幕加粗"
              min={0}
              prefix="加粗"
              value={style.weight ?? 0}
              onChange={(weight) => update({ ...spec, weight })}
            />
            <Num
              label="字幕描边"
              min={0}
              prefix="描边"
              value={style.outline}
              onChange={(outline) => update({ ...spec, outline })}
            />
            <Btn
              className="secondary"
              disabled={!track?.items.length || busy}
              onClick={() => track && save([...track.items])}
            >
              {inherited && track ? '汇成独立整片轨' : '应用到此语言'}
            </Btn>
            {scope.film && direct && (
              <Btn
                onClick={() => {
                  if (window.confirm('移除这条整片字幕轨，恢复各镜头自己的字幕？可用 Ctrl + Z 撤销。'))
                    dispatch({ op: 'subtitle', film: true, language: lang, remove: true })
                }}
              >
                恢复跟随分镜字幕
              </Btn>
            )}
          </Section>
        </>
      }
    >
      <div className="inkTray">
        <div className="inkBar">
          <h2>
            {track?.items.length ?? 0} 句字幕{inherited && track ? ' · 来自分镜' : ''}
          </h2>
          <Btn
            onClick={() => {
              select(-1)
              draft({ from: time / view.fps, to: Math.min(view.frames / view.fps, time / view.fps + 2) })
            }}
          >
            <Plus />
            从这里加一句
          </Btn>
          <span className="grow" />
          <small>多版输出：导出 → 视频 → 字幕版本</small>
        </div>
        <div className="inkDeck vertical">
          {track?.items.map((s, i) => (
            <button
              type="button"
              className="inkRow"
              key={i}
              aria-pressed={i === index}
              onClick={() => {
                select(i)
                draft(undefined)
                seek(clamp(s.from * view.fps, 0, view.frames - 1))
              }}
            >
              <strong>
                {i === active ? '▶ ' : ''}
                {fmt(s.from, 3)} s
              </strong>
              <span className="pEllipsis">{s.text}</span>
              <small>
                {s.hide ? '隐藏' : s.x !== undefined || s.y !== undefined ? '独立位置' : ''} ·{' '}
                {fmt(s.to - s.from, 2)} s
              </small>
            </button>
          ))}
          {ready && !track?.items.length && <p className="inkEmpty">导入 SRT 或直接在右侧写下第一句。</p>}
        </div>
      </div>
    </Layout>
  )
}
