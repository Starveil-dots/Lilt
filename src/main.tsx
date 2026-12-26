import { createRoot } from 'react-dom/client'
import App from './ui/App'
import { start } from './io'
import { remote } from './assistant'
import './style.css'
import './workspace.css'
import './dialogs.css'
import './timeline.css'
import './pixel.css'
import './audio.css'
import './drawing.css'
import './swarm.css'
import './production.css'
if (window.renderHelper) {
  window.renderHelper.run(async (meta, text, write) =>
    (await import('./core/production/video')).renderHelper(meta, text, write),
  )
} else {
  createRoot(document.getElementById('root')!).render(<App />)
  window.lilt?.onRequest(remote)
  void start()
}
