import { temporary } from './temporary.mjs'
import path from 'node:path'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
const run = promisify(execFile)
export async function lab(name, folder) {
  const exe = process.env.LILT_EXE
  const ai = exe ? path.join(path.dirname(exe), 'AI') : path.resolve('dist/AI')
  await fs.mkdir('checks', { recursive: true })
  const dir = folder ?? (await temporary(name))
  const env = { ...process.env, LILT_PROFILE: dir }
  const dest = (f) => path.join(dir, f)
  const cli = async (...args) => {
    try {
      const result = await run(process.execPath, [path.join(ai, 'lilt.cjs'), ...args.map(String)], {
        env,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 64e6,
      })
      return JSON.parse(result.stdout)
    } catch (e) {
      throw Error(String(e.stderr || e.message).slice(-760))
    }
  }
  const state = () => cli('state')
  const edit = async (operations, action) => {
    const s = await cli('status')
    await fs.writeFile(dest('ops.json'), JSON.stringify(operations))
    return cli(
      'edit',
      dest('ops.json'),
      '--revision',
      s.revision,
      '--document',
      s.documentId,
      ...(action ? ['--action', action] : []),
    )
  }
  const query = async (topic, ...args) => (await cli('query', topic, ...args)).data
  const render = async (f, ...args) => cli('render', '--out', dest(f), '--overwrite', ...args)
  const close = async () => {
    try {
      await cli('stop')
    } finally {
      for (let i = 0; i < 120; i++) {
        if (
          !(await fs.access(dest('bridge.json')).then(
            () => true,
            () => false,
          ))
        )
          break
        await delay(50)
      }
    }
  }
  await cli('start')
  return { cli, dest, query, state, edit, render, close, dir, ai, env }
}
