const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const defaults = require('./video-defaults.json')
const { discard } = require('./render-temp.cjs')

// Native video jobs pass an H.264 elementary stream or packed RGBA pixels.
// Only the 1.8 bridge compatibility path accepts image2pipe.
async function videoEncoder(
  binary,
  output,
  { kind, fps, frames, audio, audioBitrate = 192, segment, format, w, h, encoder, quality = defaults.quality },
) {
  if (!binary || !Number.isFinite(fps) || fps <= 0) throw Error('找不到 FFmpeg 或帧率无效')
  if (
    format &&
    (!Number.isSafeInteger(w) || w <= 0 || !Number.isSafeInteger(h) || h <= 0 || !Number.isFinite(quality))
  )
    throw Error('画面尺寸或画质参数无效')
  const args = ['-hide_banner', '-loglevel', 'error', '-n', '-threads', '2']
  const copy = format === 'h264'
  if (copy) args.push('-fflags', '+genpts', '-framerate', String(fps), '-f', 'h264', '-i', 'pipe:0')
  else if (format === 'rgba' || format === 'rgba64be')
    args.push(
      '-f',
      'rawvideo',
      '-pixel_format',
      format,
      '-video_size',
      w + 'x' + h,
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
    )
  else args.push('-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0')
  let wav
  if (audio) {
    if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isFinite(audio.offset) || audio.offset < 0)
      throw Error('音轨或时长无效')
    if (typeof audio.data !== 'string' || !audio.data.startsWith('data:audio/wav;base64,'))
      throw Error('音轨必须是 WAV')
    const data = Buffer.from(audio.data.slice(audio.data.indexOf(',') + 1), 'base64')
    if (data.toString('ascii', 8, 12) !== 'WAVE') throw Error('无效的 WAV 音轨')
    wav = path.join(os.tmpdir(), 'lilt-' + randomUUID() + '.wav')
    const file = await fs.open(wav, 'wx')
    try {
      await file.writeFile(data)
      await file.close()
    } catch (e) {
      await file.close().catch(() => {})
      await discard(wav).catch(() => {})
      throw e
    }
    args.push(
      '-ss',
      String(audio.offset),
      '-f',
      'wav',
      '-i',
      wav,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-af',
      'apad',
      '-t',
      String(frames / fps),
    )
    args.push(...(kind === 'mp4' ? ['-c:a', 'aac', '-b:a', audioBitrate + 'k'] : ['-c:a', 'pcm_s16le']))
  } else args.push('-an')
  if (copy) {
    // A raw H.264 stream can advertise a rounded microsecond frame delay.
    // Recover the exact project clock instead of accumulating that drift.
    const dt = '(' + fps + '*TB)'
    args.push(
      '-c:v',
      'copy',
      '-bsf:v',
      'setts=ts=round(N/' + dt + '):duration=round((N+1)/' + dt + ')-round(N/' + dt + ')',
    )
  } else if (kind === 'mp4') {
    // Convert the RGB samples as well as tagging the stream. Merely adding
    // the tags leaves the encoder's default matrix in the pixels.
    args.push(
      '-vf',
      'pad=ceil(iw/2)*2:ceil(ih/2)*2,scale=out_color_matrix=bt709:out_range=tv,' +
        'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-color_range',
      'tv',
    )
    if (encoder === 'h264_nvenc') {
      // Preserve low-contrast chroma on the explicit high-depth route.
      // The everyday 8-bit preset and direct WebCodecs path stay unchanged.
      const cq = quality + (format === 'rgba64be' ? 7 : 12)
      args.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(cq), '-b:v', '0')
    } else args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(quality))
    args.push('-pix_fmt', 'yuv420p')
    if (segment) args.push('-bf', '0')
  } else args.push('-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16')
  if (kind === 'mp4' && !segment) args.push('-movflags', '+faststart')
  args.push('-threads', '6', output)
  let child,
    log = '',
    fault
  const cleanup = async () => {
    await discard(wav).catch(() => {})
  }
  try {
    child = spawn(binary, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, shell: false })
  } catch (e) {
    await cleanup()
    throw e
  }
  child.stderr.on('data', (s) => {
    log = (log + String(s)).slice(-1000)
  })
  child.stdin.on('error', (e) => {
    fault = e
  })
  const done = new Promise((resolve) => {
    child.on('error', (e) => {
      fault = e
      resolve(-1)
    })
    child.on('close', resolve)
  }).finally(cleanup)
  return {
    async write(data) {
      if (fault) throw Error(log || fault.message)
      await new Promise((ok, fail) =>
        child.stdin.write(data, (e) => (e ? fail(Error(log || e.message)) : ok())),
      )
    },
    async finish(cancel) {
      if (cancel) child.kill()
      else child.stdin.end()
      const rc = await done
      if (!cancel && rc !== 0) throw Error('视频编码失败：' + (log || fault?.message || rc))
    },
  }
}
module.exports = { videoEncoder }
