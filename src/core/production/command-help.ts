import type { z } from 'zod'

type Schema = z.core.JSONSchema.JSONSchema
type Field = Schema | boolean
type Command = { name: string; title: string; schema: Schema }

// Only explain semantics here. Required fields, ranges, types and choices
// come from the same schema that accepts the command.
const placement: Record<string, string> = {
  layer: '图层 ID 或唯一名称；新建时用新 ID',
  create: '新建层的显示名；省略则编辑已有层',
  index: '从底部 0 起；与 below、above 三选一',
  below: '放在此图层下方',
  above: '放在此图层上方',
}
const card = {
  art: '画稿 ID 或名称',
  align: '对齐接点，旋转和翻转的中心',
  position: '接点的画布坐标 [x,y]',
  from: '移动已有落点时的原时间',
  dir: '冲刺方向，负左正右',
  still: '固定姿势',
  rotation: '角度 °',
  flip: '左右翻转',
  route: '按时间递增的 [经过帧,横移,纵移,角度?,宽比?,高比?] 列表',
}
const hints: Record<string, Record<string, string>> = {
  beats: {
    base: 'local 保留本地拍号；film 可继承全片。写在镜头源工程',
    film: '整片拍表。返回 warnings 列出镜外的绑拍键',
  },
  camera: {
    frame: '机位和震动都可绑拍；数字为动作帧或本镜输出帧',
    shake: '{strength,decay,hz?,seed?,angle?,rotation?,zoom?}；衰减用帧，频率用 Hz，角度用度，缩放为百分比增量',
  },
  sound: {
    frame: '声音所属动作或全片帧，也可传拍点。配合 gain / ease 打键',
    gain: '线性倍率，1 为原音量。已有键时指定 frame，或 clearKeys:true 改为固定值',
    removeKey: '移除给定帧的音量键',
  },
  duck: {
    id: '音乐片段 ID，单独提交。扫描启用的音效，生成普通音量键',
    sources: '只使用指定的音效 ID，省略则包含当前范围内所有音效',
    level: '避让时保留原始音量的比例 0–1，默认 0.35',
    attack: '提前压低帧数，默认 2',
    release: '恢复帧数，默认 6',
    threshold: '检测峰值阈值 0–1，默认 0.01',
  },
  panel: {
    ...placement,
    source:
      '冻结并内嵌：{layers:[ID]}；选 action、shot 或 film:true。可用 {asset,version}、{panel:已有窗ID} 或 file:true 配合 CLI --source',
    rect: '输出矩形 {x,y,w,h}；clip 为附加 SVG 路径',
    quad: '按左上、右上、右下、左下排列的四组 [x,y]，或 [{frame,points,ease?}]。分窗局部坐标；null 清除',
    timeKeys: '[{frame,source,ease?}]，按输出帧递增；空数组原速，一个键定格，源帧可递减',
    camera: '[{frame,x,y,zoom:100,rotation:0}]，源画面中心像素、百分比、度',
    clock: 'film 用全片绝对帧号，action 跟随本动作',
    back: '背面源版，同 source；null 移除',
    paper: '{anchor:[u,v],keys:[{frame,turn,curl}]}；正面 0，侧立 ±0.5，背面 ±1。卷边 ±1；null 关闭',
    to: '不含结束帧',
  },
  media: {
    ...placement,
    file: '视频绝对路径或 PNG 序列文件夹，默认只存引用；同层再提交 file 可重连',
    fps: 'PNG 序列源帧率；视频使用探测值',
    start: '放置的动作帧',
    offset: '源截入帧，从 0 起',
    speed: '播放倍率；0 停在截入帧',
    freeze: '固定源帧，null 取消',
    to: '动作结束帧，不含',
    holdLast: '源播放完保持末帧',
    timeKeys: '[{frame,source,ease?}]；替代原速映射，[] 恢复',
    rect: '画布上的 {x,y,w,h}，默认等比居中',
  },
  voice: {
    speaker: '程序用 c.mouth(人名) 读取 0–1 开度',
    values: '从 from 开始的逐帧开度；也可用 analyze:true 配合 source',
    closed: '人工锁闭 [{from,to}]，含起不含止。重新分析保留；传 [] 解锁',
    source: '本动作对白 ID；query voices 返回换录后需要重排的区间',
  },
  lip: { closed: '手工闭口区间 [{from,to}]，含起不含止' },
  timing: { step: 'expose 保持 1–12 帧，如 60 fps 用 4 或 6' },
  crop: {
    path: 'SVG 路径；null 不裁切',
    frame: '指定时间写键，命令一致才插值；省略改为静态',
    remove: '有 frame 删除该键，无 frame 清空裁切',
  },
  checkIgnore: {
    reason: '记录例外原因，检查结果保留在 ignored 中',
    layers: '仅匹配指定层；默认全部',
    film: '按全片帧号指定例外。跨切点闪烁只匹配全片规则',
    region: '限制在 [x,y,宽,高]，例如只放行膝弯附近的尖角',
    max: '允许的峰值，滑窗为 windowFlash / windowRed；超过后重新提示',
    to: '止帧不含',
  },
  grade: {
    layers: '受光部件放在一组，不选背景；空数组为整镜或整个动作',
    rim: '自动内亮边。angle 光向，width 宽度上限 px，省略自动；fill 补光，protect 避光；signals:[{mark,color}] 取首个为真的 c.mark，null 关光；minLength 过滤短段 px',
    blend: '反相时对调 multiply / screen',
    frame: '给 clipPath 打键，使用源动作帧或拍点',
    to: '结束帧，不含',
  },
  swap: card,
  perform: { ...card, lead: '预备帧数', lift: '腾空高度，默认 0', force: '动作力度', settle: '回稳帧数' },
  face: { ...card, source: '脸部接点', half: '过渡画稿', duration: '提前几帧插入过渡', offset: '相对位移' },
  cord: {
    start: '起点；有 wrap 时可默认取绕线起点',
    end: '终点，null 为自由尾端',
    length: '自然长度 px',
    sag: '下垂量',
    floor: '水平地面 Y',
    ground: '台阶折线，至少两个 [x,y]',
    pulses: '帧、拍点或 {beat,force,hz}，沿弦的法向回弹',
    tracks: 'length / floor / wind / sag / groundX / groundY 各用 {base,keys:[{t,v,ease,when?,curve?}]}',
    groundLayer: '折线使用此图层的局部坐标',
    preRollMotion: 'source 取真实历史，extrapolate 外推，hold 静止预跑',
    solver: '2 新动力，旧文件默认 1',
    autoSpeed: '启用后限速不低于锚点峰速的三倍',
    break: '双端线，at 为沿弦 0–1 位置；frame 断点时刻，snap 抽回力度；null 取消',
    trail: '{frames:1,mode:"sweep"} 硬边扫掠；null 关闭',
    wrap: '{layer,from,to,radius,turns} 沿两个接点绕线，可读出线点',
    widths: '从根到尾的宽度，至少两项',
    strands: '发丝内线，at 为横向位置',
    gravity: '重力',
    wind: '横向风力',
    bounce: '回弹',
    drag: '阻尼',
    stiffness: '刚度',
    preRoll: '预跑帧数',
    maxSpeed: '速度上限',
    segments: '分段数',
    smooth: '平滑度',
    width: '根部宽度',
    tip: '尾端宽度',
    outline: '描边宽度',
    edge: '描边色',
    angle: '自然角度 °',
    inheritStretch: '跟随挤压拉伸',
    from: '起帧',
    to: '结束帧，不含',
  },
  text: {
    text: '新建时必填，一层一行',
    onsets: '逐字入场',
    step: '字间帧差',
    vertical: '竖排；沿线时竖轴对齐切线',
    span: '沿线占比 [起,止]，如 [0.2,0.8]；null 恢复旧等分',
    weight: '可变字体 wght 轴；如 900',
    fallback: '缺字时替代的本机字体，results 列出位置',
    glyphs: '字体轮廓，通常自动生成',
    guide: '沿 SVG 路径排布',
    cord: '沿连线层排布',
    pop: '弹入帧数',
  },
  glyph: { index: '第几个字，从 0 起；不改变层序', frame: '指定时给动作通道打键' },
  effect: {
    type: 'mask / solid / order / line / blur / split / tear / glow / zoom / motion',
    target: 'split、tear、glow、zoom 可用 frame 整幅（不含字幕），或指定 layers。motion 仅作用于指定层',
    frame: '数字或 {beat:拍号}。只给传入的数值打键，removeKey 加 channel 移除单键',
    strength: '辉光倍率，或径向模糊强度 0–1。zoom 用 center:[x,y] 指定中心',
    amplitude: 'tear 横移上限 px；bandHeight 条带高度，density 密度，seed 种子',
    distance: 'split 错位距离 px，angle 方向（度）',
    shutter: '运动模糊快门角度 0–360，samples 取 1–64，贴图可用 motion:[dx,dy]',
    sourcePart: 'mask 只引用 source 内的同名分件；配 inverted:true 反向遮挡',
    radius: '模糊半径（工程像素），与 frame 和 ease 一起给半径打键',
    removeKey: '只移除指定帧的模糊键',
  },
  program: {
    api: '新建默认 3，编辑保留原版；明确传 3 才升级旧层',
    override: '模块内部也使用图层版本的函数名列表，不能替换 const',
    static: '只算第 0 帧；与 sequence 互斥',
    glyphs: '{font,text,weight?,fallback?}：c.text(文字,x,基线y,字号,颜色)，c.glyph(字) 取轮廓',
    code: 'function draw(c,frame,p){…}；c.globalCompositeOperation: source-over / multiply 正片叠底 / screen 滤色 / lighter 相加 / destination-out 本层挖洞',
    images:
      '别名 → {layer:图片层ID}。画笔 3 用 c.sprite(别名,x,y,{scale,rotation,alpha,tile,flip,blend,motion})，以中心盖印，弧度，tile 从零起。省略保留，null 清空',
    params: '仅更新传入项；null 删参数，有键用 param',
    seed: '随机种子，null 恢复按层分配',
    inputs:
      '别名 → {layer,point}，可接 c.point、c.guide 路径、c.basis 坐标系；读取 c.anchor、c.curve、c.transformOf。c.camera 为插值机位',
    appearance: '{ranges:[{from,to}],skipOutside:true}，止帧不含。仅无状态且窗外无图形/接点/标记时声明可跳算',
    appendGlyphs: '同字体、字重和后备字体时仅补缺字，保留已有轮廓',
    cords: '别名 → 连线 ID。c.cord(别名) 可读 points、parts、at(u)、tangent(u)',
    modules: '公用代码 ID 列表',
  },
}

