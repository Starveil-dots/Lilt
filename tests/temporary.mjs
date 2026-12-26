import { existsSync, mkdtempDisposableSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'

// Only dispose directories created by this process. A supplied profile or
// a saved test fixture never enters this list.
const owned = new Set()
export async function temporary(label) {
  if (!/^[\w-]+$/u.test(label)) throw Error('Invalid test label')
  const disposable = mkdtempDisposableSync(path.join(tmpdir(), 'Lilt-' + label + '-'))
  const actual = realpathSync(disposable.path)
  if (
    path.dirname(actual) !== realpathSync(tmpdir()) ||
    !path.basename(actual).startsWith('Lilt-' + label + '-')
  )
    throw Error('Test profile escaped temp root')
  owned.add({ disposable, actual })
  return disposable.path
}
function dispose(item) {
  const { disposable, actual } = item
  if (existsSync(disposable.path)) {
    if (realpathSync(disposable.path) !== actual || existsSync(path.join(actual, 'bridge.json'))) {
      console.warn('Active or moved; keeping test profile', actual)
      owned.delete(item)
      return
    }
    disposable.remove()
  }
  owned.delete(item)
}
process.once('beforeExit', async () => {
  for (const item of owned) {
    for (let i = 0; i < 8; i++) {
      try {
        dispose(item)
        break
      } catch {
        if (i < 7) await pause(250)
      }
    }
  }
})
// A failed assertion bypasses beforeExit. At exit only synchronous
// disposal can complete; leave an active application's profile untouched.
process.once('exit', () => {
  for (const item of owned) {
    try {
      dispose(item)
    } catch (error) {
      console.warn(error.message)
    }
  }
})
