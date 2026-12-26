import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Project } from '../core/model'
import { useStudio } from '../studio'
import { idleSequence } from './sequence'
import { readyPreview } from './PreviewButton'
import { stopStream } from './sequence-stream'

// Measure distinct frames actually committed to this canvas view. Time may
// advance multiple frames between two paints; display that gap, not RAF Hz.
export function FrameMeter({ scene, playing, time }: { scene: Project; playing: boolean; time: number }) {
  const badge = useRef<HTMLSpanElement>(null)
  const preparing = useStudio((s) => (s.warming?.scene === scene ? s.warming.percent : undefined))
  useEffect(() => () => stopStream(scene), [scene])
  useEffect(() => {
    if (!playing && !readyPreview(scene)) return idleSequence(scene)
  }, [scene, playing, time])
  const current = useRef<{
    start: number
    frame: number
    count: number
    lost: number
    last: number
    begin: number
    draws: number
  }>(undefined)
  useLayoutEffect(() => {
    current.current = undefined
  }, [scene])
  useLayoutEffect(() => {
    const el = badge.current!,
      now = performance.now(),
      at = Math.floor(time)
    const m = current.current
    if (playing && preparing !== undefined) {
      el.textContent = '准备程序帧 ' + preparing + '% · 空格取消'
      el.classList.remove('slow')
      delete el.dataset.fps
      delete el.dataset.dropped
      current.current = undefined
      return
    }
    const show = (n: number, lost: number) => {
      const text = n.toFixed(1) + ' / ' + scene.fps + ' fps' + (lost ? ' · 跳过 ' + lost + ' 帧' : '')
      el.textContent = text
      el.dataset.fps = String(n)
      el.dataset.dropped = String(lost)
      el.classList.toggle('slow', lost > 0 || n < scene.fps * 0.9)
    }
    if (!playing) {
      if (!m) el.textContent = ''
      if (m && m.draws > 0 && m.last > m.begin) show((1000 * m.draws) / (m.last - m.begin), m.lost)
      current.current = undefined
      if (el.textContent) {
        const timer = window.setTimeout(() => {
          el.textContent = ''
        }, 2600)
        return () => clearTimeout(timer)
      }
      return
    }
    if (!m) {
      el.classList.remove('slow')
      delete el.dataset.fps
      delete el.dataset.dropped
      current.current = { start: now, begin: now, draws: 0, last: now, frame: at, count: 0, lost: 0 }
      el.textContent = '测量中 · ' + scene.fps + ' fps'
      return
    }
    if (at === m.frame) return
    const [first, end] = scene.range ?? [0, scene.frames]
    const gap = at >= m.frame ? at - m.frame : end - m.frame + at - first
    m.lost += Math.max(0, Math.round(gap) - 1)
    m.count++
    m.draws++
    m.last = now
    m.frame = at
    if (now - m.start >= 450) {
      show((1000 * m.count) / (now - m.start), m.lost)
      m.start = now
      m.count = 0
    }
  }, [scene, playing, time, preparing])
  return <span aria-label="实播帧率" className="frameMeter" ref={badge} />
}