function lines({ name, title, schema }: Command, common: Set<string>) {
  const expand = (s: Schema): Schema => (s.$ref ? (schema.$defs?.[s.$ref.split('/').at(-1)!] ?? s) : s)
  function describe(field: Field, depth = 0): string {
    if (typeof field === 'boolean') return field ? '任意' : '禁用'
    const s = expand(field)
    if (s.enum) return s.enum.join('|')
    if (s.const !== undefined) return String(s.const)
    if (s.anyOf) {
      if (s.anyOf.some((v) => expand(v).properties?.beat) && s.anyOf.some((v) => expand(v).properties?.slot)) {
        common.add('拍点 = {beat} | {slot} | {line,char}，char 从 1 起；可加 offset（帧）')
        return '拍点'
      }
      return s.anyOf.map((v) => describe(v, depth)).join(' | ')
    }
    if (Array.isArray(s.type)) return s.type.join('|')
    if (s.type === 'array') {
      if (s.prefixItems) return '[' + s.prefixItems.map((v) => describe(v, depth + 1)).join(',') + ']'
      return s.items && !Array.isArray(s.items) ? '[' + describe(s.items, depth + 1) + ']' : '数组'
    }
    if (s.type === 'object') {
      if (s.properties?.keys && s.properties.base) return '轨道'
      if (s.properties?.d && s.properties.fill) return '路径'
      if (!s.properties || depth > 1) return '对象'
      return (
        '{' +
        Object.keys(s.properties)
          .map((k) => k + (s.required?.includes(k) ? '' : '?'))
          .join(',') +
        '}'
      )
    }
    const min = s.minimum ?? s.exclusiveMinimum
    const lower =
      typeof min === 'number' && min > Number.MIN_SAFE_INTEGER
        ? (s.minimum !== undefined ? '≥' : '>') + min
        : ''
    const upper = s.maximum !== undefined && s.maximum < Number.MAX_SAFE_INTEGER ? '≤' + s.maximum : ''
    return (s.type ?? '值') + lower + upper
  }
  const props = schema.properties ?? {}
  const result = ['op: "' + name + '" · ' + title]
  for (const [k, v] of Object.entries(props)) {
    if (k === 'op') continue
    const note =
      hints[name]?.[k] ?? (props.create ? placement[k] : undefined) ?? (typeof v === 'object' && v.description)
    const type = k === 'route' && note ? '数组' : describe(v)
    result.push(k + (schema.required?.includes(k) ? '' : '?') + ': ' + type + (note ? ' · ' + note : ''))
  }
  return result.join('\n')
}

export function briefHelp(commands: Command[]) {
  const common = new Set(['? 表示可选'])
  const result = commands.map((cmd) => lines(cmd, common))
  return [...common, ...result].join('\n')
}
