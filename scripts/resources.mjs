import path from 'node:path'
import fs from 'node:fs/promises'
import { build } from 'esbuild'
import sharp from 'sharp'
import ico from 'png-to-ico'
const logo = 'public/lilt.svg'
const png = await Promise.all(
  [16, 24, 32, 48, 64, 128, 256].map((size) =>
    sharp(logo, { density: 512 }).resize(size, size).png().toBuffer(),
  ),
)
await fs.writeFile('dist/lilt.ico', await ico(png))
await fs.mkdir('dist/AI', { recursive: true })
const packages = new Set([
  'acorn',
  'react',
  'react-dom',
  'scheduler',
  'immer',
  'lucide-react',
  'fflate',
  'gifenc',
  'zustand',
  'zod',
  'svgpath',
  '@jitl/quickjs-singlefile-browser-release-sync',
  'quickjs-emscripten-core',
  '@jitl/quickjs-ffi-types',
])
for (const [name, file] of [
  ['lilt', 'cli.cjs'],
  ['lilt-mcp', 'mcp.mjs'],
]) {
  const bundle = await build({
    entryPoints: [path.resolve('bridge', file)],
    outfile: 'dist/AI/' + name + '.cjs',
    bundle: true,
    minify: false,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    legalComments: 'eof',
    metafile: true,
  })
  for (const leaf of Object.keys(bundle.metafile.inputs)) {
    const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(leaf)
    if (m) packages.add(m[1])
  }
}
const fonts = await build({
  entryPoints: ['desktop/fonts.cjs'],
  platform: 'node',
  // unicode-properties' browser export embeds its data table instead of
  // resolving data.trie relative to import.meta.url inside a CJS archive.
  conditions: ['browser'],
  external: ['electron'],
  bundle: true,
  outfile: 'generated/fonts.cjs',
  target: 'node22',
  format: 'cjs',
  metafile: true,
})
if (Object.keys(fonts.metafile.inputs).some((f) => f.endsWith('/binaryTrie.node.js'))) {
  throw Error('字体数据未打包：缺少内嵌 Unicode 字符表')
}
for (const leaf of Object.keys(fonts.metafile.inputs)) {
  const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(leaf)
  if (m) packages.add(m[1])
}
let notices = ''
for (const pkg of [...packages].sort()) {
  const dir = path.resolve('node_modules', pkg)
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
  const file = (await fs.readdir(dir)).find((name) => /^licen[cs]e(\.txt|\.md)?$/i.test(name))
  const license = file ? await fs.readFile(path.join(dir, file), 'utf8') : 'License: ' + meta.license
  notices += pkg + ' ' + meta.version + '\n' + license + '\n\n'
}
await fs.writeFile('dist/AI/ThirdPartyNotices.txt', notices)
