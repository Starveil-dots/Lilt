import { readProjectFile } from '../core/project-file'
import { useState, useRef, useEffect, useLayoutEffect, useMemo, useId, type FormEvent } from 'react'
import {
  Check,
  MessageSquarePlus,
  Scan,
  ArrowLeftRight,
  RotateCcw,
  Trash2,
  Expand,
  Focus,
  FileUp,
  Columns2 as Compare,
  ChevronRight,
  Pencil,
  Play,
  Pause,
} from 'lucide-react'
import { type Project, type Note, fmt, clamp, near } from '../core/model'
import { noteLabel, covers } from '../core/note-time'
import { dropImages } from '../core/images'
import { current, actions, clipProject } from '../core/clips'
import { comparisonProject, prettyRect, still } from '../core/review'
import { render, snapshot } from '../core/render'
import { useStudio, get, update, modal, problem, edit, tool, notify } from '../studio'
import { addNote, markNote, visitNote } from '../controls'
import { setAI } from '../assistant'
import { Dialog, Btn, Num, Select, Slider } from './parts'

export function Reviews() {
  const p = useStudio((s) => s.p),
    linked = useStudio((s) => s.linked),
    id = useStudio((s) => s.noteId),
    t = useStudio((s) => s.time)
  const [show, setShow] = useState<'all' | 'open' | 'review' | 'done'>('all')
  const notes = (p.notes ?? []).filter(
    (n) => show === 'all' || n.status === show || (show === 'open' && n.status === 'review'),
  )
  const clips = actions(p)
  return (
    <section className="section reviewList">
      <div className="heading">
        <h2>画面批注</h2>
        <Select
          label="批注筛选"
          options={[
            ['all', '全部动作'],
            ['open', '未完成'],
            ['review', '等你确认'],
            ['done', '已改'],
          ]}
          value={show}
          onChange={setShow}
        />
      </div>
      <p className="muted">
        在第 {fmt(t)} 帧框选画面，可指定起止帧。{linked ? '保存后，本机 AI 立即可读。' : ''}
      </p>
      <Btn className="secondary" onClick={() => modal('compare')}>
        <Compare />
        两版对比
      </Btn>
      {notes
        .slice()
        .reverse()
        .map((n) => {
          const target = clips.find((c) => c.action.id === n.clip)
          return (
            <article key={n.id} className={'reviewCard ' + (id === n.id ? 'chosen' : '')}>
              <button
                className="reviewOpen"
                onClick={() => {
                  visitNote(n)
                  modal('seeNote')
                }}
              >
                <img className="checker" src={n.after ?? n.before} alt="" />
                <span>
                  <small>
                    {target?.action.name} · {noteLabel(n)} 帧
                  </small>
                  <strong>{n.text}</strong>
                  <small>
                    {n.layerName} ·{' '}
                    {n.status === 'review' ? '等你确认' : n.status === 'open' ? '待修改' : '已改'}
                  </small>
                </span>
                <ChevronRight />
              </button>
              <div className="row">
                <Btn title="定位并放大批注" onClick={() => visitNote(n, true)}>
                  <Focus />
                  定位
                </Btn>
                {n.status === 'open' ? (
                  <Btn
                    className="accentGhost"
                    onClick={() => {
                      try {
                        markNote(n.id, true)
                      } catch (e) {
                        problem(e)
                      }
                    }}
                  >
                    <Check />
                    标为已改
                  </Btn>
                ) : (
                  <Btn
                    onClick={() => {
                      visitNote(n)
                      modal('seeNote')
                    }}
                  >
                    <ArrowLeftRight />
                    {n.status === 'review' ? '等你确认' : '改前改后'}
                  </Btn>
                )}
              </div>
            </article>
          )
        })}
    </section>
  )
}

