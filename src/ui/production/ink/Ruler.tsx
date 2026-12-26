import { useLayoutEffect, useRef, useState } from 'react'
import { clamp, fmt } from '../../../core/model'
import { useDesk } from '../Workspace'

export type Tick = { t: number; label?: string; tone?: string; strong?: boolean }
export function Ruler({
  ticks,
  label,
  at,
  onPick,
}: {
  ticks: Tick[]
  label: string
  at?: (t: number) => number
  onPick?: (t: number, index?: number) => void
}) {
  const el = useRef<HTMLCanvasElement>(null)
  const [dim, resize] = useState({ w: 0, h: 0 })
  const { view, time, seek } = useDesk()
  const plot = useRef<{ left: number; step: number }>({ left: 0, step: 1 })
  useLayoutEffect(() => {
    const canvas = el.current!
    const ro = new ResizeObserver(() => resize({ w: canvas.clientWidth, h: canvas.clientHeight }))
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    const { w, h } = dim
    if (w < 30 || !h) return
    const canvas = el.current!,
      dpr = devicePixelRatio
    if (canvas.width !== Math.floor(w * dpr)) canvas.width = Math.floor(w * dpr)
    if (canvas.height !== Math.floor(h * dpr)) canvas.height = Math.floor(h * dpr)
    const c = canvas.getContext('2d')!
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.clearRect(0, 0, w, h)
    c.font = '12px "Cascadia Mono", "Microsoft YaHei UI", monospace'
    const left = 23,
      step = (w - left * 2) / Math.max(1, view.frames - 1)
    plot.current = { left, step }
    const x = (t: number) => left + t * step
    const line = (a: number, b: number, y: number, z: number, color: string) => {
      c.strokeStyle = color
      c.lineWidth = 1
      c.beginPath()
      c.moveTo(a, b)
      c.lineTo(y, z)
      c.stroke()
    }
    const every = Math.max(1, Math.ceil(70 / (step * view.fps))) * view.fps
    c.textAlign = 'left'
    for (let i = 0; i < view.frames; i += every) {
      line(x(i), 5, x(i), h - 5, '#424451')
      c.fillStyle = '#a4adbf'
      c.fillText(fmt(i / view.fps, 3) + ' s', x(i) + 5, 18)
    }
    if (at) {
      const vals = Array.from({ length: Math.floor(w) }, (_, i) =>
        at((i / (Math.floor(w) - 1)) * (view.frames - 1)),
      )
      const lo = Math.min(...vals),
        hi = Math.max(...vals)
      c.lineWidth = 1.6
      c.strokeStyle = '#ab9af9'
      c.beginPath()
      vals.forEach((v, i) =>
        c.lineTo(
          x((i / (Math.floor(w) - 1)) * (view.frames - 1)),
          h - 34 - (h - 65) * (hi === lo ? 0.5 : (v - lo) / (hi - lo)),
        ),
      )
      c.stroke()
    }
    let right = -Infinity
    for (const tick of ticks) {
      if (tick.t < 0 || tick.t >= view.frames) continue
      const px = x(tick.t),
        z = tick.strong ? 31 : 45
      const ink =
        tick.t <= time ? (tick.t > time - 1 ? '#ffad8f' : (tick.tone ?? '#7fe5bd')) : (tick.tone ?? '#969fb5')
      line(px, z, px, h - 30, ink)
      c.fillStyle = ink
      c.beginPath()
      c.moveTo(px, z - 5)
      c.lineTo(px + 5, z)
      c.lineTo(px, z + 5)
      c.lineTo(px - 5, z)
      c.closePath()
      c.fill()
      if (tick.label && px > right) {
        c.textAlign = 'center'
        c.fillText(tick.label, px, h - 9)
        right = px + c.measureText(tick.label).width + 11
      }
    }
    const a = x(time)
    line(a, 2, a, h - 24, '#ff997b')
    line(a + 1, 2, a + 1, h - 24, '#ff997b')
    c.fillStyle = '#ff997b'
    c.fillRect(a - 4, 0, 9, 5)
  }, [dim, ticks, view, time, at])
  const locate = (e: React.PointerEvent<HTMLCanvasElement>, pick: boolean) => {
    const { left, step } = plot.current
    const t = clamp(
      (e.clientX - e.currentTarget.getBoundingClientRect().left - left) / step,
      0,
      view.frames - 1,
    )
    const closest = ticks.reduce(
      (j, v, i) => (Math.abs(v.t - t) < (j < 0 ? 8 / step : Math.abs(ticks[j].t - t)) ? i : j),
      -1,
    )
    const target = closest < 0 ? Math.round(t) : ticks[closest].t
    if (pick && onPick) onPick(target, closest < 0 ? undefined : closest)
    else seek(target)
  }
  return (
    <canvas
      className="inkScale"
      ref={el}
      role="slider"
      aria-valuenow={time}
      aria-valuemin={0}
      aria-valuemax={view.frames}
      aria-label={label}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.currentTarget.setPointerCapture(e.pointerId)
          locate(e, false)
        }
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) locate(e, false)
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) locate(e, true)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          seek(e.key === 'Home' ? 0 : view.frames - 1)
        }
      }}
    />
  )
}
