const path = require('node:path')
const fs = require('node:fs/promises')
const { discard } = require('./render-temp.cjs')

function sidePaths(video) {
  const p = path.parse(video)
  if (!['.mov', '.mp4'].includes(p.ext.toLowerCase())) throw Error('WAV 旁交仅适用于视频')
  const wav = path.join(p.dir, p.name + '.wav')
  return { wav, metadata: wav + '.json' }
}
async function checkSidecars(video) {
  for (const file of Object.values(sidePaths(video))) {
    const item = await fs.lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (item) throw Error('旁交文件已存在，请换一个视频文件名：' + file)
  }
}

// Never accept an output path from the renderer. Both siblings derive from
// the video path chosen by the user. Never replace source recordings.
async function publish(video, wave, finish) {
  if (!wave) {
    await finish()
    return
  }
  const { wav, metadata } = sidePaths(video)
  if (typeof wave.data !== 'string' || !wave.data.startsWith('data:audio/wav;base64,'))
    throw Error('未收到编码前 WAV')
  const raw = Buffer.from(wave.data.slice(wave.data.indexOf(',') + 1), 'base64')
  const info = wave.meta
  if (
    !info ||
    !Number.isInteger(info.validSamples) ||
    info.validSamples < 1 ||
    info.sampleRate !== 48000 ||
    raw.length !== 44 + 4 * info.validSamples ||
    raw.toString('ascii', 8, 12) !== 'WAVE'
  )
    throw Error('编码前 WAV 样本数不一致')
  const ours = []
  async function write(file, bytes) {
    const handle = await fs.open(file, 'wx')
    ours.push(file)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  try {
    await write(wav, raw)
    await write(metadata, JSON.stringify({ ...info, file: path.basename(wav) }, null, 2))
    await finish()
    return { wav, metadata }
  } catch (e) {
    await Promise.all(ours.map((f) => discard(f).catch(() => {})))
    throw e
  }
}
module.exports = { checkSidecars, publish }
