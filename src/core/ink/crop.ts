import { near, type Cue, type Ease } from '../model'
import { easeAt } from '../motion'
import { morphPath } from '../morph'
import type { CropKey } from './schema'

export function setCrop(
  keys: CropKey[] | undefined,
  at: { t: number; when?: Cue },
  path: string | null,
  ease?: Ease,
  remove = false,
) {
  const prior = keys?.find((k) => near(k.t, at.t))
  const result = (keys ?? []).filter((k) => !near(k.t, at.t))
  if (!remove) result.push({ ...at, path, ease: ease ?? prior?.ease ?? 'linear' })
  return result.sort((a, b) => a.t - b.t)
}
export function cropAt(keys: CropKey[] | undefined, t: number, fallback?: string) {
  if (!keys?.length) return fallback
  const i = keys.findLastIndex((k) => k.t <= t + 1e-8)
  if (i < 0) return fallback
  const a = keys[i],
    b = keys[i + 1]
  if (!a.path || !b?.path || a.ease === 'hold' || near(t, a.t)) return a.path ?? undefined
  const commands = (d: string) => d.replace(/[^MLHVCSQTAZ]/gi, '').toUpperCase()
  if (commands(a.path) !== commands(b.path)) return a.path
  const u = easeAt((t - a.t) / (b.t - a.t), a.ease)
  return morphPath({ d: a.path, fill: '#000' }, { d: b.path, fill: '#000' }, u).d
}
