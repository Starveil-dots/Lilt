import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import './pen.mjs'
await mkdir('generated', { recursive: true })
await build({
  entryPoints: ['src/core/ink/flash-report.ts'],
  outfile: 'generated/flash.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
})
await build({
  entryPoints: ['src/player.ts'],
  outfile: 'generated/lilt-player.js',
  bundle: true,
  format: 'iife',
  globalName: 'Lilt',
  platform: 'browser',
  target: 'chrome130',
  minify: true,
  legalComments: 'eof',
})
const runtime = await readFile('generated/lilt-player.js')
await writeFile('generated/player.gz.txt', gzipSync(runtime).toString('base64'))
