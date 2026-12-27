import type { Project } from '../model'

// An audio clip changes its start on the exposure sheet, never the rate of
// the recording. Carry the sampled aperture and manual closures by the same
// offset. Previously stale references must stay stale.
export function shiftVoices(p: Project, id: string, shift: (t: number) => number, ratio?: number) {
  const b = p.production
  if (!b) return
  for (const track of [...(b.voices ?? []), ...(b.mouths ?? [])]) {
    if (track.clip !== id) continue
    const recording = b.audio?.find((s) => s.id === track.source && s.clip === id)
    const delta = recording ? shift(recording.start) - recording.start : undefined
    const move = (f: number) => Math.max(0, Math.round(delta === undefined ? shift(f) : f + delta))
    if ('values' in track) {
      const start = move(track.from)
      if (!recording && ratio !== undefined && ratio !== 1) {
        const end = move(track.from + track.values.length)
        const old = track.values
        track.values = Array.from(
          { length: Math.max(1, end - start) },
          (_, i) => old[Math.max(0, Math.min(old.length - 1, Math.floor((i + start) / ratio) - track.from))],
        )
      }
      track.from = start
    }
    if (track.closed)
      track.closed = track.closed.flatMap((r) => {
        const left = move(r.from),
          right = move(r.to)
        return left === right ? [] : [{ from: Math.min(left, right), to: Math.max(left, right) }]
      })
    if (
      recording &&
      delta !== undefined &&
      Number.isInteger(delta) &&
      track.recording?.start === recording.start
    )
      track.recording.start = shift(recording.start)
  }
}
