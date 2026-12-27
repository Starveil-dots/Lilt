import type { Project } from '../model'
export function mouthValues(p: Project, at: number) {
  const samples: Record<string, number> = Object.create(null)
  const closed = new Set<string>()
  for (const row of p.production?.voices ?? []) {
    if (row.clip !== (p.action?.id ?? 'main')) continue
    if (row.closed.some((k) => k.from <= at && at < k.to)) closed.add(row.speaker)
    const i = Math.floor(at + 1e-8) - row.from
    if (i < 0 || i >= row.values.length) continue
    samples[row.speaker] = Math.max(samples[row.speaker] ?? 0, row.values[i])
  }
  for (const name of closed) samples[name] = 0
  return samples
}
