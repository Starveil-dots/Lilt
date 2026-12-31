import { createRoot } from 'react-dom/client'
import App from './ui/App'
import { start } from './io'
import { remote } from './assistant'
import { installBrushWorkers } from './core/ink/paint-ahead'
import './style.css'
import './workspace.css'
import './dialogs.css'
import './timeline.css'
import './pixel.css'
import './audio.css'
import './drawing.css'
import './swarm.css'
import './production.css'
installBrushWorkers(() => new Worker(new URL('./ui/sequence-worker.ts', import.meta.url), { type: 'module' }))
if (window.renderHelper) {
  window.renderHelper.run(async (meta, text, write) =>
    (await import('./core/production/video')).renderHelper(meta, text, write),
  )
} else {
  createRoot(document.getElementById('root')!).render(<App />)
  window.lilt?.onRequest(remote)
  void start()
}
