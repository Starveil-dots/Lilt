import type { Project } from './model'
import { isScreen } from './production/effect-data'

// Old readers strip unknown object fields. Tag only files that would lose
// authored data, so an older installation refuses them instead of re-saving
// a missing plate, flat perspective or silent envelope. Inspect expanded
// layers even for library-backed files stored as differences.
export function forStorage(p: Project, compact = p) {
  const book = p.production
  if (
    book?.effects?.some((e) => isScreen(e.type)) ||
    book?.audio?.some((a) => a.gainKeys?.length) ||
    book?.flat?.modules?.some((m) => m.code.includes('lighter'))
  )
    return { ...compact, version: 5 }
  for (const c of [p, ...(p.clips ?? [])])
    for (const l of c.layers) {
      const live = l.live,
        program = live?.program,
        panel = live?.panel
      if (
        live?.media ||
        panel?.quad ||
        program?.images ||
        program?.code.includes('lighter') ||
        panel?.source.data.startsWith('{"version":5,') ||
        panel?.back?.data.startsWith('{"version":5,') ||
        l.cells.some((cell) => cell.paths.some((q) => q.blend === 'lighter'))
      )
        return { ...compact, version: 5 }
    }
  return compact
}
