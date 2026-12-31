import { useEffect, useState, useRef } from 'react'
import { Crosshair, EyeOff, ScanLine, Blend, Activity, Target } from 'lucide-react'
import { type Project, type Point, fmt } from '../core/model'
import { type Hit, cropAround } from '../core/production/review-lens'
import type { InkFilter } from '../core/ink/trace'
import type { ContactRule } from '../core/production/contacts'
import { explain } from '../core/plan'
import { Btn, Num, Select } from './parts'
import type { Crop } from './ReviewPane'

export type Selection = { hits: Hit[]; side: 'A' | 'B'; frame: number; point: Point }
type Subject = ContactRule['a']
function caption(a?: Subject) {
  if (!a) return '未指定'
  return (
    a.layer +
    (a.point
      ? ' / ' + a.point
      : a.part
        ? ' / ' + a.part
        : a.glyph !== undefined
          ? ' / 字 ' + (a.glyph + 1)
          : a.stroke !== undefined
            ? ' / 笔 ' + (a.stroke + 1)
            : '')
  )
}
export function ReviewInspector({
  scene,
  from,
  to,
  selection,
  hold,
  line,
  setLine,
  marking,
  mark,
  trails,
  toggle,
  names,
  setNames,
  locate,
  onPause,
}: {
  scene: Project
  from: number
  to: number
  selection?: Selection
  hold: (ink?: InkFilter) => void
  line: Point[]
  setLine: (v: Point[]) => void
  marking: boolean
  mark: (v: boolean) => void
  trails: boolean
  toggle: (on: boolean) => void
  names: string
  setNames: (v: string) => void
  locate: (frame: number, crop: Crop) => void
  onPause: () => void
}) {
  const [kind, pick] = useState<ContactRule['kind']>('gap')
  const [a, A] = useState<Subject>(),
    [b, B] = useState<Subject>()
  const [ap, pointA] = useState(''),
    [bp, pointB] = useState('')
  const [px, setPx] = useState(2)
  const [working, work] = useState(false)
  const [msg, note] = useState('')
  const [exceptions, setExceptions] = useState<NonNullable<ContactRule['except']>>([])
  const [failedFrame, chooseFrame] = useState<number>()
  const [why, reason] = useState('')
  const job = useRef(0)
  const [mode, scope] = useState<'stroke' | 'part' | 'layer' | 'glyph'>('part')
  useEffect(() => {
    const end = () => hold()
    window.addEventListener('blur', end)
    return () => window.removeEventListener('blur', end)
  }, [hold])
  useEffect(() => {
    job.current++
    work(false)
    note('')
    setExceptions([])
    chooseFrame(undefined)
    reason('')
    return () => {
      job.current++
    }
  }, [scene, from, to, a, b, px, kind, ap, bp])
  const run = async (except = exceptions) => {
    if (!a) return
    onPause()
    const id = ++job.current
    work(true)
    note('')
    chooseFrame(undefined)
    const target = (s: Subject, key: string) =>
      key.trim() && ['touch', 'gap'].includes(kind) ? { layer: s.layer, point: key.trim() } : s
    try {
      const { checkContacts } = await import('../core/production/contacts')
      const result = await checkContacts(
        scene,
        [{ id: '局部复验', kind, from, to: to + 1, a: target(a, ap), b: b && target(b, bp), px, except }],
        (_n, _s, f, total) => {
          if (id !== job.current) throw Error('已取消')
          note('检查 ' + f + ' / ' + total)
        },
      )
      if (id !== job.current) return
      const { worst, checked, failed, ignored } = result.rules[0]
      if (failed && worst) chooseFrame(worst.frame)
      const measure =
        worst?.distance !== undefined
          ? ' · ' + fmt(worst.distance, 2) + ' px'
          : worst?.covered !== undefined
            ? ' · 遮挡 ' + fmt(worst.covered * 100, 1) + '%'
            : worst?.overlap !== undefined
              ? ' · 重叠 ' + worst.overlap + ' px'
              : ''
      note(
        (failed ? failed + ' / ' + checked + ' 帧未通过' : '通过 ' + (checked - ignored) + ' 帧') +
          (ignored ? ' · 已放行 ' + ignored + ' 帧' : '') +
          (worst
            ? ' · F' +
              worst.frame +
              measure +
              (worst.reason ? ' · ' + worst.reason : '') +
              (worst.b && !b ? ' · ' + caption(worst.b) : '')
            : ''),
      )
      if (worst) locate(worst.frame, cropAround(scene, worst.at, 200) as Crop)
    } catch (e) {
      if (id === job.current) note(explain(e))
    } finally {
      if (id === job.current) work(false)
    }
  }
  const assign = (hit: Hit) => {
    if (mode === 'layer') return { layer: hit.layer }
    if (mode === 'glyph' && hit.glyph !== undefined) return { layer: hit.layer, glyph: hit.glyph }
    return mode === 'part' && hit.part
      ? { layer: hit.layer, part: hit.part }
      : { layer: hit.layer, stroke: hit.stroke }
  }
  return (
    <aside className="reviewInspector" aria-label="审片工具">
      <section>
        <h2>
          <Activity />
          动作轨迹
        </h2>
        <div className="row wrap">
          <Btn
            className="secondary"
            active={trails}
            onClick={() => {
              onPause()
              toggle(!trails)
            }}
          >
            肩髋足轨迹
          </Btn>
          <Btn
            className="secondary"
            active={marking}
            onClick={() => {
              onPause()
              setLine([])
              mark(!marking)
            }}
          >
            <ScanLine />
            支撑线
          </Btn>
          {!!line.length && (
            <Btn
              onClick={() => {
                setLine([])
                mark(false)
              }}
            >
              清除
            </Btn>
          )}
        </div>
        {marking && <small>在画面上点击{line.length ? '支撑线终点' : '支撑线起点'}。</small>}
        {trails && (
          <label>
            接点名 · 用逗号分隔
            <input
              value={names}
              placeholder="留空自动找肩、髋、脚"
              onChange={(e) => setNames(e.target.value)}
            />
            <small>没有接点？用画面右上角导入 CSV / TSV。列名示例：F、肩X、肩Y。</small>
          </label>
        )}
      </section>
      <section>
        <h2>
          <Crosshair />
          笔画追踪{' '}
          {selection && (
            <small>
              {selection.side} · F{fmt(selection.frame)} · {selection.hits.length} 笔
            </small>
          )}
        </h2>
        <small>
          {selection ? '从前到后排列。按住图标临时隐藏或半透。' : '点画面查看遮挡顺序，拖框同步放大两版。'}
        </small>
        {selection && !selection.hits.length && <p className="muted">此处没有命中画笔。</p>}
        {!!selection?.hits.length && (
          <>
            <Select
              label="取样单位"
              value={mode}
              onChange={scope}
              options={[
                ['stroke', '单笔'],
                ['part', '命名分件 · 无分件时用单笔'],
                ['glyph', '单字 · 其他用单笔'],
                ['layer', '整个图层'],
              ]}
            />
            <ol className="strokeHits">
              {selection.hits.map((item, i) => {
                const sub = assign(item)
                const preview = (mode: 'hide' | 'fade') => {
                  const title = mode === 'hide' ? '按住隐藏' : '按住半透'
                  return (
                    <button
                      className="btn icon"
                      type="button"
                      title={title}
                      aria-label={title + ' ' + item.name + ' ' + (item.order ?? i)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return
                        e.currentTarget.setPointerCapture(e.pointerId)
                        hold({ ...sub, mode })
                      }}
                      onPointerUp={() => hold()}
                      onPointerCancel={() => hold()}
                      onLostPointerCapture={() => hold()}
                      onBlur={() => hold()}
                      onKeyDown={(e) => {
                        if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) hold({ ...sub, mode })
                      }}
                      onKeyUp={() => hold()}
                    >
                      {mode === 'hide' ? <EyeOff /> : <Blend />}
                    </button>
                  )
                }
                return (
                  <li key={item.layer + ':' + i}>
                    <div className="row">
                      <strong>{item.name}</strong>
                      {item.order && <span>第 {item.order} 笔</span>}
                    </div>
                    <small>
                      {item.layer}
                      {item.part ? ' → ' + item.part : ''}
                      {item.sprite ? ' · ' + item.sprite.name + ' #' + item.sprite.tile : ''}
                      {item.glyph !== undefined ? ' · 第 ' + (item.glyph + 1) + ' 字' : ''}
                      {item.within ? ' · 组内 ' + item.within : ''}
                    </small>
                    {item.lastEdit && (
                      <small>
                        最近修改 · {item.lastEdit.agent} r{item.lastEdit.revision}
                      </small>
                    )}
                    <div className="row">
                      {preview('hide')}
                      {preview('fade')}
                      {selection.side === 'B' && (
                        <>
                          <Btn
                            title={'设为目标 ' + caption(sub)}
                            onClick={() => {
                              A(sub)
                              pointA('')
                            }}
                          >
                            目标
                          </Btn>
                          <Btn
                            title={'设为参照 ' + caption(sub)}
                            onClick={() => {
                              B(sub)
                              pointB('')
                            }}
                          >
                            参照
                          </Btn>
                        </>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          </>
        )}
      </section>
      <section>
        <h2>
          <Target />
          接触验收 · B
        </h2>
        <Select
          label="接触要求"
          value={kind}
          onChange={pick}
          options={[
            ['touch', '必须碰到'],
            ['separate', '不可重叠'],
            ['gap', '最小留白'],
            ['readable', '读数不得遮挡'],
          ]}
        />
        <small>在当前版点选笔画，指定目标与参照。</small>
        <span>目标：{caption(a)}</span>
        <span>参照：{b ? caption(b) : kind === 'readable' ? '绘于其上的所有笔画' : '未指定'}</span>
        {(kind === 'gap' || kind === 'touch') && (
          <>
            <Num
              label="距离限制"
              prefix={kind === 'gap' ? '至少' : '至多'}
              suffix="px"
              value={px}
              min={0}
              onChange={setPx}
            />
            <div className="pair">
              <label>
                目标接点
                <input value={ap} onChange={(e) => pointA(e.target.value)} placeholder="可选" />
              </label>
              <label>
                参照接点
                <input value={bp} onChange={(e) => pointB(e.target.value)} placeholder="可选" />
              </label>
            </div>
            <small>两点都填时看舞台距离；留空看成片轮廓。</small>
          </>
        )}
        <div className="row">
          <Btn
            className="secondary"
            disabled={!a || (!b && kind !== 'readable')}
            onClick={
              working
                ? () => {
                    job.current++
                    work(false)
                    note('已取消')
                  }
                : () => void run()
            }
          >
            {working ? '取消检查' : '检查区间'}
          </Btn>
          <Btn
            onClick={() => {
              A(undefined)
              B(undefined)
              pointA('')
              pointB('')
            }}
          >
            清空
          </Btn>
        </div>
        {msg && (
          <p className="reviewResult" aria-live={working ? 'off' : 'polite'}>
            {msg}
          </p>
        )}
        {failedFrame !== undefined && (
          <label>
            放行 F{failedFrame} · 仅本次规则
            <input
              aria-label="例外原因"
              placeholder="例如：有意接触"
              value={why}
              onChange={(e) => reason(e.target.value)}
            />
            <Btn
              className="secondary"
              disabled={!why.trim()}
              onClick={() => {
                const rows = [...exceptions, { from: failedFrame, to: failedFrame + 1, reason: why.trim() }]
                setExceptions(rows)
                reason('')
                void run(rows)
              }}
            >
              记为例外并复查
            </Btn>
          </label>
        )}
        {!!exceptions.length && (
          <details>
            <summary>已放行 {exceptions.length} 帧</summary>
            {exceptions.map((e) => (
              <small key={e.from}>
                F{e.from} · {e.reason}
                <br />
              </small>
            ))}
            <Btn
              disabled={working}
              onClick={() => {
                setExceptions([])
                void run([])
              }}
            >
              撤销全部例外
            </Btn>
          </details>
        )}
      </section>
    </aside>
  )
}
