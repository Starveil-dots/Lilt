import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Headphones, FileInput, X } from 'lucide-react'
import { Btn } from './parts'
import { readTrails, tableTrails, type TrailTable } from '../core/production/trail-table'
import { type Point, type Project, clamp } from '../core/model'
import type { InkFilter } from '../core/ink/trace'
import { readyFrame, atSegment } from '../core/production/cuts'
import { requireFrame } from '../core/production/evaluate'
import { scopedImage, trajectories, type Trail } from '../core/production/review-lens'
import { layerBy } from '../core/clips'
import { explain } from '../core/plan'

export type Crop = [number, number, number, number]
export type Viewport = {
  left: number
  right: number
  at: number
  crop: Crop
  layer?: string
  line: Point[]
  trails: boolean
  names: string
  blind: boolean
}
export function cropTo(p: Project, q: Project, c: Crop): Crop {
  const x = p.width / q.width,
    y = p.height / q.height
  return [x * c[0], y * c[1], x * c[2], y * c[3]]
}
const colors = ['#ff9874', '#77f8d0', '#c8acff', '#ffe088', '#77ddff', '#ff8cca']
function overlay(c: CanvasRenderingContext2D, crop: Crop, line: Point[], rows: Trail[], index: number) {
  const [x, y, w, h] = crop,
    sx = c.canvas.width / w,
    sy = c.canvas.height / h
  const pos = (q: Point): [number, number] => [(q.x - x) * sx, (q.y - y) * sy]
  c.save()
  const unit = clamp(c.canvas.width / Math.max(1, c.canvas.clientWidth), 1, 6)
  c.lineCap = 'round'
  c.lineJoin = 'round'
  const outline = '#12171edb'
  const trace = (color: string) => {
    c.lineWidth = 3 * unit
    c.strokeStyle = outline
    c.stroke()
    c.lineWidth = 1.45 * unit
    c.strokeStyle = color
    c.stroke()
  }
  if (line.length) {
    c.setLineDash([6 * unit, 5 * unit])
    c.beginPath()
    c.moveTo(...pos(line[0]))
    c.lineTo(...pos(line.at(-1)!))
    trace('#fff4b4')
    c.setLineDash([])
    c.fillStyle = '#ffe38c'
    for (const p of line) {
      c.beginPath()
      c.arc(...pos(p), 3 * unit, 0, Math.PI * 2)
      c.fill()
    }
  }
  rows.forEach(({ samples, name }, i) => {
    const color = colors[i % colors.length]
    c.beginPath()
    let pen = false
    for (let t = 0; t < samples.length; t++) {
      const q = samples[t]
      if (!q) {
        pen = false
        continue
      }
      if (pen) c.lineTo(...pos(q))
      else c.moveTo(...pos(q))
      pen = true
    }
    trace(color)
    const q = samples[index]
    if (q) {
      const [x, y] = pos(q)
      if (x < 0 || x > c.canvas.width || y < 0 || y > c.canvas.height) return
      c.beginPath()
      c.arc(x, y, 3.6 * unit, 0, 2 * Math.PI)
      c.strokeStyle = outline
      c.lineWidth = 2 * unit
      c.stroke()
      c.fillStyle = color
      c.fill()
      c.font = '600 ' + 12 * unit + 'px "Microsoft YaHei UI"'
      const width = c.measureText(name).width + 8 * unit
      const left = clamp(
        x + width + 10 * unit < c.canvas.width ? x + 6 * unit : x - width - 6 * unit,
        0,
        Math.max(0, c.canvas.width - width),
      )
      const top = clamp(y - 21 * unit, 0, Math.max(0, c.canvas.height - 18 * unit))
      c.fillStyle = outline
      c.beginPath()
      c.roundRect(left, top, width, 18 * unit, 4 * unit)
      c.fill()
      c.fillStyle = color
      c.fillText(name, left + 4 * unit, top + 13 * unit)
    }
  })
  c.restore()
}

