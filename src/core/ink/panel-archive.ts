import type { Project, Layer } from '../model'
import type { PanelSource } from './panel-data'

// Keep one vector source per file, even for many differently timed views.
// Ordinary projects and single-use drawings retain the original layout.
export function shareWindows(p: Project): Project {
  const seen = new Set<string>(),
    refs = new Map<string, number>()
  for (const c of [p, ...(p.clips ?? [])])
    for (const l of c.layers) {
      const window = l.live?.panel
      if (!window) continue
      for (const src of [window.source, window.back]) {
        if (!src) continue
        if (!seen.has(src.data)) seen.add(src.data)
        else if (!refs.has(src.data)) refs.set(src.data, refs.size)
      }
    }
  if (!refs.size) return p
  const compact = (s: PanelSource) => (refs.has(s.data) ? { ...s, data: '@window:' + refs.get(s.data) } : s)
  const layer = (l: Layer) => {
    const q = l.live?.panel
    if (!q) return l
    return {
      ...l,
      live: { ...l.live, panel: { ...q, source: compact(q.source), back: q.back && compact(q.back) } },
    }
  }
  return {
    ...p,
    windowArt: [...refs.keys()],
    layers: p.layers.map(layer),
    clips: p.clips?.map((c) => ({ ...c, layers: c.layers.map(layer) })),
  }
}

// Only applied to newly parsed copies. The editor, history and snapshots
// always work with complete sources; no reference depends on layer order.
export function expandWindows(p: Project) {
  if (!p.windowArt) return
  for (const c of [p, ...(p.clips ?? [])])
    for (const l of c.layers) {
      const window = l.live?.panel
      if (!window) continue
      for (const s of [window.source, window.back]) {
        if (!s || !s.data.startsWith('@window:')) continue
        const i = s.data.slice(8)
        const data = p.windowArt[Number(i)]
        if (!/^\d+$/.test(i) || !data || !data.startsWith('{')) throw Error('内嵌分窗的源版丢失或损坏')
        s.data = data
      }
    }
  delete p.windowArt
}
