import { packager } from '@electron/packager'
import path from 'node:path'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'

const project = JSON.parse(await fs.readFile('package.json', 'utf8'))
const { version } = JSON.parse(await fs.readFile('node_modules/electron/package.json', 'utf8'))
const cache = path.join(process.env.LOCALAPPDATA, 'electron', 'Cache')
const zipName = 'electron-v' + version + '-win32-x64.zip'
let electronZipDir = process.env.ELECTRON_ZIP_DIR
if (!electronZipDir && existsSync(cache)) {
  const dirs = await fs.readdir(cache, { withFileTypes: true })
  const match = dirs.find((d) => d.isDirectory() && existsSync(path.join(cache, d.name, zipName)))
  if (match) electronZipDir = path.join(cache, match.name)
}
await fs.mkdir('releases', { recursive: true })
const base = await fs.mkdtemp(path.resolve('releases', 'Lilt-' + project.version + '-'))
// A source staging tree belongs to this pack, not to the release.
const stage = await fs.mkdtempDisposable(path.resolve(base, 'stage-'))
if (
  path.dirname(await fs.realpath(stage.path)) !== (await fs.realpath(base)) ||
  !/^stage-[a-zA-Z0-9]+$/.test(path.basename(stage.path))
)
  throw Error('暂存目录未通过校验')
let out
try {
  const dir = path.join(stage.path, 'app')
  await fs.mkdir(dir)
  await fs.cp('dist', path.join(dir, 'dist'), {
    recursive: true,
    filter: (file) => path.basename(file) !== 'AI',
  })
  await fs.cp('desktop', path.join(dir, 'desktop'), { recursive: true })
  await fs.copyFile('generated/fonts.cjs', path.join(dir, 'desktop', 'fonts.cjs'))
  await fs.copyFile('generated/flash.cjs', path.join(dir, 'desktop', 'flash.cjs'))
  const { name, productName, description, main } = project
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name, productName, description, main, version: project.version }, null, 2),
  )
  ;[out] = await packager({
    dir,
    out: base,
    name: '绘动',
    executableName: '绘动',
    icon: path.resolve('dist/lilt.ico'),
    electronVersion: version,
    electronZipDir,
    platform: 'win32',
    arch: 'x64',
    appVersion: project.version,
    asar: true,
    prune: false,
    overwrite: false,
    win32metadata: {
      ProductName: productName,
      FileDescription: description,
      InternalName: 'Lilt Studio',
      CompanyName: 'Lilt Studio',
    },
  })
} finally {
  await stage.remove()
}
if (!out) throw Error('没有产生可用的 Windows 输出')
await fs.cp('dist/AI', path.join(out, 'AI'), { recursive: true })
await fs.copyFile('generated/lilt-player.js', path.join(out, 'AI/lilt-player.js'))
for (const name of ['先读我.md', '操作说明.md', '制作指令.md']) {
  const guide = (await fs.readFile(path.join('docs', name), 'utf8')).replace(/\r?\n/g, '\r\n')
  await fs.writeFile(path.join(out, 'AI', name), guide)
}
await fs.writeFile('releases/last.txt', out)
console.log(out)
