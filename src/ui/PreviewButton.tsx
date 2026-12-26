import { useState, useEffect, useRef } from 'react'
import { CirclePlay, TimerReset, Square } from 'lucide-react'
import { type Project } from '../core/model'
import { type Preview, makePreview } from '../core/ink/preview'
import { type Matrix } from '../core/motion'
import { problem, notify } from '../studio'
import { Btn } from './parts'
import { runway } from './preview-queue'
let cached: { p: WeakRef<Project>; cache: Preview; queue: ReturnType<typeof runway> } | undefined
export const readyPreview = (p: Project) => (cached?.p.deref() === p ? cached.cache : undefined)
export const previewFrame = (c: CanvasRenderingContext2D, p: Project, t: number, m: Matrix) =>
  cached?.p.deref() === p && (cached.queue.draw(c, p, t, m) || cached.cache.draw(c, t, m))
// A newly sized GPU canvas can spend multiple refreshes uploading the
// first frame. Start the playback clock only after it has been presented.
export function afterPresentation() {
  return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
}
export function nextPresented(wanted: number, previous: number, ordered: boolean) {
  // When not tied to live audio, present every cached frame in order.
  // For live playback a brief late tick is recoverable; a large gap must
  // follow the soundtrack and is counted by FrameMeter.
  return !ordered && wanted - previous > 4 ? wanted : Math.min(previous + 1, wanted)
}
export function PreviewButton({
  scene,
  start,
  playing,
  time,
  icon = false,
}: {
  scene: Project
  start: () => void
  playing: boolean
  time: number
  icon?: boolean
}) {
  const [progress, report] = useState<number>()
  const stop = useRef<AbortController>(undefined)
  const current = readyPreview(scene)
  useEffect(() => {
    if (cached && cached.p.deref() !== scene) {
      cached.queue.close()
      cached = undefined
    }
    report(undefined)
    return () => stop.current?.abort()
  }, [scene])
  const run = async () => {
    if (progress !== undefined) {
      stop.current?.abort()
      return
    }
    if (playing) return
    if (cached && readyPreview(scene)) {
      await cached.queue.prime(time)
      return start()
    }
    const token = new AbortController()
    stop.current = token
    try {
      report(0)
      const cache = await makePreview(scene, report, () => token.signal.aborted)
      if (token.signal.aborted) return
      cached?.queue.close()
      cached = { p: new WeakRef(scene), cache, queue: runway(cache, !!scene.loop || !!scene.range) }
      await cached.queue.prime(time)
      if (token.signal.aborted) return
      notify(
        '已缓存 ' +
          (cache.to - cache.from) +
          ' 帧 · ' +
          cache.w +
          ' × ' +
          cache.h +
          ' · ' +
          Math.ceil(cache.bytes / 1048576) +
          ' MB',
      )
      start()
    } catch (e) {
      if (!token.signal.aborted) problem(e)
    } finally {
      if (stop.current === token) report(undefined)
    }
  }
  const title =
    progress !== undefined
      ? '取消预缓存'
      : current
        ? '重播缓存 · ' + current.w + ' × ' + current.h
        : '无损预缓存后播放 · 最高 1080p'
  return (
    <Btn
      className="previewCache"
      title={title}
      icon={icon}
      active={!!current}
      aria-label={title}
      disabled={playing}
      data-bytes={current?.bytes}
      data-width={current?.w}
      data-height={current?.h}
      onClick={run}
    >
      {progress !== undefined ? <Square /> : current ? <CirclePlay /> : <TimerReset />}
      {!icon && (
        <span>
          {progress !== undefined ? Math.round(progress * 100) + '%' : current ? '已缓存' : '缓存播放'}
        </span>
      )}
    </Btn>
  )
}
