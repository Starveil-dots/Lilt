const path = require('node:path')
const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { ffmpeg, ffprobe } = require('./assist.cjs')
const { setImmediate: yieldLoop } = require('node:timers/promises')

const videoExtensions = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi'])
const soundExtensions = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aac'])
const input = (file) => [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,wav,flac,ogg,mp3,aac',
  '-i',
  file,
]
function local(file, types) {
  if (
    typeof file !== 'string' ||
    !path.isAbsolute(file) ||
    /^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(file) ||
    file.includes('\0') ||
    (process.platform === 'win32' && !/^[a-z]:[\\/][^:]+$/i.test(file))
  )
    throw Error('请选择本机文件的绝对路径')
  const resolved = path.resolve(file)
  if (types && !types.has(path.extname(resolved).toLowerCase()))
    throw Error('不支持的素材类型：' + path.basename(file))
  return resolved
}
async function regular(file) {
  const s = await fs.stat(file, { bigint: true }).catch((e) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw Error('找不到素材：' + file)
    throw e
  })
  if (!s.isFile() || !s.size) throw Error('请选择非空的本机素材文件：' + file)
  return s
}
function tool(exe, name) {
  if (!exe)
    throw Error(
      '未找到 ' + name + '。请将 FFmpeg 的 bin 目录加入 PATH 后重开绘动，或先转换为 PCM WAV / PNG 序列。',
    )
  return exe
}
function launch(exe, args) {
  const child = spawn(exe, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stderr.on('data', (b) => {
    log = (log + String(b)).slice(-900)
  })
  const closed = new Promise((resolve) => {
    child.once('error', (e) => resolve(e))
    child.once('close', (code) =>
      resolve(code === 0 ? null : Error('媒体解码失败：' + (log.trim() || 'FFmpeg 退出 ' + code))),
    )
  })
  return { child, closed }
}
async function collect(exe, args, limit) {
  const job = launch(exe, args)
  try {
    const parts = []
    let size = 0
    for await (const b of job.child.stdout) {
      size += b.length
      if (size > limit) throw Error('单段素材超出内存传输范围，请先分段')
      parts.push(b)
    }
    const error = await job.closed
    if (error) throw error
    return Buffer.concat(parts, size)
  } finally {
    if (job.child.exitCode == null) job.child.kill()
  }
}
function rate(v) {
  const [a, b] = String(v ?? '')
    .split('/')
    .map(Number)
  return a > 0 && b > 0 ? a / b : 0
}
async function probeVideo(inputPath) {
  const file = local(inputPath, videoExtensions)
  const stat = await regular(file)
  const meta = await collect(
    tool(ffprobe, 'ffprobe'),
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,codec_name,pix_fmt,nb_frames,avg_frame_rate,r_frame_rate,duration:stream_side_data=rotation:format=duration',
      '-of',
      'json',
      ...input(file),
    ],
    1024 * 1024,
  )
  const parsed = JSON.parse(meta.toString())
  const v = parsed.streams?.[0]
  if (!v?.width || !v.height) throw Error('没有可用视频轨：' + path.basename(file))
  const average = rate(v.avg_frame_rate),
    nominal = rate(v.r_frame_rate)
  if (average > 0 && nominal > 0 && Math.abs(average / nominal - 1) > 0.003)
    throw Error('检测到可变帧率，请先转为恒帧率或导入 PNG 序列')
  const fps = nominal || average
  const frames =
    Number(v.nb_frames) || Math.round((Number(v.duration) || Number(parsed.format?.duration)) * fps)
  if (!Number.isFinite(fps) || fps <= 0 || fps > 1000 || !Number.isSafeInteger(frames) || frames < 1)
    throw Error('无法确定视频时长或帧率')
  const swap = v.side_data_list?.some((s) => Math.abs(s.rotation) % 180 === 90)
  return {
    file,
    width: swap ? v.height : v.width,
    height: swap ? v.width : v.height,
    frames,
    exact: !!Number(v.nb_frames),
    fps,
    pixelFormat: v.pix_fmt,
    codec: v.codec_name,
    stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
  }
}
async function audioWave(inputPath) {
  const file = local(inputPath, soundExtensions)
  const stat = await regular(file)
  const max = 320 * 1024 * 1024
  if (/\.wav$/i.test(file)) {
    if (stat.size > BigInt(max)) throw Error('WAV 过长，请先分段导入')
    const wav = await fs.readFile(file)
    if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE')
      throw Error('文件不是 WAV')
    return { text: 'data:audio/wav;base64,' + wav.toString('base64') }
  }
  // Decode from the seekable file (not stdin) so the decoder sees the
  // encoder delay and gapless padding. The project still owns ordinary PCM.
  const wav = await collect(
    tool(ffmpeg, 'ffmpeg'),
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      ...input(file),
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-ar',
      '48000',
      '-c:a',
      'pcm_s16le',
      '-fflags',
      '+bitexact',
      '-f',
      'wav',
      'pipe:1',
    ],
    max,
  )
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE')
    throw Error('音频解码为空或无效')
  wav.writeUInt32LE(wav.length - 8, 4)
  for (let i = 12; i + 8 < wav.length; ) {
    const n = wav.readUInt32LE(i + 4)
    if (wav.toString('ascii', i, i + 4) === 'data') {
      wav.writeUInt32LE(wav.length - i - 8, i + 4)
      return { text: 'data:audio/wav;base64,' + wav.toString('base64') }
    }
    i += 8 + n + (n & 1)
  }
  throw Error('WAV 缺少音频数据')
}

