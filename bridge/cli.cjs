const { request, start } = require('./client.cjs')
const { readProjectFile } = require('../desktop/project-io.cjs')
const { discard, sweepEmpty } = require('../desktop/render-temp.cjs')
const { checkSidecars, publish } = require('../desktop/sidecar.cjs')
const { createInterface } = require('node:readline')
const fs = require('node:fs/promises'),
  base = require('node:fs'),
  path = require('node:path')
const { randomUUID } = require('node:crypto')
const args = process.argv.slice(2),
  cmd = args[0]
const has = (k) => args.includes('--' + k)
function flag(k) {
  if (!has(k)) return
  const v = args[args.indexOf('--' + k) + 1]
  if (!v || v.startsWith('--')) throw Error('--' + k + ' 后需要参数')
  return v
}
function number(k) {
  const s = flag(k)
  if (s === undefined) return
  const n = Number(s)
  if (!Number.isFinite(n)) throw Error('--' + k + ' 需要数字')
  return n
}
const tuple = (k, n) => {
  const v = flag(k)?.split(',').map(Number)
  if (v && (v.length !== n || !v.every(Number.isFinite)))
    throw Error('--' + k + ' 需要 ' + n + ' 个逗号分隔的数字')
  return v
}
const views = 'action film shot raw sub language'
const videoFlags =
  views +
  ' time frame origin embed audio-bitrate gzip gpu device jobs quality fresh fast silent compact all full-frames current width height fps depth aa pad columns page from to scale format versions source-frames'
const edits = 'action layers agent stack time frame brief full name'
const optionsByCommand = {
  start: '',
  status: '',
  stop: '',
  abort: 'id',
  cache: 'limit after',
  team: '',
  hide: '',
  show: '',
  watch: '',
  swarm: '',
  state: 'detail full layers action from to time frame',
  protocol: '',
  actions: '',
  fonts: '',
  new: 'name width height frames fps pixel loop',
  edit: 'name agent action layer allow baseline tolerance film source',
  query: 'id action time frame layers shot film from to text brief full limit format',
  library:
    'id version expected instance name source kind tags layers no-children lock current separate in-place fit embed file action',
  open: '',
  merge: 'name independent action',
  save: 'gzip action embed',
  frame: views + ' time frame region max layer combined stroke wait part brush glyph preview',
  hit: views + ' time frame x y layer limit wait',
  sheet: 'action time frame layer cell',
  frames: views + ' times from to count sheet cols width layer region max wait part brush glyph preview',
  compare: views + ' time frame times from to count sheet width exclude tolerance wait layer allow region',
  render: videoFlags + ' plan wav',
  mp4: videoFlags + ' plan wav',
  sequence: videoFlags,
  check:
    views +
    ' flat strict files cuts join layers time frame from to montage points at corners page span size limit freeze degrees gap margin contacts flash',
  apply: edits,
  draw: edits,
  cancel: '',
  revert: 'id agent action',
  beats: 'action film offset extend agent',
  subtitle: 'action film lang font agent offset extend',
  srt: 'action film lang shot from to',
  image: 'action name rows cols columns index hold inset order pixel native fit',
  media: 'action layer create frame fps speed offset freeze to hold-last extend agent',
  audio: 'action name offset extend id time frame duration gain track film muted fade-in fade-out replace',
  tile: 'action layer time frame tile name',
  marker: 'action time frame kind text',
  markers: 'action lang',
  expression: 'action name time frame',
  action: 'new still action time frame',
  range: 'action clear from to',
  notes: 'action layers time frame from to status id summary since wait dir',
  note: 'action id done reply from to frame time layer text region',
  resolve: 'id reply action',
  reopen: 'id reply action',
  seek: 'action',
  play: 'action',
  pause: 'action',
  undo: '',
  redo: '',
}
const distance = (a, b) => {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++)
      row.push(Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + Number(a[i - 1] !== b[j - 1])))
    prev = row
  }
  return prev.at(-1)
}
function validateOptions() {
  if (!Object.hasOwn(optionsByCommand, cmd)) throw Error('未知命令 ' + cmd + '，请用 help 查看用法')
  const valid = ('revision document out overwrite ' + optionsByCommand[cmd]).trim().split(/ +/)
  for (const arg of args.slice(1))
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      if (!valid.includes(name)) {
        if (cmd === 'frame' && ['width', 'height', 'widht'].includes(name))
          throw Error(
            'frame 不支持 ' + arg + '，要放大请用 render --width，或 frame --region 指定整幅再加 --max',
          )
        const near = valid.slice().sort((a, b) => distance(a, name) - distance(b, name))[0]
        throw Error(
          cmd +
            ' 不认识参数 ' +
            arg +
            (distance(near, name) <= 3 ? '，是否要用 --' + near + '？' : '，请用 help 查看参数'),
        )
      }
    }
}
const repeated = (key) =>
  args.flatMap((v, i) => {
    if (v !== '--' + key) return []
    const x = args[i + 1]
    if (!x || x.startsWith('--')) throw Error('--' + key + ' 后需要参数')
    return [x]
  })
const split = (list) =>
  list
    .split(',')
    .map((q) => q.trim())
    .map((v) => {
      if (!v) throw Error('逗号之间不能留空')
      return v
    })
function frameOptions() {
  const tick = number('time') ?? number('frame')
  if (tick !== undefined && has('times')) throw Error('不能同时使用 --time 和 --times')
  return {
    times: tick !== undefined ? [tick] : flag('times') ? split(flag('times')).map(Number) : undefined,
    from: number('from'),
    to: number('to'),
    count: number('count'),
    width: number('width'),
    cols: number('cols'),
  }
}
async function reviewInput(file, projectOnly = false) {
  if (!projectOnly && (file === 'current' || file === '当前')) return { kind: 'current' }
  const ext = path.extname(file).toLowerCase()
  if (ext === '.lilt')
    return { kind: 'project', name: path.basename(file), text: (await readProjectFile(file)).text }
  if (!projectOnly && ext === '.png')
    return { kind: 'png', text: 'data:image/png;base64,' + (await fs.readFile(file)).toString('base64') }
  throw Error(projectOnly ? '--files 请指定 .lilt 工程' : '比对输入应为 current、.lilt 或 PNG')
}
function truncate(report) {
  const omitted = {}
  let count = 0
  for (const key of ['issues', 'ignored', 'reviews', 'newlyIgnored'])
    if (report[key]?.length > 200) {
      omitted[key] = report[key].length - 200
      count += omitted[key]
      report[key] = report[key].slice(0, 200)
    }
  if (count) Object.assign(report, { truncated: true, omitted: count, omittedByList: omitted })
  return report
}