type NotePart = { original?: Note; cancel?: () => void }
export function NoteDialog({ original, cancel = () => modal() }: NotePart) {
  const { p, selected, noteRect, time, linked } = get()
  const r = original?.rect ?? noteRect!
  const anchor = original?.time ?? time
  const [text, setText] = useState(original?.text ?? '')
  const [layer, setLayer] = useState(original?.layer ?? selected)
  const [start, setStart] = useState(String(original?.from ?? anchor))
  const [end, setEnd] = useState(String(original?.to ?? anchor))
  const [capture, show] = useState(anchor)
  const [error, fail] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const startRef = useRef<HTMLInputElement>(null),
    endRef = useRef<HTMLInputElement>(null)
  const key = useId()
  const crop = useMemo(
    () => (original && capture === original.time ? original.before : still(p, capture, r)),
    [p, original, capture, r],
  )
  const from = Number(start),
    to = Number(end)
  const valid = (s: string) => s.trim() !== '' && Number(s) >= 0 && Number(s) < p.frames
  const bad = !valid(start) ? 'start' : !valid(end) || from > to ? 'end' : undefined
  const reference = anchor >= from && anchor <= to ? anchor : from
  const reset = (a: number, b: number) => {
    setStart(String(a))
    setEnd(String(b))
    show(anchor >= a && anchor <= b ? anchor : a)
    fail('')
  }
  function validate(focus = false) {
    if (!bad) {
      fail('')
      show(reference)
      return true
    }
    fail(
      !valid(start) || !valid(end)
        ? '请输入 0 到 ' + (p.frames - 1) + ' 之间的帧号。'
        : '结束帧不能早于起始帧。',
    )
    if (focus) (bad === 'start' ? startRef : endRef).current?.focus()
    return false
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!validate(true)) return
    if (!text.trim()) {
      fail('请输入批注内容。')
      form.current?.querySelector('textarea')?.focus()
      return
    }
    try {
      addNote(text, r, layer, reference, from, to, original)
      notify((original ? '已更新批注' : '已添加批注') + (linked ? ' · 本机 AI 现在可读' : ''))
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const count = to - from + 1
  const missing = original && !p.layers.some((l) => l.id === original.layer)
  return (
    <Dialog title={original ? '编辑画面批注' : '添加画面批注'} cls="noteDialog" onClose={cancel}>
      <form
        className="noteForm"
        onSubmit={submit}
        ref={form}
        noValidate
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            form.current?.requestSubmit()
          }
        }}
      >
        <div className="dialogBody">
          <div className="row split noteLocation">
            <strong>
              {current(p).action.name}　·　截图第 {fmt(capture)} 帧
            </strong>
            <small>{prettyRect(r)}</small>
          </div>
          <div className="crop checker">
            <img src={crop} className={p.pixel ? 'hardPixels' : ''} alt="批注区域的原始画面" />
          </div>
          <fieldset className="noteSpan">
            <legend>批注范围</legend>
            <div className="noteBounds">
              {(['start', 'end'] as const).map((side, i) => (
                <label key={side} htmlFor={key + side}>
                  {i ? '结束帧' : '起始帧'}
                  <input
                    id={key + side}
                    name={side}
                    ref={i ? endRef : startRef}
                    type="number"
                    min={0}
                    max={p.frames - 0.000001}
                    step="any"
                    required
                    value={i ? end : start}
                    aria-invalid={!!error && side === bad}
                    aria-describedby={key + 'hint' + (error && bad === side ? ' ' + key + 'error' : '')}
                    onChange={(e) => {
                      ;(i ? setEnd : setStart)(e.target.value)
                      fail('')
                    }}
                    onBlur={(e) => {
                      if (e.relatedTarget?.getAttribute('type') !== 'button') validate()
                    }}
                  />
                </label>
              ))}
            </div>
            <div className="row notePresets">
              <small id={key + 'hint'}>
                {bad
                  ? '含首尾帧'
                  : from === to
                    ? '单帧'
                    : (Number.isInteger(count) ? '共 ' + count + ' 帧 · ' : '') + '含首尾帧'}
              </small>
              <Btn onClick={() => reset(anchor, anchor)}>{original ? '只标截图帧' : '只标当前帧'}</Btn>
              {p.range && (
                <Btn onClick={() => reset(p.range![0], Math.max(p.range![0], Math.ceil(p.range![1]) - 1))}>
                  用播放区间
                </Btn>
              )}
            </div>
            {original && reference !== anchor && !bad && (
              <small>原截图帧不在新范围内，保存时改用第 {fmt(reference)} 帧的当前画面。</small>
            )}
          </fieldset>
          <div className="fieldRow">
            <span>关联图层</span>
            <Select
              label="批注图层"
              options={[
                ...(missing ? [[original.layer, original.layerName + '（已移除）'] as const] : []),
                ...p.layers.map((l) => [l.id, l.name] as const),
              ]}
              value={layer}
              onChange={setLayer}
            />
          </div>
          <textarea
            autoFocus
            required
            rows={3}
            name="text"
            value={text}
            aria-label="批注内容"
            placeholder="例如：转身时手腕多了一道亮边，去掉这段。"
            onChange={(e) => {
              setText(e.target.value)
              if (!bad) fail('')
            }}
          />
          {error && (
            <div role="alert" className="noteError" id={key + 'error'}>
              {error}
            </div>
          )}
        </div>
        <div className="dialogFoot">
          <small className="noteReady">{linked ? 'Ctrl + Enter 保存，AI 即可读' : 'Ctrl + Enter 保存'}</small>
          <Btn onClick={cancel}>取消</Btn>
          <Btn className="primary" type="submit">
            {original ? <Check /> : <MessageSquarePlus />}
            保存批注
          </Btn>
        </div>
      </form>
    </Dialog>
  )
}