function decoder(args, threads = 4) {
  return launch(tool(ffmpeg, 'ffmpeg'), [
    '-nostdin',
    '-v',
    'error',
    '-xerror',
    '-threads',
    String(threads),
    ...args,
  ])
}
class MediaSession {
  constructor(progress) {
    this.progress = progress
  }
  stop(id) {
    const job = this.flash
    if (job && (!id || job.id === id)) {
      job.stop = true
      job.child?.kill()
    }
  }
  async scan({ id, file, from = 0, to }) {
    if (this.flash) throw Error('已有外部视频检查')
    const job = (this.flash = { id, stop: false })
    const start = performance.now()
    try {
      const video = await probeVideo(file)
      if (
        !Number.isSafeInteger(from) ||
        from < 0 ||
        from >= video.frames ||
        (to !== undefined && (!Number.isSafeInteger(to) || to <= from || to > video.frames))
      )
        throw Error('视频检查区间超界，请用 [起帧,止帧)')
      const modulePath = require.resolve(
        require('electron').app?.isPackaged ? './flash.cjs' : '../generated/flash.cjs',
      )
      const { flashSize, flashSeries } = require(modulePath)
      const [w, h] = flashSize(video.width, video.height),
        size = w * h * 4
      const goal = (to ?? video.frames) - from
      const cores = require('node:os').availableParallelism()
      const threads = Math.max(
        2,
        Math.min(20, Math.floor((cores * 5) / 8), Math.floor(48e6 / (video.width * video.height))),
      )
      const filters = Math.max(1, Math.min(5, Math.floor(cores / 6)))
      const split = (job.split =
        cores >= 6 && goal >= 480
          ? require('./flash-lanes.cjs').parallelScan(modulePath, w, h, video.fps)
          : undefined)
      const series = split ?? flashSeries(w, h, video.fps)
      let count = 0,
        used = 0,
        tick = 0
      const progress = () => this.progress(id, count, Math.max(goal, count))
      progress()
      if (!job.stop) {
        const { child, closed } = decoder(
          [
            '-filter_threads',
            String(filters),
            ...input(video.file),
            '-an',
            '-sn',
            '-dn',
            '-map',
            '0:v:0',
            '-vf',
            (from ? 'trim=start_frame=' + from + ',' : '') + 'scale=' + w + ':' + h + ':flags=area',
            ...(to !== undefined ? ['-frames:v', String(goal)] : []),
            '-fps_mode',
            'passthrough',
            '-pix_fmt',
            'rgba',
            '-threads',
            '1',
            '-f',
            'rawvideo',
            'pipe:1',
          ],
          threads,
        )
        job.child = child
        // Two alternating rasters keep the previous frame intact for the
        // block monitor. Never move decoded video over the UI/CLI bridge.
        const raster = split ? [] : [new Uint8ClampedArray(size), new Uint8ClampedArray(size)]
        try {
          for await (const chunk of child.stdout) {
            if (job.stop) break
            for (let pos = 0; pos < chunk.length; ) {
              const n = Math.min(size - used, chunk.length - pos)
              const frame = split ? split.buffer() : raster[count % 2]
              frame.set(chunk.subarray(pos, pos + n), used)
              pos += n
              used += n
              if (used === size) {
                if (split) {
                  const writing = split.commit(from + count)
                  if (writing) await writing
                } else series.push(frame, from + count)
                used = 0
                count++
                if (performance.now() - tick > 100) {
                  progress()
                  tick = performance.now()
                  await yieldLoop()
                }
              }
            }
          }
        } catch (e) {
          if (!job.stop) {
            if (child.exitCode === null) child.kill()
            await closed
            throw e
          }
        }
        const error = await closed
        if (!job.stop && error) throw error
      }
      if (!job.stop && (used || !count || ((to !== undefined || video.exact) && count !== goal)))
        throw Error('解码帧数不完整：' + count + ' / ' + goal)
      progress()
      return {
        ...(await series.report()),
        width: video.width,
        height: video.height,
        decoder: 'ffmpeg',
        fps: video.fps,
        frames: count,
        from,
        to: from + count,
        partial: job.stop,
        seconds: (performance.now() - start) / 1000,
      }
    } finally {
      if (job.child?.exitCode === null) job.child.kill()
      await job.split?.close()
      this.flash = undefined
    }
  }
  async call(op, args) {
    if (op === 'audio') return audioWave(args.file)
    if (op === 'flash') return this.scan(args)
    if (op === 'abortFlash') return this.stop(args.id)
    throw Error('未知媒体操作')
  }
}
module.exports = { MediaSession, probeVideo, audioWave, local, regular, decoder, input, tool, videoExtensions }