export function ReviewPane({
  scene,
  reference,
  label,
  side,
  view,
  ink,
  onPoint,
  onCrop,
  onPause,
  onRange,
}: {
  scene: Project
  reference: Project
  label: string
  side: 'A' | 'B'
  view: Viewport
  ink?: InkFilter
  onPoint: (point: Point) => void
  onCrop: (rect: Crop) => void
  onPause: () => void
  onRange: (from: number, last: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Point | null>(null)
  const [rect, setRect] = useState<Crop>()
  const [tracks, setTracks] = useState<Trail[]>([])
  const [table, setTable] = useState<{ scope: Project; data: TrailTable; name: string }>()
  const attached = table?.scope === scene ? table : undefined
  const picker = useRef<HTMLInputElement>(null)
  const [tableError, setTableError] = useState('')
  async function attach(file: File) {
    onPause()
    try {
      const data = readTrails(await file.text())
      if (data.from >= scene.frames) throw Error('表中帧号超过画面长度，请核对动作或全片范围')
      setTable({ scope: scene, data, name: file.name })
      setTableError('')
    } catch (e) {
      setTableError(explain(e))
    }
  }
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const [shot, nameShot] = useState('')
  const { at, layer, blind, left, right, trails, names } = view
  const ratio = scene.fps / reference.fps
  const t = Math.min(scene.frames - 1e-6, at * ratio)
  const first = Math.floor(left * ratio)
  useEffect(() => {
    let disposed = false
    setTracks([])
    report('')
    if (!trails || blind) return
    const end = Math.min(scene.frames, Math.ceil((right + 1) * ratio))
    const keys = names
      .trim()
      .split(/[，,\s]+/)
      .filter(Boolean)
    if (attached) {
      const points = tableTrails(attached.data, first, end, keys)
      setTracks(points)
      if (!points.length) report('当前区间没有匹配的坐标')
      return
    }
    void trajectories(
      scene,
      first,
      end,
      layer,
      keys,
      () => disposed,
      (i) => {
        if (!disposed) report('轨迹 ' + (i - first + 1) + '/' + (end - first))
      },
    )
      .then((rows) => {
        if (!disposed) {
          setTracks(rows)
          report(rows.length ? '' : '未找到匹配的接点')
        }
      })
      .catch((e) => {
        if (!disposed) report(explain(e))
      })
    return () => {
      disposed = true
    }
  }, [trails, names, layer, first, right, scene, ratio, blind, attached])
  useEffect(() => {
    let disposed = false
    if (blind) return
    void readyFrame(scene, t)
      .then(() => {
        if (disposed || !ref.current) return
        const f = requireFrame(scene, t)
        const id = layer ? layerBy(f.p, layer).id : undefined
        const crop = cropTo(scene, reference, view.crop)
        const frame = scopedImage(f.p, f.t, 1280, id, crop, ink)
        const target = ref.current
        if (target.width !== frame.width) target.width = frame.width
        if (target.height !== frame.height) target.height = frame.height
        const ctx = target.getContext('2d')!
        ctx.clearRect(0, 0, target.width, target.height)
        ctx.drawImage(frame, 0, 0)
        overlay(
          ctx,
          crop,
          view.line.map((q) => ({
            x: (q.x * scene.width) / reference.width,
            y: (q.y * scene.height) / reference.height,
          })),
          tracks,
          Math.floor(t) - first,
        )
        target.dataset.frame = String(t)
        nameShot(atSegment(scene, t)?.shot.name ?? '')
        fail('')
      })
      .catch((e) => {
        if (!disposed) {
          fail(explain(e))
          ref.current?.getContext('2d')?.clearRect(0, 0, ref.current.width, ref.current.height)
        }
      })
    return () => {
      disposed = true
    }
  }, [scene, reference, t, view.crop, view.line, first, tracks, layer, blind, ink])
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const b = e.currentTarget.getBoundingClientRect()
    return { x: clamp((e.clientX - b.x) / b.width, 0, 1), y: clamp((e.clientY - b.y) / b.height, 0, 1) }
  }
  function crop(e: PointerEvent<HTMLCanvasElement>): Crop {
    const start = gesture.current!,
      q = point(e)
    return [Math.min(q.x, start.x), Math.min(q.y, start.y), Math.abs(q.x - start.x), Math.abs(q.y - start.y)]
  }
  const labelTime = Number(t.toFixed(3))
  return (
    <figure className={'reviewPane side' + side}>
      <figcaption>
        <b>{side}</b>
        <span>{blind ? (side === 'A' ? '对照版' : '当前版') : label}</span>
        {!blind && shot && <span>{shot}</span>}
        <strong>F{labelTime}</strong>
        {!blind && trails && (
          <>
            <input
              ref={picker}
              aria-label={side + ' 轨迹表'}
              type="file"
              accept=".csv,.tsv"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void attach(file)
              }}
            />
            {attached && (
              <Btn
                className="trailRange"
                title={attached.name + ' · 定位到表内区间'}
                onClick={() =>
                  onRange(Math.floor(attached.data.from / ratio), Math.ceil(attached.data.to / ratio) - 1)
                }
              >
                F{attached.data.from}–{attached.data.to - 1}
              </Btn>
            )}
            <Btn icon title={'载入 ' + side + ' 轨迹表'} onClick={() => picker.current?.click()}>
              <FileInput />
            </Btn>
            {(attached || tableError) && (
              <Btn
                icon
                title={'清除 ' + side + ' 轨迹表'}
                onClick={() => {
                  setTable(undefined)
                  setTableError('')
                }}
              >
                <X />
              </Btn>
            )}
          </>
        )}
      </figcaption>
      <div className="reviewPicture">
        {blind ? (
          <div className="earOnly">
            <Headphones size={38} />
            盲听 · 画面与字幕已遮住
          </div>
        ) : (
          <div className="reviewViewport" style={{ aspectRatio: view.crop[2] / view.crop[3] }}>
            <canvas
              ref={ref}
              aria-label={label + '，第 ' + labelTime + ' 帧，点选追笔或拖框放大'}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return
                onPause()
                gesture.current = point(e)
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (gesture.current) setRect(crop(e))
              }}
              onPointerCancel={() => {
                gesture.current = null
                setRect(undefined)
              }}
              onPointerUp={(e) => {
                if (!gesture.current) return
                const [x, y, w, h] = crop(e),
                  [cx, cy, cw, ch] = view.crop
                gesture.current = null
                setRect(undefined)
                if (w * e.currentTarget.clientWidth > 6 && h * e.currentTarget.clientHeight > 6) {
                  onCrop([cx + cw * x, cy + ch * y, cw * w, ch * h])
                } else {
                  const q = point(e)
                  onPoint({ x: cx + cw * q.x, y: cy + ch * q.y })
                }
              }}
            />
            {rect && (
              <i
                className="reviewRect"
                style={{
                  left: rect[0] * 100 + '%',
                  top: rect[1] * 100 + '%',
                  width: rect[2] * 100 + '%',
                  height: rect[3] * 100 + '%',
                }}
              />
            )}
          </div>
        )}
        {error && !blind && (
          <span role="alert" className="reviewMessage error">
            {error}
          </span>
        )}
        {trails && (tableError || status) && !blind && !error && (
          <span className="reviewMessage">{tableError || status}</span>
        )}
      </div>
    </figure>
  )
}
