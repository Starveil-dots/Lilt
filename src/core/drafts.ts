import type { Project } from './model'
import { forStorage } from './file-version'
import { savedScene } from './production/references'

// The editor is immutable. Transfer changed geometry and material only. A
// marker is stripped before the index leaves the renderer; raw source strings
// can never be mistaken for a reference when the draft is assembled again.
export class DraftWriter {
  private saved = new Map<unknown, number>()
  private next = 1
  private revision?: string
  async write(p: Project, unsaved: boolean, send: (parts: string, layout: string) => Promise<unknown>) {
    const rows = new Map<unknown, number>()
    const links: number[] = []
    const pending: [number, unknown][] = []
    const marker = ':lilt:' + crypto.randomUUID()
    const root = JSON.stringify({ ...forStorage(p, savedScene(p)), unsaved }, (k, item) => {
      const independent =
        (typeof item === 'string' && item.length >= 4096) ||
        (Array.isArray(item) &&
          item.length > 0 &&
          (['paths', 'glyphs', 'retouch', 'vertices'].includes(k) || (k === 'keys' && item.length > 48))) ||
        (k === 'parts' && item && typeof item === 'object' && !Array.isArray(item))
      if (!independent) return item
      let id = rows.get(item)
      if (!id) {
        const last = this.saved.get(item)
        id = last ?? this.next++
        rows.set(item, id)
        if (!last) pending.push([id, item])
      }
      links.push(id)
      return marker
    })
    const layout = root.split(JSON.stringify(marker))
    if (layout.length !== links.length + 1) throw Error('自动存盘索引无效')
    const revision = crypto.randomUUID()
    const parts: string[] = [],
      index: [number, number][] = []
    let tick = performance.now()
    for (const [id, value] of pending) {
      const chunk = JSON.stringify(value)
      parts.push(chunk)
      index.push([id, chunk.length])
      if (performance.now() - tick > 8) {
        await new Promise((done) => setTimeout(done, 0))
        tick = performance.now()
      }
    }
    const info = JSON.stringify({ layout, links, index, revision, previous: this.revision })
    const result = await send(parts.join(''), info)
    this.saved = rows
    this.revision = revision
    return result
  }
}
