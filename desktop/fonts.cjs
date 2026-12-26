const path = require('node:path')
const fs = require('node:fs/promises')
const { app } = require('electron')
const titles = {
  'msyh.ttc': '微软雅黑',
  'msyhbd.ttc': '微软雅黑 · 粗体',
  'msyhl.ttc': '微软雅黑 · 细体',
  'simsun.ttc': '宋体',
  'simhei.ttf': '黑体',
  'simkai.ttf': '楷体',
  'msjh.ttc': '微軟正黑體',
  'yugothb.ttc': '游ゴシック Bold',
  'arial.ttf': 'Arial',
  'arialbd.ttf': 'Arial Bold',
}
const cache = new Map()
let entries
async function available() {
  if (entries) return entries
  const roots = [
    path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts'),
    path.join(app.getPath('home'), 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts'),
  ]
  const list = []
  for (const dir of roots) {
    const files = await fs.readdir(dir, { withFileTypes: true }).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const file of files) {
      if (!file.isFile() || !/\.(ttc|ttf|otf)$/i.test(file.name)) continue
      const id = file.name
      if (!list.some((q) => q.id === id))
        list.push({ id, file: path.join(dir, id), name: titles[id.toLowerCase()] ?? path.parse(id).name })
    }
  }
  entries = list.sort(
    (a, b) =>
      Number(!titles[a.id.toLowerCase()]) - Number(!titles[b.id.toLowerCase()]) ||
      a.name.localeCompare(b.name, 'zh'),
  )
  return entries
}
async function typeface(font) {
  const list = await available()
  const item = list.find((v) => v.id.toLowerCase() === font.toLowerCase() || v.name === font)
  if (!item) throw Error('找不到本机字体：' + font + '。请从字体列表选择。')
  if (!cache.has(item.id)) {
    const file = await fs.readFile(item.file)
    const family = require('fontkit').create(file)
    const face = family.fonts?.[0] ?? family
    if (!face.unitsPerEm) throw Error('字体不含可读取的矢量轮廓')
    cache.set(item.id, { id: item.id, face, table: new Map(), alternates: new Map(), instances: new Map() })
    if (cache.size > 3) cache.delete(cache.keys().next().value)
  }
  return cache.get(item.id)
}
function outline(glyph, unit) {
  const box = glyph.bbox
  const d = glyph.path.scale(unit, -unit).toSVG()
  return {
    path: d,
    advance: glyph.advanceWidth * unit,
    bounds: d ? [box.minX * unit, -box.maxY * unit, box.maxX * unit, -box.minY * unit] : [0, 0, 0, 0],
  }
}

function verticalForm(font, char, horizontal, unit) {
  const { face, alternates } = font
  if (alternates.has(char)) return alternates.get(char)
  if (!font.features) {
    // The same TTC can expose vertical forms under kana, hani or DFLT.
    // Apply vrt2 and vert as alternatives, never on top of each other.
    font.features = []
    for (const script of ['kana', 'hani', 'DFLT']) {
      const available = face.getAvailableFeatures(script)
      for (const feature of ['vrt2', 'vert']) {
        if (available.includes(feature) && !font.features.some((v) => v.feature === feature))
          font.features.push({ script, feature })
      }
    }
  }
  let vertical
  for (const { script, feature } of font.features) {
    const [glyph] = face.layout(char, [feature], script).glyphs
    if (!glyph?.id || glyph.id === horizontal.id) continue
    const alt = outline(glyph, unit)
    if (!alt.path) continue
    vertical = { ...alt, feature }
    break
  }
  alternates.set(char, vertical)
  return vertical
}

function instance(family, weight) {
  const axis = family.face.variationAxes?.wght
  if (weight === undefined || !axis) return family
  if (!Number.isFinite(weight)) throw Error('字体字重无效')
  const w = Math.min(axis.max, Math.max(axis.min, weight))
  const entries = family.instances
  if (!entries.has(w)) {
    const face = family.face.getVariation({ wght: w })
    if (entries.size >= 4) entries.delete(entries.keys().next().value)
    entries.set(w, { id: family.id, face, weight: w, table: new Map(), alternates: new Map() })
  }
  return entries.get(w)
}
function readGlyph(family, char, lettering) {
  const { face, table } = family
  const code = char.codePointAt(0)
  if (!face.hasGlyphForCodePoint(code)) return
  const glyph = face.glyphForCodePoint(code)
  const unit = 1000 / face.unitsPerEm
  if (!table.has(char)) table.set(char, { char, ...outline(glyph, unit), varWeight: family.weight })
  const basic = table.get(char)
  if (!basic.path && !/\s/.test(char)) return
  const vertical = lettering && basic.path && verticalForm(family, char, glyph, unit)
  return vertical ? { ...basic, vertical } : basic
}
async function fontData(op, font, text, lettering = false, weight, fallback) {
  if (op === 'list') return (await available()).map(({ id, name }) => ({ id, name }))
  if (op === 'axes' && typeof font === 'string') return (await typeface(font)).face.variationAxes?.wght ?? null
  if (op !== 'outline' || typeof font !== 'string' || typeof text !== 'string' || text.length > 100000)
    throw Error('字形参数无效')
  const family = instance(await typeface(font), weight)
  let substitute
  const missing = [],
    result = []
  for (const char of new Set(text)) {
    if (/\r|\n/.test(char)) continue
    let shape = readGlyph(family, char, lettering)
    if (!shape && fallback) {
      if (typeof fallback !== 'string') throw Error('补字字体应为本机字体名')
      substitute ??= instance(await typeface(fallback), weight)
      const alternate = readGlyph(substitute, char, lettering)
      if (alternate) shape = { ...alternate, fallback: substitute.id }
    }
    if (!shape && /\s/.test(char))
      shape = {
        char,
        path: '',
        bounds: [0, 0, 0, 0],
        advance: char === '　' ? 1000 : 500,
        fallback: '标准空格',
      }
    if (shape) result.push(shape)
    else missing.push(char)
  }
  if (missing.length)
    throw Error(
      '字体「' +
        family.face.familyName +
        '」缺少轮廓：' +
        missing.slice(0, 12).join('') +
        '，请更换字体或指定 fallback 补字',
    )
  return { text: JSON.stringify(result) }
}
module.exports = { fontData }
