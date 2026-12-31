import { useState, useRef } from 'react'
import { Columns2, Film, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { fmt, uid, type Layer } from '../../core/model'
import type { StudioCommand } from '../../core/production/edit'
import { mediaInfo } from '../../core/ink/media-data'
import { pickFrame } from '../../core/production/media-state'
import { get, problem } from '../../studio'
import { dispatch, dispatchAsync } from '../../production'
import { save } from '../../io'
import { Btn, Num, Select } from '../parts'
import { Section, Field, Layout, useDesk } from './Workspace'

type Change = Omit<Extract<StudioCommand, { op: 'media' }>, 'op' | 'layer'>
const basename = (path: string) => path.split(/[\\/]/).at(-1) ?? '素材'
function Settings({ layer }: { layer: Layer }) {
  const { p, time, pause, seek } = useDesk()
  const m = layer.live!.media!
  const { source: s, rect: r } = m
  const index = pickFrame(p, layer, time)?.index
  const patch = (params: Change) => {
    pause()
    return dispatch({ op: 'media', layer: layer.id, ...params })
  }
  const replace = async (file: string, fps?: number) => {
    pause()
    await dispatchAsync({ op: 'media', layer: layer.id, file, fps })
  }
  const [saving, pending] = useState(false)
  const keys = m.timeKeys ?? []
  const mark = (source: number) => {
    const list = [...keys.filter((k) => k.frame !== time), { frame: time, source }].sort(
      (a, b) => a.frame - b.frame,
    )
    patch({ freeze: null, speed: 1, offset: 0, timeKeys: list })
  }
  const mode = keys.length ? 'keys' : m.freeze !== undefined ? 'still' : 'play'
  const onscreen = () => Math.min(s.frames - 1, index ?? m.freeze ?? 0)
  return (
    <>
      <Section
        title="片段时间"
        actions={<small>{index === undefined ? '未出场' : '源 F' + index + ' / ' + (s.frames - 1)}</small>}
      >
        <div className="pair">
          <Num label="素材起帧" prefix="起帧" min={0} value={m.start} onChange={(start) => patch({ start })} />
          <Num
            label="素材止帧"
            prefix="止帧"
            min={m.start + 0.001}
            value={m.to ?? p.frames}
            onChange={(to) => patch({ to })}
          />
        </div>
        {m.to !== undefined && (
          <Btn className="textLink" onClick={() => patch({ to: null })}>
            取消止帧限制
          </Btn>
        )}
        <Field title="取帧方式">
          <Select
            label="素材取帧方式"
            value={mode}
            options={[
              ['play', '按时间播放'],
              ['still', '定格'],
              ['keys', '源帧键'],
            ]}
            onChange={(v) => {
              if (v === 'keys') mark(onscreen())
              else patch({ timeKeys: [], freeze: v === 'still' ? onscreen() : null })
            }}
          />
        </Field>
        {mode === 'play' ? (
          <>
            <div className="pair">
              <Num
                label="素材截入"
                prefix="截入"
                suffix="F"
                min={0}
                max={s.frames - 1}
                value={m.offset}
                onChange={(offset) => patch({ offset })}
              />
              <Num
                label="素材速度"
                prefix="速度"
                suffix="×"
                min={0}
                step={0.1}
                value={m.speed}
                onChange={(speed) => patch({ speed })}
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={m.holdLast}
                onChange={(e) => patch({ holdLast: e.target.checked })}
              />
              播完保留最后一帧
            </label>
            <Btn className="secondary" onClick={() => patch({ extend: true })}>
              延长动作至素材结尾
            </Btn>
          </>
        ) : mode === 'still' ? (
          <Field title="定格源帧">
            <Num
              label="定格源帧"
              integer
              min={0}
              max={s.frames - 1}
              value={m.freeze ?? 0}
              onChange={(freeze) => patch({ freeze })}
            />
          </Field>
        ) : (
          <>
            <Field title={'F' + fmt(time) + ' → 源'}>
              <Num
                label="源帧键"
                min={0}
                max={s.frames - 1}
                value={keys.find((k) => k.frame === time)?.source ?? onscreen()}
                onChange={mark}
              />
            </Field>
            <div className="windowKeys">
              {keys.map((k) => (
                <div key={k.frame}>
                  <Btn active={time === k.frame} onClick={() => seek(k.frame)}>
                    F{fmt(k.frame)} → {fmt(k.source)}
                  </Btn>
                  <Btn
                    icon
                    title={'删除源帧键 F' + fmt(k.frame)}
                    onClick={() => patch({ timeKeys: keys.filter((u) => u !== k) })}
                  >
                    <Trash2 />
                  </Btn>
                </div>
              ))}
            </div>
            <small>切换到播放或定格将清除源帧键，可撤销。</small>
          </>
        )}
      </Section>
      <Section title="画面位置">
        <div className="pair">
          {(
            [
              ['x', 'X'],
              ['y', 'Y'],
              ['w', '宽'],
              ['h', '高'],
            ] as const
          ).map(([k, title]) => (
            <Num
              key={k}
              label={'素材' + title}
              prefix={title}
              min={k === 'w' || k === 'h' ? 0.01 : undefined}
              value={r[k]}
              onChange={(n) => patch({ rect: { ...r, [k]: n } })}
            />
          ))}
        </div>
        <Btn
          onClick={() => {
            const scale = Math.min(p.width / s.width, p.height / s.height),
              w = s.width * scale,
              h = s.height * scale
            patch({ rect: { x: (p.width - w) / 2, y: (p.height - h) / 2, w, h } })
          }}
        >
          等比适配画布
        </Btn>
      </Section>
      <Section
        title={s.file ? '链接来源' : '已内嵌'}
        actions={<small>{s.kind === 'sequence' ? 'PNG 序列' : '视频'}</small>}
      >
        <span>
          {s.width} × {s.height} · {s.frames} 帧 · {fmt(s.fps, 4)} fps
        </span>
        {s.file ? (
          <>
            <small className="mediaPath">{s.file}</small>
            {s.kind === 'sequence' && (
              <Field title="序列帧率">
                <Num
                  label="源序列帧率"
                  value={s.fps}
                  min={0.01}
                  onChange={(rate) => void replace(s.file!, rate)}
                />
              </Field>
            )}
            <div className="pair">
              <Btn
                className="secondary"
                onClick={() => void replace(s.file!, s.kind === 'sequence' ? s.fps : undefined)}
              >
                <RefreshCw />
                刷新
              </Btn>
              <Btn
                className="secondary"
                onClick={async () => {
                  try {
                    const before = get().p
                    const f = (await window.lilt?.footage('choose', { kind: s.kind })) as string | undefined
                    if (f && get().p === before) await replace(f, s.kind === 'sequence' ? s.fps : undefined)
                  } catch (e) {
                    problem(e)
                  }
                }}
              >
                重新链接
              </Btn>
            </div>
            <small>工程只存链接。内嵌会把全部源帧写成 PNG，文件可能明显变大。</small>
            <Btn
              disabled={saving}
              className="secondary"
              onClick={() => {
                pending(true)
                void save(true, true).finally(() => pending(false))
              }}
            >
              {saving ? '正在内嵌…' : '另存内嵌副本'}
            </Btn>
          </>
        ) : (
          <small>内嵌占用 {fmt((mediaInfo(m).source.encodedBytes ?? 0) / 1048576, 2)} MiB</small>
        )}
        <Btn className="trash" onClick={() => patch({ remove: true })}>
          移除片段，保留图层
        </Btn>
      </Section>
    </>
  )
}

export function Footage({ back }: { back: () => void }) {
  const { p, active, pick, time, pause } = useDesk()
  const [rate, setRate] = useState(p.fps)
  const [extend, auto] = useState(true)
  const [start, place] = useState(time)
  const [loading, work] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const rows = p.layers.filter((l) => l.live?.media)
  const current = rows.find((l) => l.id === active) ?? rows[0]
  const add = async (video?: File) => {
    const api = window.lilt
    if (!api) return
    pause()
    work(true)
    try {
      const file = (video ? api.filePath(video) : await api.footage('choose', { kind: 'sequence' })) as
        | string
        | undefined
      if (!file) return
      if (get().p !== p) throw Error('选择文件期间工程已改变，请重新选择')
      const layer = uid()
      const r = await dispatchAsync({
        op: 'media',
        layer,
        create: basename(file).slice(0, 96),
        file,
        fps: video ? undefined : rate,
        start,
        extend,
      })
      if (r) pick(layer)
    } catch (e) {
      problem(e)
    } finally {
      work(false)
    }
  }
  return (
    <Layout
      compact
      header={
        <>
          <Btn onClick={back}>
            <Columns2 />
            矢量分窗
          </Btn>
          <Btn active onClick={() => input.current?.click()} disabled={!window.lilt || loading}>
            <Film />
            素材片段
          </Btn>
          <span className="grow" />
          <small>
            F{fmt(time)} · {fmt(p.fps)} fps
          </small>
        </>
      }
      tools={
        <>
          <Section title="添加到新图层" actions={loading ? <small role="status">读取中…</small> : undefined}>
            <div className="pair">
              <Num label="新素材起帧" prefix="起帧" min={0} value={start} onChange={place} />
              <Num label="新序列帧率" prefix="序列" suffix="fps" value={rate} min={0.01} onChange={setRate} />
            </div>
            <label className="check">
              <input type="checkbox" checked={extend} onChange={(e) => auto(e.target.checked)} />
              按素材长度延长动作
            </label>
            <input
              ref={input}
              hidden
              type="file"
              aria-label="视频文件"
              accept=".mp4,.mov,.avi,.webm,.mkv,.m4v"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void add(f)
              }}
            />
            <div className="pair">
              <Btn
                className="secondary"
                disabled={!window.lilt || loading}
                onClick={() => input.current?.click()}
              >
                <Film />
                视频
              </Btn>
              <Btn className="secondary" disabled={!window.lilt || loading} onClick={() => void add()}>
                <FolderOpen />
                PNG 序列
              </Btn>
            </div>
            <small>
              {window.lilt
                ? '序列按文件名自然排序。视频使用源帧率，仅导入画面。'
                : '请在绘动桌面版里链接本机素材。'}
            </small>
          </Section>
          {current && <Settings key={current.id} layer={current} />}
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <Film />
            素材片段
          </h2>
          <small>{rows.length} 层</small>
        </div>
        <div className="windowList">
          {!rows.length && <p className="muted">在右侧选择一支视频或整组 PNG，把外部镜头合入当前动作。</p>}
          {rows.map((l) => {
            const m = l.live!.media!,
              frame = pickFrame(p, l, time)?.index
            return (
              <button key={l.id} onClick={() => pick(l.id)} aria-pressed={l === current}>
                <b className="pEllipsis">{l.name}</b>
                <span>{frame === undefined ? '未出场' : 'F' + fmt(time) + ' → 源 F' + frame}</span>
                <span>
                  {m.freeze !== undefined ? '定格' : m.timeKeys?.length ? '时间键' : fmt(m.speed) + '×'}
                </span>
                <span>{m.source.file ? '链接' : '内嵌'}</span>
              </button>
            )
          })}
        </div>
      </div>
    </Layout>
  )
}
