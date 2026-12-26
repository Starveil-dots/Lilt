// Keep the SVG parser in the QuickJS realm. No callback can reach a host
// object, including when a program calls addPath with arbitrary SVG text.
import { build } from 'esbuild'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
await mkdir('generated', { recursive: true })
const result = await build({
  entryPoints: ['svgpath'],
  bundle: true,
  write: false,
  minify: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'penSVG',
  target: 'es2020',
})
const license = await readFile('node_modules/svgpath/LICENSE', 'utf8')
await writeFile(
  'generated/pen.ts',
  'export const penSource=' + JSON.stringify('/*' + license + '*/\n' + result.outputFiles[0].text) + '\n',
)