type PairProps = { before: string; after: string; oldLabel: string; newLabel: string; pixel?: boolean }
function ImagePair({ before, after, oldLabel, newLabel, pixel }: PairProps) {
  const [layout, set] = useState<'both' | 'a' | 'b'>('both')
  return (
    <>
      <div className="tabs">
        <Btn active={layout === 'both'} onClick={() => set('both')}>
          <ArrowLeftRight />
          并排
        </Btn>
        <Btn active={layout === 'a'} onClick={() => set('a')}>
          A · {oldLabel}
        </Btn>
        <Btn active={layout === 'b'} onClick={() => set('b')}>
          B · {newLabel}
        </Btn>
      </div>
      <div className={'imagePair ' + (layout === 'both' ? 'both' : 'single') + (pixel ? ' hardPixels' : '')}>
        {layout !== 'b' && (
          <figure>
            <div className="crop checker">
              <img src={before} alt={oldLabel} />
            </div>
            <figcaption>A · {oldLabel}</figcaption>
          </figure>
        )}
        {layout !== 'a' && (
          <figure>
            <div className="crop checker">
              <img src={after} alt={newLabel} />
            </div>
            <figcaption>B · {newLabel}</figcaption>
          </figure>
        )}
      </div>
    </>
  )
}
function NoteMotion({ scene, n, t }: { scene: Project; n: Note; t: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { x, y, w, h } = n.rect
  const scale = Math.min(1, 1800 / Math.max(w, h))
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale))
  useLayoutEffect(() => {
    render(ref.current!.getContext('2d')!, scene, t, {
      view: [width / w, 0, 0, height / h, (-x * width) / w, (-y * height) / h],
    })
  }, [scene, t, width, height, x, y, w, h])
  return (
    <div className={'imagePair single' + (scene.pixel ? ' hardPixels' : '')}>
      <figure>
        <div className="crop checker">
          <canvas ref={ref} width={width} height={height} aria-label="区间当前局部" />
        </div>
        <figcaption>当前画面 · 第 {fmt(t)} 帧</figcaption>
      </figure>
    </div>
  )
}

