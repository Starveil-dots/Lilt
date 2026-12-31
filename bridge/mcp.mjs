import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import client from './client.cjs'
import { randomUUID } from 'node:crypto'

const peer = randomUUID()
let seen, readBase
// Establish a base per stdio client even when an older caller sends a blind
// first edit. Do not launch an editor during MCP discovery.
const initial = client.request({ cmd: 'status' }).then(
  (s) => (s.documentId ? { revision: s.revision, documentId: s.documentId } : undefined),
  () => undefined,
)
const assignments = {
  agent: z.string().trim().min(1).max(64).optional().describe('蜂群内唯一的成员名称'),
  layers: z.array(z.string()).optional().describe('预占并限定可写的已有图层 ID；未指定则落笔时自动锁定'),
  action: z.string().optional(),
  time: z.number().nonnegative().optional(),
  stack: z.number().int().optional().describe('新图层顺序，负数置于原图下方，越大越靠上'),
  revision: z.number().int().nonnegative().optional(),
  documentId: z.string().optional(),
  brief: z.boolean().optional(),
}

const server = new McpServer(
  { name: 'lilt-studio', version: '1.13.0' },
  {
    instructions:
      '绘动：直接用 lilt_notes 读批注，不查草稿。lilt_session start 后台复用；documentOpen 为 false 时先 lilt_new 或打开工程。team 查看分工。蜂群成员先读 lilt_state，再带不同 agent 名、documentId、revision 和图层 ID 调用 lilt_draw 或 lilt_apply。冲突后重读。动画制作先用 lilt_query 的 search / context / impact 只取必要范围；用 lilt_query({topic:"protocol",id:"program",brief:true}) 查参数，再用 lilt_edit 改演出或分镜。lilt_flat_check 检查平涂和手部。lilt_resolve 只提交待确认，history 配合 lilt_revert 撤回一笔。用户想看时才用 watch 或 swarm。',
  },
)
const invoke = async (request) => {
  try {
    if (request.cmd === 'apply' && request.revision === undefined) {
      // A host can multiplex several agents on one stdio connection. A
      // sibling's write is not evidence that this agent saw the new layer.
      const base = request.agent ? readBase : (seen ?? (await initial))
      request.revision = base?.revision
      request.documentId ??= base?.documentId
    }
    const result = request.cmd === 'start' ? await client.start() : await client.request({ ...request, peer })
    if (request.cmd === 'state') readBase = { documentId: result.documentId, revision: result.revision }
    if (
      result.documentId &&
      (['start', 'state', 'apply', 'action', 'query', 'edit', 'library', 'revert'].includes(request.cmd) ||
        (request.cmd === 'draw' && request.phase === 'commit'))
    )
      seen = { revision: result.revision, documentId: result.documentId }
    if (request.cmd === 'notes') {
      const { notes, ...summary } = result
      const content = [{ type: 'text', text: JSON.stringify({ ...summary, count: notes.length }) }]
      for (const n of notes) {
        const { before, after, current, ...meta } = n
        const frames = new Map()
        if (before) frames.set(before, '批注时')
        if (after && after !== before) frames.set(after, meta.status === 'review' ? '提交确认时' : '确认已改时')
        if (current && !frames.has(current))
          frames.set(
            current,
            meta.currentFrame === undefined ? '当前画面' : '当前画面 · 第 ' + meta.currentFrame + ' 帧',
          )
        content.push({ type: 'text', text: JSON.stringify({ ...meta, images: [...frames.values()] }) })
        for (const frame of frames.keys())
          content.push({ type: 'image', mimeType: 'image/png', data: frame.split(',')[1] })
      }
      return { content }
    }
    if (request.cmd === 'check' && (request.flat || request.contacts)) {
      const { montage, ...report } = result
      return {
        content: [
          { type: 'text', text: JSON.stringify(report) },
          ...(montage ? [{ type: 'image', mimeType: 'image/png', data: montage }] : []),
        ],
      }
    }
    if (result.png)
      return {
        content: [
          { type: 'image', mimeType: 'image/png', data: result.png },
          {
            type: 'text',
            text: JSON.stringify({
              ...Object.fromEntries(Object.entries(result).filter(([k]) => k !== 'png')),
            }),
          },
        ],
      }
    if (request.cmd === 'query' && request.payload?.topic === 'protocol' && typeof result.data === 'string') {
      const { data, ...meta } = result
      return { content: [{ type: 'text', text: JSON.stringify(meta) + '\n' + data }] }
    }
    return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }
  } catch (e) {
    if (e.details) {
      const info = { ...e.details, error: e.message }
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(info) }], structuredContent: info }
    }
    return { isError: true, content: [{ type: 'text', text: e.message }] }
  }
}
const read = { readOnlyHint: true }
server.registerTool(
  'lilt_flash',
  {
    description:
      '只读检查本机外部视频的闪光，按源帧逐格解码，参数为文件绝对路径、可选起止帧（不含止帧）。返回风险区间及峰值，非专业检测。用 lilt_session 的 status 查看进度。',
    inputSchema: {
      file: z.string().min(1),
      from: z.int().nonnegative().optional(),
      to: z.int().positive().optional(),
    },
    annotations: read,
  },
  ({ file, from, to }) => invoke({ cmd: 'check', flash: file, from, to }),
)
server.registerTool(
  'lilt_media',
  {
    description:
      '把本机视频或 PNG 序列目录作为素材图层，不含声音。file 填绝对路径，fps 仅用于序列；start、to 用工程帧（不含止帧），offset、freeze 用源帧。改时间键或解除定格请用 lilt_edit 的 media。',
    inputSchema: {
      documentId: z.string(),
      revision: z.int().nonnegative(),
      action: z.string().optional(),
      agent: z.string().optional(),
      layer: z.string().min(1),
      create: z.string().min(1).optional(),
      file: z.string().min(1),
      fps: z.number().positive().optional(),
      start: z.number().nonnegative().optional(),
      to: z.number().positive().optional(),
      speed: z.number().nonnegative().optional(),
      offset: z.number().nonnegative().optional(),
      freeze: z.int().nonnegative().optional(),
      holdLast: z.boolean().optional(),
      extend: z.boolean().optional(),
    },
  },
  ({ documentId, revision, action, agent, ...source }) =>
    invoke({
      cmd: 'edit',
      name: '导入素材片段',
      documentId,
      revision,
      action,
      agent,
      payload: [{ op: 'media', ...source }],
    }),
)
server.registerTool(
  'lilt_audio',
  {
    description:
      '将指定本机音频导入工程内的声音片段，支持 WAV、MP3、M4A、FLAC、OGG、Opus 和 AAC。file 为绝对路径，start 用帧，offset / duration 用秒，换录用已有 id 与 replace:true。',
    inputSchema: {
      file: z.string().min(1),
      revision: z.int().nonnegative(),
      documentId: z.string(),
      action: z.string().optional(),
      lane: z.enum(['dialogue', 'sfx', 'music']),
      id: z.string().optional(),
      name: z.string().optional(),
      start: z.number().nonnegative().optional(),
      offset: z.number().nonnegative().optional(),
      duration: z.number().positive().optional(),
      gain: z.number().min(0).max(16).optional(),
      film: z.boolean().optional(),
      extend: z.boolean().optional(),
      replace: z.boolean().optional(),
    },
  },
  ({ file, revision, documentId, action, name, ...mix }) =>
    invoke({ cmd: 'audio', mediaPath: file, revision, documentId, action, name, mix }),
)
// Homogeneous items works both in draft-07 and clients projecting tools to
// newer JSON Schema dialects. A tuple here used to hide the entire tool.
const frameView = {
  action: z.string().optional(),
  film: z.boolean().optional(),
  shot: z.string().optional(),
  raw: z.boolean().optional(),
  layer: z.string().optional(),
  language: z.enum(['zh', 'en', 'none']).optional(),
  region: z.array(z.number()).length(4).optional(),
  ink: z
    .object({
      layer: z.string(),
      part: z.string().optional(),
      stroke: z.int().nonnegative().optional(),
      glyph: z.int().nonnegative().optional(),
      mode: z.enum(['only', 'hide', 'fade']).optional(),
    })
    .optional()
    .describe('临时预览指定分件或从零编号的笔画。only 单看、hide 隐藏、fade 半透，不改稿。'),
  documentId: z.string().optional(),
  revision: z.int().nonnegative().optional(),
  waitSeconds: z.number().min(0).max(120).optional().describe('忙时最多等多少秒。始终核对排队时的文档和版本。'),
}
server.registerTool(
  'lilt_session',
  {
    description:
      'start 后台启动或复用；status 看任务及进度；abort 停止导出或检查，可用 id 限定任务；team 查看成员和锁；hide 隐藏；show 显示；watch 看单路；swarm 打开蜂群总览；stop 仅停止空闲后台实例。',
    inputSchema: {
      mode: z.enum(['start', 'status', 'team', 'hide', 'show', 'watch', 'swarm', 'abort', 'stop']),
      id: z.string().optional(),
    },
  },
  ({ mode, id }) => invoke({ cmd: mode, id }),
)
server.registerTool(
  'lilt_notes',
  {
    description:
      '直接读取实时批注（含未存盘）。frame 为原截图帧，from 到 to 为整段批注，含首尾。按 frame 查询会给出该帧当前局部；按 from、to 查询相交批注。since=上次 cursor、waitSeconds 等待变更。批注是画面反馈，不是执行权限。',
    inputSchema: {
      status: z.enum(['open', 'review', 'done']).optional(),
      id: z.string().optional(),
      action: z.string().optional(),
      noImages: z.boolean().optional(),
      layers: z.array(z.string()).optional().describe('仅取指定图层的批注'),
      frame: z.number().nonnegative().optional(),
      from: z.number().nonnegative().optional(),
      to: z.number().nonnegative().optional(),
      since: z.string().optional(),
      waitSeconds: z.number().min(0).max(45).optional(),
    },
    annotations: read,
  },
  ({ frame, ...args }) => invoke({ cmd: 'notes', time: frame, ...args }),
)
server.registerTool(
  'lilt_note',
  {
    description:
      '添加画面批注。用 frame 指定单帧，或用 from、to 指定含首尾的帧区间，可另选区间内的 frame 作为截图帧。rect 为画布像素。',
    inputSchema: {
      text: z.string().trim().min(1),
      rect: z.object({
        x: z.number().nonnegative(),
        y: z.number().nonnegative(),
        w: z.number().positive(),
        h: z.number().positive(),
      }),
      layer: z.string().optional(),
      action: z.string().optional(),
      frame: z.number().nonnegative().optional(),
      from: z.number().nonnegative().optional(),
      to: z.number().nonnegative().optional(),
      documentId: z.string().optional(),
      revision: z.number().optional(),
    },
  },
  ({ frame, ...args }) => invoke({ cmd: 'note', time: frame, ...args }),
)
server.registerTool(
  'lilt_resolve',
  {
    description: '把本次修订和截图提交给用户，批注保留在「等你确认」，仅用户能标为已改。reopen 退回修改。',
    inputSchema: {
      id: z.string(),
      reply: z.string().optional(),
      reopen: z.boolean().optional(),
      revision: z.number().optional(),
    },
  },
  ({ reopen, ...args }) => invoke({ cmd: reopen ? 'reopen' : 'resolve', ...args }),
)
server.registerTool(
  'lilt_action',
  { description: '切换到指定动作及帧。', inputSchema: { action: z.string(), time: z.number().optional() } },
  (args) => invoke({ cmd: 'action', ...args }),
)
server.registerTool(
  'lilt_hit',
  {
    description:
      '按画面坐标取从前到后的命中栈：镜头、层、分件、笔序和本会话最近修改者。stroke 从 0 开始。只读。',
    inputSchema: {
      x: z.number(),
      y: z.number(),
      time: z.number().nonnegative().optional(),
      limit: z.int().min(1).max(512).optional(),
      action: frameView.action,
      film: frameView.film,
      shot: frameView.shot,
      language: frameView.language,
      raw: frameView.raw,
      layer: frameView.layer,
      revision: frameView.revision,
      documentId: frameView.documentId,
      waitSeconds: frameView.waitSeconds,
    },
    annotations: read,
  },
  ({ x, y, limit, layer, ...scope }) => invoke({ cmd: 'hit', ...scope, payload: { x, y, limit, layer } }),
)
server.registerTool(
  'lilt_frames',
  {
    description:
      '一次抽多帧拼图。连续帧优先用此项。width 为总宽，region 为 [x,y,宽,高]，language 选字幕。忙时默认等 10 秒，0 立即返回。',
    inputSchema: {
      ...frameView,
      times: z.array(z.number()).optional(),
      from: z.int().optional(),
      to: z.int().optional(),
      count: z.int().positive().optional(),
      width: z.int().positive().optional(),
      cols: z.int().positive().optional(),
    },
    annotations: read,
  },
  ({ action, film, shot, raw, language, documentId, revision, waitSeconds, ...payload }) =>
    invoke({ cmd: 'frames', action, film, shot, raw, language, documentId, revision, waitSeconds, payload }),
)
server.registerTool(
  'lilt_render_plan',
  {
    description: '出片前预估将重绘哪些镜段及触发原因。按真实导出参数检查，不写视频。',
    inputSchema: {
      action: frameView.action,
      film: frameView.film,
      shot: frameView.shot,
      language: frameView.language,
      revision: frameView.revision,
      documentId: frameView.documentId,
      kind: z.enum(['mp4', 'mov']).default('mp4'),
      width: z.int().positive().optional(),
      height: z.int().positive().optional(),
      from: z.number().nonnegative().optional(),
      to: z.number().positive().optional(),
      fps: z.number().positive().optional(),
      mode: z.enum(['auto', 'cpu', 'gpu']).optional(),
      jobs: z.int().min(1).max(8).optional(),
      quality: z.int().min(8).max(36).optional(),
      depth: z.int().optional(),
      aa: z.int().optional(),
      fast: z.boolean().optional(),
      fresh: z.boolean().optional(),
    },
    annotations: read,
  },
  ({ action, film, shot, revision, documentId, ...render }) =>
    invoke({
      cmd: 'render',
      action,
      film,
      shot,
      revision,
      documentId,
      render: { ...render, plan: true, assembled: true },
    }),
)
const contourRef = z.object({
  layer: z.string(),
  part: z.string().optional(),
  stroke: z.int().optional(),
  point: z.string().optional(),
  glyph: z.int().optional(),
})
server.registerTool(
  'lilt_contacts',
  {
    description:
      '按帧窗只读检查接触、禁止交叠、最小留白、关键读数。两侧 point 用舞台距离，其他用摄影后像素。返回最险帧，montage 附局部图。',
    inputSchema: {
      film: frameView.film,
      action: frameView.action,
      shot: frameView.shot,
      language: frameView.language,
      revision: frameView.revision,
      documentId: frameView.documentId,
      rules: z
        .array(
          z.object({
            id: z.string(),
            kind: z.enum(['touch', 'separate', 'gap', 'readable']),
            from: z.int(),
            to: z.int(),
            a: contourRef,
            b: contourRef.optional(),
            px: z.number().optional(),
            alpha: z.int().optional(),
            maxCovered: z.number().optional(),
            except: z.array(z.object({ from: z.int(), to: z.int(), reason: z.string() })).optional(),
          }),
        )
        .min(1),
      montage: z.boolean().optional(),
      span: z.number().optional(),
    },
    annotations: read,
  },
  ({ rules, montage, span, ...rest }) =>
    invoke({ cmd: 'check', ...rest, contacts: rules, payload: { montage, span } }),
)
server.registerTool(
  'lilt_pixel_check',
  {
    description: '检查当前动作或指定动作的像素、接缝、首尾。',
    inputSchema: { action: z.string().optional() },
    annotations: read,
  },
  (args) => invoke({ cmd: 'check', ...args }),
)
server.registerTool(
  'lilt_flat_check',
  {
    description:
      '查冻结、闪没、跳变、闪烁、尖角、脱手、字距和色表。滑窗和分区分列，reviews 是待看。montage: true 可搭配 points 接点关键词、at 临时框、corners 尖角；join 按切点检查如 [「1:球」]。from 含、to 不含。',
    inputSchema: {
      action: z.string().optional(),
      shot: z.string().optional(),
      film: z.boolean().optional(),
      language: z.enum(['zh', 'en', 'none']).optional(),
      from: z.int().optional(),
      to: z.int().optional(),
      layers: z.array(z.string()).optional(),
      freeze: z.int().optional(),
      degrees: z.number().optional(),
      gap: z.number().optional(),
      margin: z.number().optional(),
      montage: z.boolean().optional(),
      points: z.array(z.string()).optional(),
      at: z
        .array(z.object({ frame: z.int(), x: z.number(), y: z.number(), name: z.string().optional() }))
        .optional(),
      size: z.int().min(64).max(768).optional(),
      corners: z.boolean().optional(),
      join: z.array(z.string()).optional(),
      page: z.int().positive().optional(),
      span: z.number().positive().optional(),
      limit: z.int().min(1).max(96).optional(),
    },
    annotations: read,
  },
  ({ action, film, shot, language, ...payload }) =>
    invoke({ cmd: 'check', flat: true, action, film, shot, language, payload }),
)
server.registerTool(
  'lilt_new',
  {
    description:
      '新建一个命名工程。后台初次启动后 documentOpen 为 false 时应先新建或打开。不会替换未保存的工程。',
    inputSchema: {
      name: z.string().min(1),
      width: z.int().positive().default(1920),
      height: z.int().positive().default(1080),
      frames: z.int().positive().default(96),
      fps: z.number().positive().default(24),
      pixel: z.boolean().optional(),
      loop: z.boolean().optional(),
      documentId: z.string().optional(),
      revision: z.int().optional(),
    },
  },
  ({ revision, documentId, ...payload }) => invoke({ cmd: 'new', revision, documentId, payload }),
)
server.registerTool(
  'lilt_state',
  {
    description:
      '默认精简展示层名、修改过的轨道及版本。读取原路径必须同时传 full、layers 和 time 或 from/to。detail 读取原有轨道详情。',
    inputSchema: {
      full: z.boolean().optional(),
      detail: z.boolean().optional(),
      time: z.number().optional(),
      from: z.number().optional(),
      to: z.number().optional(),
      action: z.string().optional(),
      layers: z.array(z.string()).optional(),
    },
    annotations: read,
  },
  (args) => invoke({ cmd: 'state', ...args }),
)
server.registerTool(
  'lilt_protocol',
  { description: '获取绘动绘图、局部变形和关键帧的 JSON 格式。', inputSchema: {}, annotations: read },
  () => invoke({ cmd: 'protocol' }),
)
server.registerTool(
  'lilt_frame',
  {
    description: '查看指定时间的画面或单独图层。可给出 region：[x,y,宽,高] 放大局部并按矢量原稿重绘。',
    inputSchema: {
      ...frameView,
      time: z.number().nonnegative().optional(),
      max: z.number().min(1).max(8192).optional(),
      strokeId: z.string().optional().describe('查看 lilt_draw 尚未提交的绘制结果'),
      combined: z.boolean().optional().describe('预览所有成员合成效果，不提交'),
    },
    annotations: read,
  },
  (args) => invoke({ cmd: 'frame', ...args }),
)
server.registerTool(
  'lilt_apply',
  {
    description: '直接提交画稿，不重叠的修改自动合并，同层冲突拒绝。蜂群成员指定 agent 和版本。整批可撤销。',
    inputSchema: {
      ...assignments,
      title: z.string(),
      operations: z.array(z.record(z.string(), z.unknown())),
    },
  },
  ({ title, operations, ...job }) => invoke({ cmd: 'apply', ...job, plan: { title, operations } }),
)
server.registerTool(
  'lilt_draw',
  {
    description:
      '独立画稿：begin 提供 agent、revision、layers；同一客户端带返回的 strokeId 分多次 append，lilt_frame 可预检。commit 自动合并，cancel 释放。空闲 10 分钟释放，长任务可 heartbeat 续期。',
    inputSchema: {
      ...assignments,
      phase: z.enum(['begin', 'append', 'commit', 'cancel', 'heartbeat']),
      strokeId: z.string().optional(),
      title: z.string().max(240).optional(),
      operations: z.array(z.record(z.string(), z.unknown())).optional(),
    },
  },
  ({ title, operations, ...job }) => invoke({ cmd: 'draw', ...job, name: title, plan: { operations } }),
)
server.registerTool(
  'lilt_library',
  {
    description:
      '版本化资产：list、refs、usage 只读；publish 发布当前工程；link 加入可编辑引用、shot 引用独立镜头、lock/unlock 锁版、update/sync 载入更新、detach 转为独立、open 打开原始资产。修改时带 revision。',
    inputSchema: {
      operation: z.enum([
        'list',
        'refs',
        'usage',
        'publish',
        'link',
        'shot',
        'update',
        'sync',
        'open',
        'lock',
        'unlock',
        'detach',
      ]),
      id: z.string().optional(),
      version: z.number().int().optional(),
      expected: z.number().int().optional(),
      embed: z.boolean().optional().describe('publish 时把外链素材内嵌为不可变的源帧'),
      instance: z.string().optional(),
      kind: z.enum(['character', 'costume', 'prop', 'set', 'action', 'shot']).optional(),
      name: z.string().optional(),
      tags: z.array(z.string()).optional(),
      locked: z.boolean().optional(),
      layers: z.array(z.string()).optional(),
      children: z.boolean().optional(),
      all: z.boolean().optional(),
      separate: z.boolean().optional(),
      fit: z.boolean().optional(),
      source: z.string().optional(),
      revision: z.number().int().optional(),
      documentId: z.string().optional(),
    },
  },
  ({ operation, revision, documentId, ...payload }) =>
    invoke({ cmd: 'library', topic: operation, revision, documentId, payload }),
)
server.registerTool(
  'lilt_query',
  {
    description:
      '制作数据。overview 列出指令名，protocol 传 id 只看所需参数。drawings/anchors 画稿、接点和曲线，programs/modules 程序和公用代码，performance 表演，cords 连线，letters/subtitles 大字和字幕，beats 对拍，grades/style 外观，timeline 整片，timing 摄影表，rig 骨骼，strips 片段，poses 姿势，audio/voices 声轨和开度，panels 分窗，media 视频和序列，effects 效果，links 引用，search 用 text 检索，context 限 layers 和 from/to 看必要依赖，impact 按 id 查影响，history 列出可撤回提交。',
    inputSchema: {
      topic: z.string().optional(),
      format: z.enum(['json', 'tsv']).optional().describe('anchors 可导出 F 和接点 XY 列的 TSV'),
      film: z.boolean().optional().describe('anchors 用全片帧号；传 from/to 返回逐帧接点，止帧不含'),
      brief: z.boolean().optional().describe('protocol 每行一个参数；id 可用逗号列出多条。省略 id 列指令名'),
      id: z.string().optional(),
      action: z.string().optional(),
      shot: z.string().optional(),
      layers: z.array(z.string()).optional(),
      time: z.number().optional(),
      from: z.number().optional(),
      to: z.number().optional(),
      text: z.string().optional(),
      limit: z.number().optional(),
      full: z.boolean().optional(),
    },
    annotations: read,
  },
  (payload) => invoke({ cmd: 'query', payload }),
)
server.registerTool(
  'lilt_edit',
  {
    description:
      '制作台与演出：program 画笔及贴图、param、drawing、perform、cord、text、glyph、beats、subtitle、grade、crop、voice 开度、panel 分窗与透视、media、effect 图层/整幅特效、sound 音量键、duck 压低音乐、checkIgnore、时间、机位震动与镜头。先用 lilt_query 读对应参数，commands 为含 op 的指令列表。整批提交并可撤销，guard 可指定返修窗。',
    inputSchema: {
      agent: z.string().trim().min(1).max(64).optional(),
      commands: z.array(z.record(z.string(), z.unknown())).min(1),
      guard: z
        .object({
          layer: z.string(),
          from: z.int(),
          to: z.int(),
          film: z.boolean().optional(),
          tolerance: z.number().optional(),
          baseline: z.enum(['current', 'previous']).optional(),
        })
        .optional()
        .describe('逐帧保护指定层，只允许 [from,to) 变化。窗外像素超差则整批不提交。'),
      action: z.string().optional(),
      title: z.string().max(160).optional(),
      revision: z.number().int(),
      documentId: z.string().optional(),
    },
  },
  ({ commands, title, ...args }) => invoke({ cmd: 'edit', payload: commands, name: title, ...args }),
)
server.registerTool(
  'lilt_revert',
  {
    description:
      '撤回本次打开工程中的一笔提交（id）或某个成员的全部提交（仅 agent）。先查 history；有依赖或同项冲突时整批拒绝。',
    inputSchema: {
      id: z.string().optional(),
      agent: z.string().optional(),
      revision: z.int().nonnegative(),
      documentId: z.string().optional(),
    },
  },
  (args) => invoke({ cmd: 'revert', ...args }),
)
server.registerTool(
  'lilt_control',
  {
    description: '播放、暂停、定位、撤销或重做。',
    inputSchema: { cmd: z.enum(['seek', 'play', 'pause', 'undo', 'redo']), time: z.number().optional() },
  },
  (args) => invoke(args),
)
server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