const usage = `绘动 Lilt · 本机 AI 画布
  node lilt.cjs start | status | hide | show | watch | stop  后台启动、查看、隐藏、显示、看作画、停止后台
  node lilt.cjs new 新作 [--width 1920 --height 1080 --frames 144 --fps 60 --pixel --loop]  没有工程时先 new 或 open
  node lilt.cjs team | swarm    查看成员和锁 / 显示蜂群总览
  node lilt.cjs apply 画稿.json --agent 发丝 --revision 7 --layers hair,braid [--action 待机]
  node lilt.cjs draw - --agent 光效 [--stack 10]   另一路独立作画；frame --combined 预检合成
  node lilt.cjs state [--detail | --full --layers id --from 0 --to 8] | protocol | actions | check
  node lilt.cjs check --flat [--from 0 --to 60] [--montage 手和线头.png --page 1] [--freeze 8 --margin 36 --gap 2 --degrees 85]
  node lilt.cjs query [overview|timing|camera|timeline|audio|voices|panels|rig|effects|poses|strips|links|media|anchors|protocol|history] [--id 指令名]
  node lilt.cjs query protocol --id cord,perform [--brief | --full]  逐项短说明 | 完整展开；默认精简 JSON Schema
  node lilt.cjs query [drawings|anchors|performance|programs|modules|cords|letters|beats|subtitles|style|grades|checkIgnore] [--id ID] [--layers hand --time 12]
  node lilt.cjs query search --text 右手握拳 | query context --layers 头,眼 --from 12 --to 18 | query impact --id 资产或图层ID
  node lilt.cjs query anchors --layers 图层ID --from 0 --to 60 [--film|--shot 镜头ID] --out 轨迹.tsv
  node lilt.cjs library list|refs|usage|publish|link|shot|open|lock|unlock|update|sync|detach [--id 资产ID] [--instance 引用ID] [--revision n]
  node lilt.cjs revert 提交编号 --revision 版本号   或 revert --agent 名字 --revision 版本号（撤回该成员全部提交）
  node lilt.cjs edit 制作指令.json --revision 版本号 [--action 动作] [--document 工程ID]  可从 - 读单条或数组
  node lilt.cjs edit 改画.json --revision 版本号 --layer 层ID --allow 8,24 [--baseline 旧版.lilt --tolerance 0 --film] 窗外越界整批拒绝
  node lilt.cjs edit 分窗.json --source 原画.lilt --revision 版本号  在 panel 中用 source.file:true 选择这份原稿
  node lilt.cjs frame | render --out 文件 [--film | --shot 镜头ID | --raw]  整片、单镜头或原画
  node lilt.cjs open 工程.lilt | save --out 新工程.lilt [--gzip] [--embed 另存带素材、源资产和镜头的副本]
  node lilt.cjs library publish --kind character --name 角色名 [--layers 身体,服装] [--file 工程.lilt]
  node lilt.cjs render --film --out 全片.mp4 [--fresh --gpu auto|gpu|cpu --fast --jobs 1 --quality 22 --sub zh|en|none --depth 16]  默认复用未改的镜头
  node lilt.cjs render --plan [--film --format mp4|mov --out 重渲.json]  只预估不出片，按镜头列出重绘区间和原因
  视频 --depth 16：浮点合成，16 位 RGBA 输入编码器；MP4 成片仍为 8 位。普通模式也会自动处理薄涂。
  node lilt.cjs render --film --versions --out 输出目录 [--format mp4|mov]  三版视频和两份 SRT
  node lilt.cjs fonts | beats timing.js --revision 版本号 [--film --offset 帧 --extend]
  node lilt.cjs subtitle 中文.srt --lang zh --revision 版本号 [--film] | srt --lang zh --out 中文字幕.srt
  node lilt.cjs merge 另一工程.lilt [--name 行礼 --independent]
  node lilt.cjs notes [--status open|review|done] [--summary] [--id 批注ID] [--dir 批注截图] [--out 批注.json]
  node lilt.cjs notes --since 上次的cursor --wait 30   有新批注或状态变动时立即返回
  node lilt.cjs note --frame 16 --region 295,76,24,22 --layer 头 --text 下巴不对
  node lilt.cjs note --from 12 --to 24 [--frame 16] --region 295,76,24,22 --layer 头 --text 转头时有毛刺
  node lilt.cjs notes [--frame 18 | --from 12 --to 24]  批注含首尾帧，按覆盖或相交查询
  node lilt.cjs resolve 批注ID --reply 已收进一格 | reopen 批注ID  resolve 后进入等你确认
  node lilt.cjs frame --out 画面.png [--time 16.5] [--layer id] [--max 2048] [--region 480,220,200,100]
  node lilt.cjs hit --x 240 --y 120 [--time 18 --film]  从最上层追到分件与笔序
  node lilt.cjs frame --layer id [--part 分件 | --brush 笔序 | --glyph 字序] [--preview only|hide|fade] --out 局部.png
  node lilt.cjs frames --out 取图目录 [--times 0,4,12,18]   默认按变化点批量取帧
  node lilt.cjs apply 画稿.json [--revision n]    一组操作可撤销，- 读取标准输入
  node lilt.cjs draw - [--name 画稿标题] [--revision n]   每行一个 JSON 操作，结束时整批提交
  node lilt.cjs cancel 绘制ID    取消未提交画稿，绘制ID 从 status 的 drawing.strokeId 获取
  node lilt.cjs abort [任务ID]   停止当前导出或检查，保留工程与已完成的分段
  node lilt.cjs check --flat --strict [--montage 局部.png --points 脚,膝 --at 5:150,300:脚 --corners --span 160 --size 320 --limit 36]
  node lilt.cjs check --contacts 规则.json [--film --strict --montage 最险帧.png --out 报告.json]  检查接触、交叠、留白和读数遮挡
  node lilt.cjs check --flat --film [--files S01.lilt,S02.lilt --cuts 切点.png --join 1:球]
  node lilt.cjs frames --sheet 抽帧.png [--times 0,8,16,23 | --from 0 --to 24 --count 4] [--cols 2 --width 1600 --region 60,0,320,340] [--language none|zh|en] [--wait 秒]
  node lilt.cjs check --flash 成片.mp4 [--from 0 --to 60 --strict] --out 报告.json  本机解码，status 查进度
  frame、frames、compare 可用 --wait 0..120，等待不切换工程版本；--language 与 --sub 等价。
  node lilt.cjs compare 旧.lilt current [--times 0,8,15 --sheet 差异.png --exclude x,y,w,h --tolerance 0 --out 报告.json] 可用 PNG
  node lilt.cjs cache [info|clear] [--limit 4096] [--after auto|clear|keep]  查看或清理渲染缓存，设置上限（MiB）和出片后策略
  node lilt.cjs media 视频或PNG序列目录 --layer plate [--create 层名 --fps 序列帧率 --frame 起帧 --offset 源帧 --speed 1 --freeze 源帧 --to 止帧 --hold-last --extend]
  node lilt.cjs image 图.png [--name 图层] [--cols 8 --rows 2 --hold 3 --order row --pixel --fit]
  node lilt.cjs tile --layer 眼 --frame 12 --tile 1 [--name 眼_闭]    图块编号从 0 开始
  node lilt.cjs sheet --layer 眼 --out 整表.png [--cell --frame 12]
  node lilt.cjs action 待机 | action --new 微笑 [--still] | expression 笑 --frame 11
  node lilt.cjs audio 声音.mp3 --track dialogue|sfx|music [--id sound --replace --frame 8 --gain 0.8 --fade-in 3 --fade-out 6 --film]  WAV / MP3 / M4A / FLAC / OGG / AAC / Opus
  node lilt.cjs audio 音乐.wav [--offset 5.5 --extend] | range --from 4 --to 22 | range --clear
  node lilt.cjs marker --frame 12 --kind lyric --text 歌词
  node lilt.cjs markers 时间表.json [--lang ja|zh|both] （也支持 LRC 和 SRT）
  node lilt.cjs sequence --out PNG序列 [--scale 3 --from 0 --to 96 --source-frames]
  node lilt.cjs render --out 片段.mp4 [--scale 3 --fps 24 --audio-bitrate 320k --wav | --silent]
  node lilt.cjs render --out 图.png [--time 8.25 --width 32768 --height 18432 --aa 2 --depth 16]
  node lilt.cjs render --out 精灵.zip [--compact --all --origin 306,326 --pad 2 --page 4096]
  node lilt.cjs render --out 作品.svg | 动画.html | 工程.lilt | 动图.gif | 透明.mov
  node lilt.cjs seek 12.5 | play | pause | undo | redo
时间区间含起帧不含结束帧；默认不覆盖，确认替换已有文件时加 --overwrite。`
async function destination(file, ext = 'partial') {
  if (!file) throw Error('请指定 --out')
  const out = path.resolve(file)
  if (!has('overwrite') && base.existsSync(out)) throw Error('目标已存在，请改名或指定 --overwrite：' + out)
  const tmp = path.join(path.dirname(out), '.lilt-' + randomUUID() + '.' + ext)
  let published = false
  return {
    tmp,
    async finish() {
      if (has('overwrite')) await fs.rename(tmp, out)
      else {
        // Same directory: publish without overwriting or allocating another
        // full-sized movie. Filesystems without hard links still get EXCL.
        try {
          await fs.link(tmp, out)
        } catch (e) {
          if (!['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EXDEV', 'EINVAL', 'UNKNOWN'].includes(e.code)) throw e
          await fs.copyFile(tmp, out, base.constants.COPYFILE_EXCL)
        }
        await discard(tmp).catch((e) => console.error('输出已写入，临时文件仍被占用：' + e.code))
      }
      published = true
    },
    cancel: () => (published ? undefined : discard(tmp)),
  }
}
async function saveBytes(file, data) {
  const d = await destination(file)
  try {
    await fs.writeFile(d.tmp, data, { flag: 'wx' })
    await d.finish()
  } finally {
    await d.cancel()
  }
}
async function stream(msg, out, save) {
  const spec = msg.render,
    kind = spec.kind
  const opts = kind === 'sequence' || kind === 'mp4' || kind === 'mov'
  if (kind === 'sequence') {
    await fs.mkdir(out, { recursive: true })
    await sweepEmpty(out).catch(() => {})
    const start = has('source-frames') ? (spec.from ?? 0) : 0
    if (
      has('source-frames') &&
      (!Number.isInteger(start) ||
        (spec.fps !== undefined && (await request({ ...msg, cmd: 'media', noAudio: true })).fps !== spec.fps))
    )
      throw Error('--source-frames 需要整数起点并保持源帧率')
    let stream,
      part,
      count = 0
    try {
      const done = await request(msg, async (data) => {
        if (!stream) {
          part = await destination(path.join(out, 'frame_' + String(count + start).padStart(6, '0') + '.png'))
          stream = await fs.open(part.tmp, 'wx')
        }
        await stream.writeFile(data)
        if (data.length === 12 && data.toString('ascii', 4, 8) === 'IEND') {
          await stream.close()
          stream = undefined
          await part.finish()
          part = undefined
          count++
        }
      })
      if (stream || count !== done.frames) throw Error('序列未完整写入')
      return done
    } finally {
      await stream?.close().catch(() => {})
      await part?.cancel()
    }
  }
  const d = await destination(out, opts ? kind : 'partial')
  if (spec.wav) await checkSidecars(out)
  if (kind !== 'lilt') await sweepEmpty(path.dirname(d.tmp), out).catch(() => {})
  let handle, encoder
  try {
    if (opts && !spec.assembled) {
      const info = await request({
        cmd: 'media',
        action: msg.action,
        film: msg.film,
        shot: msg.shot,
        raw: msg.raw,
        noAudio: has('silent'),
        revision: msg.revision,
      })
      msg.revision = info.revision
      const fps = spec.fps ?? info.fps,
        from = spec.from ?? 0,
        to = spec.to ?? info.frames
      if (from < 0 || to <= from || to > info.frames || fps <= 0) throw Error('帧率或区间无效')
      const audio = info.audio
      if (audio) audio.offset += from / info.fps
      const bin = (process.env.PATH ?? '')
        .split(path.delimiter)
        .filter((p) => path.isAbsolute(p))
        .map((p) => path.join(p, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))
        .find((f) => base.existsSync(f))
      encoder = await require('../desktop/video.cjs').videoEncoder(bin, d.tmp, {
        kind,
        fps,
        frames: Math.max(1, Math.round(((to - from) * fps) / info.fps)),
        audio,
        audioBitrate: spec.audioBitrate,
      })
    }
    const res = await request(msg, async (b) => {
      if (encoder) return encoder.write(b)
      handle ??= await fs.open(d.tmp, 'wx')
      return handle.writeFile(b)
    })
    if (encoder) {
      await encoder.finish(false)
      encoder = undefined
    } else {
      if (!handle) throw Error('没有收到输出数据')
      await handle.close()
      handle = undefined
    }
    if (spec.wav) {
      if (!res.audio?.data || !res.audio.wave) throw Error('当前绘动未返回编码前 WAV')
      const files = await publish(path.resolve(out), { data: res.audio.data, meta: res.audio.wave }, () =>
        d.finish(),
      )
      delete res.audio.data
      res.audio.wave = { ...res.audio.wave, ...files }
    } else await d.finish()
    if (res.receipt) {
      const { receipt } = res
      delete res.receipt
      // The renderer cannot infer delivery from the last pipe write. A
      // failed rename or a vanished client must retain sealed segments.
      try {
        const done = await request({ cmd: 'cache', payload: { action: 'delivered', receipt } })
        if (done.warning) console.error(done.warning)
      } catch (e) {
        console.error('成片已写出，暂未确认缓存回收：' + e.message)
      }
    }
    if (save && !spec.embed) await request({ cmd: 'saved', revision: res.revision, name: path.resolve(out) })
    return res
  } finally {
    await handle?.close().catch(() => {})
    await encoder?.finish(true).catch(() => {})
    await d.cancel()
  }
}
async function main() {
  if (!cmd || ['help', '--help', '-h'].includes(cmd)) {
    console.log(usage)
    return
  }
  validateOptions()
  const pos = args[1]?.startsWith('--') ? undefined : args[1]
  const out = flag('out') ?? (cmd === 'save' ? pos : undefined)
  const time = number('time') ?? number('frame'),
    layer = flag('layer'),
    action = flag('action')
  const msg = { cmd, revision: number('revision'), action, documentId: flag('document') }
  if (['frame', 'frames', 'hit', 'render', 'mp4', 'sequence', 'check', 'compare'].includes(cmd))
    Object.assign(msg, { film: has('film'), shot: flag('shot'), raw: has('raw') })
  if (['apply', 'draw', 'state', 'notes', 'query', 'check'].includes(cmd))
    msg.layers = flag('layers')
      ?.split(',')
      .map((x) => x.trim())
  if (['apply', 'draw'].includes(cmd))
    Object.assign(msg, {
      agent: flag('agent'),
      stack: number('stack'),
      time,
      brief: has('brief') ? true : has('full') ? false : undefined,
    })
  if (has('sub') && has('language') && flag('sub') !== flag('language'))
    throw Error('--language 和 --sub 取值不一致，请只指定一种字幕语言')
  msg.language = flag('sub') ?? flag('language')
  if (msg.language !== undefined && !['zh', 'en', 'none'].includes(msg.language))
    throw Error('--language / --sub 请选择 none、zh 或 en')
  if (['frame', 'frames', 'compare', 'hit'].includes(cmd)) {
    msg.waitSeconds = number('wait')
    if (msg.waitSeconds !== undefined && (msg.waitSeconds < 0 || msg.waitSeconds > 120))
      throw Error('--wait 范围是 0 到 120 秒')
  }
  if (cmd === 'hit') {
    const x = number('x'),
      y = number('y')
    if (x === undefined || y === undefined) throw Error('请指定画布坐标 --x 和 --y')
    const data = await request({ ...msg, time, payload: { x, y, layer, limit: number('limit') } })
    if (out) await saveBytes(out, JSON.stringify(data, null, 2))
    console.log(JSON.stringify(data))
    return
  }
  if (has('part') || has('brush') || has('glyph') || has('preview')) {
    if (!layer) throw Error('笔画预览需要 --layer 图层')
    msg.ink = {
      layer,
      stroke: number('brush'),
      glyph: number('glyph'),
      part: flag('part'),
      mode: flag('preview') ?? 'only',
    }
  }
  const solo = msg.ink && msg.ink.mode !== 'only' ? undefined : layer
  if (cmd === 'cache') {
    const afterRender = flag('after')
    if (afterRender !== undefined && !['auto', 'keep', 'clear'].includes(afterRender))
      throw Error('--after 请选择 auto、clear 或 keep')
    const result = await request({
      cmd,
      payload: { action: pos ?? 'info', limitMB: number('limit'), afterRender },
    })
    if (afterRender && result.afterRender !== afterRender)
      throw Error('当前会话不支持渲染后策略，请在任务结束后换用 1.11.1 或更新版本')
    console.log(JSON.stringify(result))
    return
  }
  if (cmd === 'new') {
    msg.payload = {
      name: pos ?? flag('name'),
      width: number('width') ?? 1920,
      height: number('height') ?? 1080,
      frames: number('frames') ?? 96,
      fps: number('fps') ?? 24,
      pixel: has('pixel'),
      loop: has('loop'),
    }
    console.log(JSON.stringify(await request(msg)))
    return
  }
  if (cmd === 'compare') {
    if (!pos || !args[2] || args[2].startsWith('--'))
      throw Error('请指定两个输入，例如 compare 旧.lilt current --time 7')
    const inputs = await Promise.all([reviewInput(pos), reviewInput(args[2])])
    const sheet = flag('sheet')
    const exclude = repeated('exclude').map((x) => split(x).map(Number))
    const { png, ...report } = await request({
      ...msg,
      project: JSON.stringify(inputs),
      payload: {
        ...frameOptions(),
        layer,
        allow: tuple('allow', 2),
        region: tuple('region', 4),
        sheet: !!sheet,
        tolerance: number('tolerance'),
        exclude,
      },
    })
    if (sheet && png) {
      await saveBytes(sheet, Buffer.from(png, 'base64'))
      report.sheet = path.resolve(sheet)
    }
    if (out) await saveBytes(out, JSON.stringify(report, null, 2))
    console.log(
      JSON.stringify(
        out
          ? { out: path.resolve(out), sheet: report.sheet, changed: report.changed, maxDelta: report.maxDelta }
          : report,
      ),
    )
    if (report.guard ? report.guard.outside.count : report.changed) process.exitCode = 2
    return
  }
  if (cmd === 'check' && has('flash')) {
    const bad = args.find(
      (s) =>
        s.startsWith('--') && !['--flash', '--out', '--from', '--to', '--overwrite', '--strict'].includes(s),
    )
    if (bad || pos) throw Error('外部视频检查不接受 ' + (bad || pos))
    const report = await request({
      cmd: 'check',
      flash: path.resolve(flag('flash')),
      from: number('from'),
      to: number('to'),
    })
    if (report.decoder !== 'ffmpeg') throw Error('当前绘动未支持外部成片检查，请更新到 1.13.0 或更高版本')
    if (out) await saveBytes(out, JSON.stringify(report, null, 2))
    console.log(
      JSON.stringify(
        out ? { ...report, issues: undefined, reviews: undefined, out: path.resolve(out) } : report,
      ),
    )
    if (report.partial || (has('strict') && report.total > 0)) process.exitCode = 2
    return
  }
  if (cmd === 'check' && has('contacts')) {
    if (
      [
        'flat',
        'files',
        'cuts',
        'points',
        'join',
        'time',
        'frame',
        'from',
        'to',
        'layers',
        'at',
        'corners',
        'gap',
        'margin',
        'freeze',
        'degrees',
        'page',
        'size',
        'limit',
      ].some(has)
    )
      throw Error('接触检查的图层、范围与阈值请写在 --contacts 指定的规则内。')
    const rules = JSON.parse((await fs.readFile(flag('contacts'), 'utf8')).replace(/^\uFEFF/, ''))
    const image = flag('montage')
    const { montage, ...result } = await request({
      ...msg,
      contacts: rules.rules ?? rules,
      payload: { span: number('span'), montage: !!image },
    })
    if (montage && image) {
      await saveBytes(image, Buffer.from(montage, 'base64'))
      result.montage = path.resolve(image)
    }
    if (out) await saveBytes(out, JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
    if (has('strict') && result.total > 0) process.exitCode = 2
    return
  }
  if (
    cmd === 'check' &&
    ['flat', 'montage', 'cuts', 'strict', 'files', 'points', 'at', 'corners', 'join'].some(has)
  ) {
    const file = flag('montage')
    const files = repeated('files').flatMap(split)
    if (files.length) {
      if (msg.shot || msg.raw || msg.action) throw Error('--files 不能与 --shot、--raw 或 --action 一起用')
      msg.film = true
      const inputs = []
      for (const f of files) inputs.push(await reviewInput(f, true))
      msg.project = JSON.stringify(inputs)
    }
    const cutName = has('cuts') ? args[args.indexOf('--cuts') + 1] : undefined
    const cuts = has('cuts')
      ? cutName && !cutName.startsWith('--')
        ? cutName
        : path.join(path.dirname(out || '.'), '切点.png')
      : undefined
    if ((cuts || has('join')) && !msg.film) throw Error('切点检查请指定 --film')
    const at = repeated('at').map((s) => {
      const m = /^(\d+):([^,:]+),([^,:]+)(?::(.+))?$/.exec(s)
      if (!m || ![+m[2], +m[3]].every(Number.isFinite)) throw Error('--at 格式为 帧:x,y[:名字]')
      return { frame: +m[1], x: +m[2], y: +m[3], name: m[4] }
    })
    const { montage, cutsImage, ...report } = await request({
      ...msg,
      flat: true,
      cuts: !!cuts,
      payload: {
        from: time ?? number('from'),
        to: time !== undefined ? time + 1 : number('to'),
        layers: msg.layers,
        montage: !!file,
        points: flag('points') ? split(flag('points')) : undefined,
        at,
        corners: has('corners'),
        join: repeated('join').flatMap(split),
        page: number('page'),
        span: number('span'),
        size: number('size'),
        limit: number('limit'),
        freeze: number('freeze'),
        degrees: number('degrees'),
        gap: number('gap'),
        margin: number('margin'),
      },
    })
    if (montage && file) {
      await saveBytes(file, Buffer.from(montage, 'base64'))
      report.montage = path.resolve(file)
    }
    if (cuts && cutsImage) {
      await saveBytes(cuts, Buffer.from(cutsImage, 'base64'))
      report.cutsImage = path.resolve(cuts)
    }
    const missing = (file && !montage) || (cuts && !cutsImage)
    if (missing && !report.partial) {
      const skip = report.contacts.skipped?.length ? '；未入图：' + report.contacts.skipped.join('、') : ''
      console.error(file && !montage ? '没有可放大的接点，未生成拼图' + skip : '没有切点，未生成切点拼图')
      process.exitCode = 1
    }
    if (out) {
      await saveBytes(out, JSON.stringify(report, null, 2))
      console.log(
        JSON.stringify({
          out: path.resolve(out),
          montage: report.montage,
          cutsImage: report.cutsImage,
          partial: report.partial,
          reason: report.reason,
          from: report.from,
          to: report.to,
          total: report.total,
          counts: report.counts,
          reviewCount: report.reviewCount,
          newlyIgnoredCount: report.newlyIgnoredCount,
          warnings: report.warnings,
        }),
      )
    } else console.log(JSON.stringify(truncate(report)))
    if (report.partial || (has('strict') && report.total > 0)) process.exitCode = 2
    return
  }
  if (cmd === 'fonts') {
    console.log(JSON.stringify(await request(msg), null, 2))
    return
  }
  if (cmd === 'beats' || cmd === 'subtitle') {
    if (!pos) throw Error('请指定逐拍表或字幕文件')
    msg.text = await fs.readFile(pos, 'utf8')
    msg.language = flag('lang') ?? 'zh'
    msg.film = has('film')
    msg.name = flag('font')
    msg.extend = has('extend')
    msg.offset = number('offset')
    msg.agent = flag('agent')
    console.log(JSON.stringify(await request(msg)))
    return
  }
  if (cmd === 'srt') {
    const r = await request({
      ...msg,
      film: has('film'),
      shot: flag('shot'),
      language: flag('lang') ?? 'zh',
      from: number('from'),
      to: number('to'),
    })
    if (!r.cues.length) throw Error('范围内没有字幕')
    if (out) {
      await saveBytes(out, r.srt)
      console.log(JSON.stringify({ path: path.resolve(out), lines: r.cues.length }))
    } else process.stdout.write(r.srt)
    return
  }
  if (cmd === 'frame') Object.assign(msg, { strokeId: flag('stroke'), combined: has('combined') })
  if (cmd === 'library') {
    msg.topic = pos ?? 'list'
    msg.payload = {
      id: flag('id'),
      version: number('version'),
      expected: number('expected'),
      instance: flag('instance'),
      name: flag('name'),
      source: flag('source'),
      kind: flag('kind'),
      tags: flag('tags')?.split(','),
      layers: flag('layers')
        ?.split(',')
        .map((v) => v.trim()),
      children: !has('no-children'),
      locked: has('lock'),
      all: has('current') ? false : undefined,
      separate: has('separate') ? true : has('in-place') ? false : undefined,
      fit: has('fit'),
      embed: has('embed'),
    }
    if (has('file')) {
      if (pos !== 'publish') throw Error('--file 只用于发布工程')
      msg.project = (await readProjectFile(flag('file'))).text
    }
    const r = JSON.stringify(await request(msg), null, 2)
    if (out) await saveBytes(out, r)
    else console.log(r)
    return
  }
  if (cmd === 'revert') {
    console.log(JSON.stringify(await request({ ...msg, id: pos ?? flag('id'), agent: flag('agent') })))
    return
  }
  if (cmd === 'media') {
    if (!pos || !layer)
      throw Error('请指定视频文件或 PNG 序列目录，并用 --layer 指定图层 ID，新建可加 --create 层名')
    const command = {
      op: 'media',
      layer,
      create: flag('create'),
      file: path.resolve(pos),
      start: time,
      fps: number('fps'),
      speed: number('speed'),
      offset: number('offset'),
      freeze: number('freeze'),
      to: number('to'),
      holdLast: has('hold-last') || undefined,
      extend: has('extend'),
    }
    const data = await request({
      ...msg,
      cmd: 'edit',
      name: '导入素材片段',
      agent: flag('agent'),
      payload: [command],
    })
    if (out) await saveBytes(out, JSON.stringify(data, null, 2))
    console.log(JSON.stringify(data))
    return
  }
  if (cmd === 'edit' || cmd === 'query') {
    const format =
      cmd === 'query'
        ? (flag('format') ?? (out && path.extname(out).toLowerCase() === '.tsv' ? 'tsv' : undefined))
        : undefined
    if (format && out && path.extname(out).toLowerCase() === '.tsv' && format !== 'tsv')
      throw Error('TSV 文件需要 tsv 格式')
    if (cmd === 'query')
      msg.payload = {
        topic: pos ?? 'overview',
        format,
        film: has('film') || undefined,
        brief: has('brief'),
        id: flag('id'),
        text: flag('text'),
        layers: msg.layers,
        action,
        time,
        shot: flag('shot'),
        limit: number('limit'),
        from: number('from'),
        to: number('to'),
        full: has('full'),
      }
    else {
      if (!pos) throw Error('请指定制作指令文件或 -')
      let text = ''
      if (pos === '-') {
        process.stdin.setEncoding('utf8')
        for await (const chunk of process.stdin) text += chunk
      } else text = await fs.readFile(pos, 'utf8')
      const data = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (data?.commands && data?.operations) throw Error('请分开提交画稿和制作指令')
      msg.payload = data?.commands ?? data
      if (has('source')) {
        if (has('baseline') || has('allow') || data?.guard) throw Error('引入窗口原稿与返修范围保护请分开提交')
        if (
          ![msg.payload]
            .flat()
            .some((c) => c.op === 'panel' && (c.source?.file === true || c.back?.file === true))
        )
          throw Error('--source 需要 panel 指令的 source.file:true 或 back.file:true')
        msg.project = (await readProjectFile(flag('source'))).text
      }
      if (['allow', 'layer', 'baseline', 'tolerance', 'film'].some(has)) {
        const range = tuple('allow', 2)
        if (!range || !layer) throw Error('返修保护需要 --layer 图层 --allow 起帧,结束帧')
        const baseline = flag('baseline') ?? 'current'
        const file = !['current', 'previous'].includes(baseline)
        if (file) msg.project = JSON.stringify([await reviewInput(baseline, true)])
        msg.guard = {
          layer,
          from: range[0],
          to: range[1],
          film: has('film'),
          tolerance: number('tolerance'),
          baseline: file ? 'file' : baseline,
        }
      } else if (data?.guard) msg.guard = data.guard
      msg.name = flag('name') ?? (typeof data.title === 'string' ? data.title : undefined)
      msg.agent = flag('agent')
    }
    const result = await request(msg)
    if (format === 'tsv') {
      if (typeof result.data !== 'string' || !result.data.startsWith('F\t'))
        throw Error('当前绘动未提供 TSV，请检查实际运行版本')
      if (out) {
        await saveBytes(out, result.data)
        console.log(
          JSON.stringify({
            out: path.resolve(out),
            documentId: result.documentId,
            revision: result.revision,
            frames: result.data.split('\n').length - 2,
          }),
        )
      } else process.stdout.write(result.data)
      return
    }
    const protocol = cmd === 'query' && pos === 'protocol'
    const data =
      protocol && has('brief') && typeof result.data === 'string'
        ? result.data
        : JSON.stringify(result, null, protocol && !has('full') ? 0 : 2)
    if (out) await saveBytes(out, data)
    else console.log(data)
    return
  }
  if (cmd === 'start') {
    console.log(JSON.stringify(await start()))
    return
  }
  if (cmd === 'cancel') {
    if (!pos) throw Error('请用 status 核对并提供要取消的绘制 ID')
    console.log(JSON.stringify(await request({ cmd: 'draw', phase: 'cancel', strokeId: pos })))
    return
  }
  if (cmd === 'draw') {
    if (!pos) throw Error('请提供 JSONL 文件或 - 读取标准输入')
    const input = pos === '-' ? process.stdin : base.createReadStream(pos)
    const source = createInterface({ input, crlfDelay: Infinity })
    let strokeId,
      line = 0
    try {
      for await (const raw of source) {
        line++
        if (!raw.trim()) continue
        let op
        try {
          op = JSON.parse(raw.trim())
        } catch {
          throw Error('画稿第 ' + line + ' 行不是合法 JSON')
        }
        if (!strokeId) {
          const begun = await request({ ...msg, phase: 'begin', name: flag('name') })
          strokeId = begun.strokeId
        }
        await request({ cmd, phase: 'append', strokeId, plan: { operations: [op] } })
      }
      if (!strokeId) throw Error('画稿为空')
      const result = await request({ cmd, phase: 'commit', strokeId, brief: msg.brief })
      console.log(JSON.stringify(result))
    } catch (e) {
      if (strokeId) await request({ cmd, phase: 'cancel', strokeId }).catch(() => {})
      throw e
    } finally {
      source.close()
      if (input !== process.stdin) input.destroy()
    }
    return
  }
  if (cmd === 'frames') {
    if (has('sheet')) {
      if (has('max')) throw Error('拼图用 --width 指定总宽度；单帧预览用 --max')
      const file = flag('sheet')
      const { png, ...layout } = await request({
        ...msg,
        payload: { ...frameOptions(), layer: solo, region: tuple('region', 4), ink: msg.ink },
      })
      await saveBytes(file, Buffer.from(png, 'base64'))
      if (!out) {
        console.log(JSON.stringify({ file: path.resolve(file), ...layout }))
        return
      }
      msg.revision = layout.revision
      msg.documentId = layout.documentId
      msg.times = layout.times
    }
    if (!out) throw Error('请指定 --out 取图目录或 --sheet 拼图.png')
    if (!has('sheet') && (has('cols') || has('width'))) throw Error('--cols 和 --width 需要搭配 --sheet')
    if (!has('sheet') && ['from', 'to', 'count'].some(has))
      throw Error('范围抽帧请指定 --sheet，或用 --times 列出帧号')
    const info = await request({ ...msg, cmd: 'media', noAudio: true })
    msg.documentId ??= info.documentId
    const composed = !!(msg.film || msg.shot || info.composited)
    const scene =
      composed || has('times')
        ? info
        : await request({ ...msg, cmd: 'state', detail: true, revision: info.revision })
    const times = new Set([0])
    let interpolate = composed
    for (const l of scene.layers ?? []) {
      for (const cell of l.cells) times.add(cell.t)
      if (l.cells.length > 1 && l.morph && l.morph !== 'hold') interpolate = true
      for (const source of [l, ...l.pins])
        for (const track of Object.values(source)) {
          if (!Array.isArray(track?.keys)) continue
          for (const k of track.keys) {
            times.add(k.t)
            if (k.ease !== 'hold' && track.keys.length > 1) interpolate = true
          }
        }
    }
    const list =
      msg.times ??
      (has('times')
        ? split(flag('times')).map(Number)
        : interpolate
          ? Array.from({ length: scene.frames }, (_, i) => i)
          : [...times].filter((t) => t < scene.frames).sort((a, b) => a - b))
    if (list.some((t) => !Number.isFinite(t) || t < 0 || t >= scene.frames)) throw Error('取图时间超出动作长度')
    await fs.mkdir(out, { recursive: true })
    const results = []
    const region = tuple('region', 4),
      max = number('max')
    for (const t of list) {
      const pic = await request({
        ...msg,
        cmd: 'frame',
        revision: scene.revision,
        action,
        layer: solo,
        time: t,
        region,
        max,
      })
      const name = 'frame_' + String(t).padStart(6, '0') + '.png'
      const bytes = Buffer.from(pic.png, 'base64'),
        dst = path.join(out, name)
      if (has('overwrite')) await saveBytes(dst, bytes)
      else await fs.writeFile(dst, bytes, { flag: 'wx' })
      results.push({ frame: t, file: name })
    }
    console.log(
      JSON.stringify({
        documentId: msg.documentId,
        revision: scene.revision,
        directory: path.resolve(out),
        frames: results,
      }),
    )
    return
  }
  if (['render', 'sequence', 'save', 'mp4'].includes(cmd)) {
    if (!out && !has('plan')) throw Error('请指定 --out 输出路径')
    const suffix = out ? path.extname(out).toLowerCase().slice(1) : ''
    const ext = has('versions') || has('plan') ? (flag('format') ?? (suffix === 'mov' ? 'mov' : 'mp4')) : suffix
    const format = flag('format')
    const kind =
      cmd === 'sequence' || ['sequence', 'png-sequence'].includes(format)
        ? 'sequence'
        : ext === 'zip'
          ? 'game'
          : ext
    if (!['png', 'svg', 'game', 'gif', 'lilt', 'html', 'mp4', 'mov', 'sequence'].includes(kind))
      throw Error('支持 .png .svg .gif .zip .lilt .html .mp4 .mov 或 sequence')
    if (has('source-frames') && kind !== 'sequence') throw Error('--source-frames 只用于序列')
    if (has('fast') && kind !== 'mp4') throw Error('--fast 只用于 MP4')
    if (cmd === 'save' && kind !== 'lilt') throw Error('save 的目标必须为 .lilt')
    msg.cmd = 'render'
    msg.render = { kind, time, origin: tuple('origin', 2), embed: has('embed') }
    if (has('wav')) {
      if (!['mp4', 'mov'].includes(kind) || has('silent') || has('plan'))
        throw Error('--wav 仅用于有声 MP4 / MOV 导出')
      msg.render.wav = true
    }
    const rate = flag('audio-bitrate')
    if (rate !== undefined) {
      const kbps = Number(rate.replace(/k$/i, ''))
      if (kind !== 'mp4' || !/^\d+k?$/i.test(rate) || kbps < 32 || kbps > 320)
        throw Error('--audio-bitrate 仅适用于 MP4，范围 32k～320k')
      msg.render.audioBitrate = kbps
    }
    if (has('gzip')) {
      if (kind !== 'lilt') throw Error('--gzip 仅用于 .lilt 工程')
      msg.render.gzip = true
    }
    if (['mp4', 'mov'].includes(kind)) {
      msg.render.mode = flag('gpu') ?? flag('device')
      msg.render.jobs = number('jobs')
      msg.render.quality = number('quality')
      msg.render.assembled = true
      msg.render.fresh = has('fresh')
      msg.render.fast = has('fast')
      msg.render.silent = has('silent')
    }
    msg.render.language = msg.language
    if (has('compact') || has('all')) msg.render.compact = true
    if (has('full-frames')) msg.render.compact = false
    if (has('all')) msg.render.all = true
    if (has('current')) msg.render.all = false
    for (const name of [
      'width',
      'height',
      'fps',
      'depth',
      'aa',
      'pad',
      'columns',
      'page',
      'from',
      'to',
      'scale',
    ])
      if (has(name)) msg.render[name] = number(name)
    if (has('plan')) {
      if (has('versions') || !['mp4', 'mov'].includes(kind) || !['', 'mp4', 'mov', 'json'].includes(suffix))
        throw Error('预估请指定单版 MP4 / MOV，可用 --out 报告.json')
      msg.render.plan = true
      const plan = await request(msg)
      if (suffix === 'json') await saveBytes(out, JSON.stringify(plan, null, 2))
      console.log(JSON.stringify(plan))
      return
    }
    if (has('versions')) {
      if (cmd === 'save' || !['mp4', 'mov'].includes(kind) || msg.language !== undefined)
        throw Error('多版输出请用 render --versions --out 新目录 [--format mp4|mov]')
      const info = await request({ cmd: 'status' })
      msg.revision ??= info.revision
      msg.documentId ??= info.documentId
      const subs = {}
      for (const language of ['zh', 'en']) {
        const r = await request({ ...msg, cmd: 'srt', language, from: msg.render.from, to: msg.render.to })
        if (!r.cues.length) throw Error('当前范围缺少 ' + language + ' 字幕')
        subs[language] = r.srt
      }
      await fs.mkdir(out, { recursive: true })
      if (!has('overwrite') && (await fs.readdir(out)).length)
        throw Error('多版输出请选择空目录，避免覆盖其它文件')
      for (const [lang, srt] of Object.entries(subs)) await saveBytes(path.join(out, lang + '.srt'), srt)
      const outputs = []
      for (const language of ['zh', 'en', 'none']) {
        const file = path.join(out, language + '.' + kind)
        const r = await stream({ ...msg, language, render: { ...msg.render, language } }, file, false)
        outputs.push({ language, file, ...r })
      }
      console.log(JSON.stringify({ directory: path.resolve(out), outputs }))
      return
    }
    const result = await stream(msg, out, cmd === 'save')
    console.log(JSON.stringify({ file: path.resolve(out), ...result }))
    return
  }
  if (cmd === 'frame' || cmd === 'sheet') {
    if (!out) throw Error('请指定 --out 文件.png')
    Object.assign(msg, {
      time,
      layer: solo,
      region: tuple('region', 4),
      max: number('max'),
      full: !has('cell'),
    })
  } else if (cmd === 'apply' || cmd === 'open' || cmd === 'merge') {
    if (!pos) throw Error('请指定文件')
    let text = ''
    if (pos === '-') {
      process.stdin.setEncoding('utf8')
      for await (const c of process.stdin) text += c
    } else text = cmd === 'apply' ? await fs.readFile(pos, 'utf8') : (await readProjectFile(pos)).text
    text = text.replace(/^\uFEFF/, '')
    if (cmd === 'open' || cmd === 'merge') {
      msg.project = text
      msg.name = flag('name')
      msg.payload = !has('independent')
    } else msg.plan = JSON.parse(text)
  } else if (cmd === 'image' || cmd === 'audio') {
    if (!pos) throw Error('请指定文件')
    const ext = path.extname(pos).toLowerCase().slice(1)
    if (cmd === 'image' && !['png', 'jpg', 'jpeg', 'webp', 'avif'].includes(ext))
      throw Error(
        '图片仅接受 PNG、JPEG、WebP、AVIF；视频或 PNG 序列目录请用 media 路径 --layer ID --create 层名',
      )
    if (cmd === 'audio' && !['wav', 'mp3', 'm4a', 'flac', 'ogg', 'opus', 'aac'].includes(ext))
      throw Error('请选择 WAV、MP3、M4A、FLAC、OGG、Opus 或 AAC 文件')
    msg.name = flag('name') || (cmd === 'image' ? path.parse(pos).name : path.basename(pos))
    if (cmd === 'audio' && ext !== 'wav') msg.mediaPath = path.resolve(pos)
    else
      msg.src =
        'data:' +
        (cmd === 'audio' ? 'audio/wav' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext)) +
        ';base64,' +
        (await fs.readFile(pos)).toString('base64')
    if (cmd === 'image') {
      msg.sheet = {
        cols: number('cols') ?? number('columns'),
        rows: number('rows'),
        index: number('index'),
        hold: number('hold'),
        inset: number('inset'),
        order: flag('order'),
      }
      msg.pixel = has('pixel')
      msg.fit = has('native') ? false : has('fit') ? true : undefined
    } else {
      msg.offset = number('offset')
      msg.extend = has('extend')
      if (has('replace') && (!has('id') || !has('track'))) throw Error('换录请用 --track 和 --id 选择现有片段')
      if (has('track'))
        msg.mix = {
          id: flag('id'),
          replace: has('replace'),
          lane: flag('track'),
          film: has('film'),
          start: time ?? (has('replace') ? undefined : 0),
          offset: msg.offset,
          duration: number('duration'),
          gain: number('gain'),
          fadeIn: number('fade-in'),
          fadeOut: number('fade-out'),
          muted: has('muted') ? true : has('replace') ? undefined : false,
          extend: msg.extend,
        }
    }
  } else if (['tile', 'marker', 'expression'].includes(cmd)) {
    if (time === undefined) throw Error('请指定 --frame')
    const block = flag('tile') ?? pos
    const op =
      cmd === 'tile'
        ? {
            op: 'tile',
            layer,
            frame: time,
            tile: /^\d+$/.test(block) ? Number(block) : block,
            name: flag('name'),
          }
        : cmd === 'marker'
          ? { op: 'marker', kind: flag('kind') ?? 'beat', frame: time, text: flag('text') ?? '落点' }
          : { op: 'expression', frame: time, name: pos ?? flag('name') }
    msg.cmd = 'apply'
    msg.plan = { title: cmd, operations: [op] }
  } else if (cmd === 'markers') {
    if (!pos) throw Error('请选择歌词或时间表文件')
    msg.text = await fs.readFile(pos, 'utf8')
    msg.payload = flag('lang')
  } else if (cmd === 'action') {
    msg.action = pos ?? action
    msg.name = flag('new')
    msg.still = has('still')
    msg.time = time
  } else if (cmd === 'range') {
    if (!has('clear')) msg.payload = [number('from'), number('to')]
  } else if (cmd === 'notes') {
    Object.assign(msg, { time, from: number('from'), to: number('to') })
    msg.status = flag('status')
    msg.id = flag('id')
    msg.noImages = has('summary')
    msg.since = flag('since')
    msg.waitSeconds = number('wait')
    if (msg.status && !['open', 'review', 'done'].includes(msg.status))
      throw Error('批注状态只支持 open、review 或 done')
  } else if (cmd === 'resolve' || cmd === 'reopen' || (cmd === 'note' && has('done'))) {
    if (cmd === 'note') msg.cmd = 'resolve'
    msg.id = pos ?? flag('id')
    msg.reply = flag('reply')
  } else if (cmd === 'note') {
    const [x, y, w, h] = tuple('region', 4) ?? []
    Object.assign(msg, {
      time,
      from: number('from'),
      to: number('to'),
      layer,
      text: flag('text'),
      rect: { x, y, w, h },
    })
  } else if (cmd === 'abort') msg.id = pos ?? flag('id')
  else if (cmd === 'seek') msg.time = Number(pos)
  else if (cmd === 'state')
    Object.assign(msg, {
      full: has('full'),
      detail: has('detail'),
      from: number('from'),
      to: number('to'),
      time,
    })
  else if (
    ![
      'protocol',
      'actions',
      'check',
      'play',
      'pause',
      'undo',
      'redo',
      'status',
      'show',
      'hide',
      'watch',
      'team',
      'swarm',
      'stop',
    ].includes(cmd)
  )
    throw Error(usage)
  const res = await request(msg)
  if (cmd === 'notes' && flag('dir')) {
    const folder = path.resolve(flag('dir'))
    await fs.mkdir(folder, { recursive: true })
    for (const n of res.notes)
      for (const k of ['before', 'current', 'after'])
        if (n[k]) {
          const dst = path.join(folder, n.id.replace(/[^a-z0-9_-]/gi, '_') + '-' + k + '.png')
          await saveBytes(dst, Buffer.from(n[k].split(',')[1], 'base64'))
          n[k] = dst
        }
  }
  const data =
    cmd === 'frame' || cmd === 'sheet'
      ? Buffer.from(res.png, 'base64')
      : typeof res === 'string'
        ? res
        : JSON.stringify(res, null, 2)
  if (out) {
    await saveBytes(out, data)
    console.log(
      JSON.stringify({
        file: path.resolve(out),
        documentId: res.documentId,
        revision: res.revision,
        time: res.time,
        width: res.width,
        height: res.height,
        sourceWidth: res.sourceWidth,
        sourceHeight: res.sourceHeight,
        scale: res.scale,
        scaleY: res.scaleY,
        resized: res.resized,
        warning: res.warning,
      }),
    )
  } else console.log(data)
}
main().catch((e) => {
  console.error(e.details ? JSON.stringify({ ...e.details, error: e.message }) : e.message)
  process.exitCode = 1
})