export function SeeNote() {
  const p = useStudio((s) => s.p),
    id = useStudio((s) => s.noteId)
  const n = p.notes?.find((a) => a.id === id)
  return n ? <ReviewNote key={n.id} p={p} n={n} /> : null
}
function ReviewNote({ p, n }: { p: Project; n: Note }) {
  const [reply, setReply] = useState(n.reply ?? '')
  const [remove, setRemove] = useState(false)
  const [editing, setEditing] = useState(false)
  const [at, seek] = useState(() => (covers(n, get().time) ? get().time : n.time))
  const [playing, play] = useState(false)
  const scene = useMemo(() => clipProject(p, n.clip), [p, n.clip])
  const done = n.status === 'done'
  const comparison = useMemo(() => (done && n.after ? n.after : still(scene, n.time, n.rect)), [scene, n, done])
  const start = n.from ?? n.time,
    end = n.to ?? n.time
  const position = useRef(at)
  position.current = at
  useEffect(() => {
    if (!playing) return
    // Review the marked span in isolation. Do not replace the user's
    // transport range, start audio, or move the editor's play head.
    const first = position.current >= end ? start : position.current
    let raf = 0,
      last = performance.now()
    let t = first
    seek(t)
    const tick = (now: number) => {
      if (now - last >= 1000 / scene.fps) {
        last = Math.max(last + 1000 / scene.fps, now - 1000 / scene.fps)
        t = t >= end ? start : Math.min(end, t + 1)
        seek(t)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, scene, start, end])
  function navigate(t: number) {
    play(false)
    seek(t)
  }
  if (editing) return <NoteDialog original={n} cancel={() => setEditing(false)} />
  const run = () => {
    try {
      markNote(n.id, !done, reply)
      notify(done ? '已重新打开' : '已保留改前和改后截图')
      modal()
    } catch (e) {
      problem(e)
    }
  }
  return (
    <Dialog title={done ? '改前改后' : n.status === 'review' ? '等你确认' : '检查批注'} cls="compareDialog">
      <div className="dialogBody">
        <div className="row split">
          <strong>
            {scene.action?.name ?? '动作 1'}　·　{noteLabel(n)} 帧　·　{n.layerName}
          </strong>
          <small>{prettyRect(n.rect)}</small>
        </div>
        <div className="row">
          <p className="noteQuote grow">{n.text}</p>
          {n.status === 'open' && (
            <Btn
              className="secondary"
              onClick={() => {
                play(false)
                setEditing(true)
              }}
            >
              <Pencil />
              编辑批注
            </Btn>
          )}
        </div>
        {end > start && (
          <div className="row noteScrub">
            <Btn
              icon
              className="secondary"
              title={playing ? '暂停批注区间' : '播放批注区间'}
              onClick={() => play(!playing)}
            >
              {playing ? <Pause /> : <Play />}
            </Btn>
            <Btn title="批注起始帧" onClick={() => navigate(start)}>
              {fmt(start)}
            </Btn>
            <Slider
              label="批注区间预览"
              min={start}
              max={end}
              value={at}
              step={Number.isInteger(end - start) ? 1 : 0.01}
              onChange={navigate}
            />
            <Btn title="批注结束帧" onClick={() => navigate(end)}>
              {fmt(end)}
            </Btn>
            <Btn className="secondary" onClick={() => navigate(n.time)}>
              截图帧 {fmt(n.time)}
            </Btn>
          </div>
        )}
        {playing || !near(at, n.time) ? (
          <NoteMotion scene={scene} n={n} t={at} />
        ) : (
          <ImagePair
            before={n.before}
            after={comparison}
            oldLabel="批注时"
            newLabel={done ? '已改' : '当前画面'}
            pixel={!!p.pixel}
          />
        )}
        {done ? (
          n.reply && <p className="noteQuote">修改说明：{n.reply}</p>
        ) : (
          <input
            aria-label="修改说明"
            value={reply}
            placeholder="修改说明（可选）"
            onChange={(e) => setReply(e.target.value)}
          />
        )}
      </div>
      <div className="dialogFoot">
        <Btn
          className="danger"
          onClick={() => {
            if (!remove) {
              setRemove(true)
              return
            }
            edit(
              '删除批注',
              (p) => {
                p.notes = p.notes?.filter((a) => a.id !== n.id)
              },
              { modal: undefined, noteId: undefined },
              true,
            )
          }}
        >
          <Trash2 />
          {remove ? '确认删除' : '删除'}
        </Btn>
        <span className="grow" />
        {n.status === 'review' && (
          <Btn
            onClick={() => {
              markNote(n.id, false)
              modal()
              notify('已退回待修改')
            }}
          >
            退回修改
          </Btn>
        )}
        {!done && (
          <Btn
            className="secondary"
            onClick={() => {
              visitNote(n, true)
              setAI({
                request: '按第 ' + noteLabel(n) + ' 帧「' + n.layerName + '」的批注修正：' + n.text,
                noteId: n.id,
                error: '',
              })
              requestAnimationFrame(() =>
                document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
              )
            }}
          >
            交给 AI
          </Btn>
        )}
        <Btn onClick={() => visitNote(n, true, at)}>
          <Expand />
          定位画面
        </Btn>
        <Btn className="primary" onClick={run}>
          {done ? <RotateCcw /> : <Check />}
          {done ? '重新打开' : n.status === 'review' ? '确认已改' : '标为已改'}
        </Btn>
      </div>
    </Dialog>
  )
}
export function CompareDialog() {
  const { p, past, time } = get(),
    prev = past.at(-1)?.p
  const [other, set] = useState<Project | undefined>(prev)
  const [name, setName] = useState('上次编辑前')
  const [t, setTime] = useState(time),
    [error, fail] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const extraIds = useRef<string[]>([])
  useEffect(() => () => dropImages(extraIds.current), [])
  const upload = async (file: File) => {
    try {
      let ref = await comparisonProject(await readProjectFile(file))
      extraIds.current.push(...Object.keys(ref.assets))
      if (actions(ref).some((c) => c.action.id === current(p).action.id))
        ref = clipProject(ref, current(p).action.id)
      set(ref)
      setName(file.name)
      setTime(Math.min(t, ref.frames - 1))
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const max = Math.min(p.frames, other?.frames ?? p.frames) - 1,
    frame = clamp(t, 0, max)
  const [scene, setScene] = useState(current(p).action.id)
  const renderFrame = (q: Project) => snapshot(q, frame, 1280).toDataURL()
  return (
    <Dialog title="同帧对比" cls="compareDialog">
      <div className="dialogBody">
        <div className="row wrap">
          <input
            ref={input}
            hidden
            type="file"
            accept=".lilt"
            onChange={(e) => {
              if (e.target.files?.[0]) void upload(e.target.files[0])
            }}
          />
          <Btn className="secondary" onClick={() => input.current?.click()}>
            <FileUp />
            选择旧版 .lilt
          </Btn>
          {prev && (
            <Btn
              onClick={() => {
                set(prev)
                setName('上次编辑前')
              }}
            >
              <RotateCcw />
              上次编辑前
            </Btn>
          )}
          {other && actions(other).length > 1 && (
            <Select
              label="对比动作"
              value={current(other).action.id ?? scene}
              options={actions(other).map((o) => [o.action.id, o.action.name] as const)}
              onChange={(v) => {
                set(clipProject(other, v))
                setScene(v)
              }}
            />
          )}
        </div>
        {error && <div className="error">{error}</div>}
        {other ? (
          <>
            <div className="fieldRow">
              <span>对照帧</span>
              <Slider label="对照帧滑块" value={frame} max={Math.max(1, max)} step={1} onChange={setTime} />
              <Num label="对照帧编号" value={frame} min={0} max={max} onChange={setTime} />
            </div>
            <p className="muted">
              A：{name}　 /　B：{p.name} · {current(p).action.name}
            </p>
            <ImagePair
              before={renderFrame(other)}
              after={renderFrame(p)}
              oldLabel="旧版"
              newLabel="当前"
              pixel={!!p.pixel}
            />
          </>
        ) : (
          <p className="muted">选择旧版工程，查看两版在相同帧号的画面。不会替换当前作品。</p>
        )}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>关闭</Btn>
        <Btn
          className="primary"
          onClick={() => {
            modal()
            tool('note')
            update({ time: frame })
          }}
        >
          <Scan />
          给当前帧加批注
        </Btn>
      </div>
    </Dialog>
  )
}
