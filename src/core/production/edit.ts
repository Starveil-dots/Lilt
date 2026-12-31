import { z } from 'zod'
import { produce } from 'immer'
import { waitFrame } from '../png'
import { type Project } from '../model'
import { actions, clipProject } from '../clips'
import { editTiming, timingCommand } from './timing'
import { editCut, timeline, cameraAt, cameraCommand, filmCommand, shotCommand } from './cuts'
import { clipID } from './data'
import { editSound, soundCommand, lipCommand } from './audio'
import { duckCommand, gainAt } from './gain'
import { voiceCommand, editVoice, voiceRows, stale } from './voice'
import { panelCommand, editPanel } from './panel-edit'
import { panelInfo } from '../ink/panel-data'
import { mediaInfo } from '../ink/media-data'
import { pickFrame } from './media-state'
import { mediaCommand, editMaterial } from './media-edit'
import { prepareWindowArt } from '../images'
import { mouthValues } from '../ink/live-inputs'
import { angleCommand, turnCommand, editAngle } from './angles'
import { tagsCommand, tagParts } from './find'
import { externalKeys } from './external'
import {
  boneCommand,
  ikCommand,
  bindCommand,
  seamCommand,
  dynamicCommand,
  editRig,
  validateRig,
  solve,
  rigOf,
} from './rig'
import { meshCommand, vertexCommand, editMesh, gridAt } from './rigmesh'
import { effectCommand, editEffect, validateEffects } from './look'
import { poseCommand, applyPoseCommand, stripCommand, editMoves } from './moves'
import { stripsAt, stripLength, resolveMixer } from './mixer'
import { typeCommands, typeEdit } from '../ink/type-edit'
import { paintCommands, paintEdit, paintNames } from '../ink/edit'
import {
  beatCommand,
  cueCommand,
  styleCommand,
  setBeats,
  editCue,
  setStyle,
  score,
  clockAt,
} from '../ink/score'
import { baseline } from '../ink/approval'
import { probeBrushes, type BrushNotice } from '../ink/brush-notices'
import { requireFrame } from './evaluate'
import { gradeCommand, editGrade } from '../ink/grade'
import { readInk, inkTopics } from '../ink/inspect'
import { checkRelations } from './relations'
import { briefHelp } from './command-help'
import { beatWarnings, retimeShotCues } from './shot-clock'

export const commands = [
  timingCommand,
  cameraCommand,
  filmCommand,
  shotCommand,
  soundCommand,
  duckCommand,
  lipCommand,
  voiceCommand,
  panelCommand,
  mediaCommand,
  angleCommand,
  turnCommand,
  boneCommand,
  ikCommand,
  bindCommand,
  seamCommand,
  dynamicCommand,
  meshCommand,
  vertexCommand,
  effectCommand,
  poseCommand,
  applyPoseCommand,
  stripCommand,
  tagsCommand,
  ...paintCommands,
  ...typeCommands,
  beatCommand,
  cueCommand,
  styleCommand,
  gradeCommand,
] as const
export const studioCommand = z.discriminatedUnion('op', commands)
export type StudioCommand = z.infer<typeof studioCommand>
export const commandNames: Record<StudioCommand['op'], string> = {
  ...paintNames,
  grade: '整组外观',
  text: '歌词轮廓',
  glyph: '逐字设置',
  subtitle: '编辑字幕',
  language: '字幕版本',
  beats: '逐拍表',
  key: '落点关键帧',
  style: '工程画风',
  timing: '调整摄影表',
  camera: '调整摄影机',
  film: '全片设置',
  shot: '编排镜头',
  sound: '调整混音',
  duck: '音效避让',
  lip: '对白口型',
  voice: '逐帧开度',
  panel: '矢量分窗',
  media: '素材片段',
  angle: '登记角色角度',
  turn: '角色转身',
  bone: '骨骼与正向运动',
  ik: '反向运动约束',
  attach: '绑定部件',
  joint: '连续关节轮廓',
  dynamics: '烘焙跟随',
  mesh: '变形网格',
  vertex: '编辑网格权重',
  effect: '编辑合成效果',
  tags: '部件标签',
  pose: '保存姿势',
  applyPose: '应用姿势',
  strip: '编排动作片段',
}
export function commandHelp(op?: string, brief = false, full = false) {
  const ids = !op || op === 'all' ? [] : [...new Set(op.split(',').map((v) => v.trim()))]
  if (brief && full) throw Error('短说明 brief 与展开结构 full 只能选一个')
  if (brief && !ids.length)
    return Object.entries(commandNames)
      .map(([k, title]) => k + ' · ' + title)
      .join('\n')
  const matches = ids.length
    ? ids.map((id) => {
        const found = commands.find((c) => c.shape.op.value === id)
        if (!found) throw Error('未知制作指令：' + id)
        return found
      })
    : commands
  const data = matches.map((s) => ({
    name: s.shape.op.value,
    schema: z.toJSONSchema(
      s.shape.op.value === 'panel'
        ? panelCommand.omit({ frozen: true, reverseFace: true })
        : s.shape.op.value === 'media'
          ? mediaCommand.omit({ resolved: true })
          : s,
      { reused: full ? 'inline' : 'ref' },
    ),
  }))
  return brief ? briefHelp(data.map((v) => ({ ...v, title: commandNames[v.name] }))) : data
}
function run(p: Project, cmd: StudioCommand): unknown {
  switch (cmd.op) {
    case 'text':
    case 'glyph':
    case 'subtitle':
    case 'language':
      return typeEdit(p, cmd)
    case 'beats':
      return setBeats(p, cmd)
    case 'key':
      return editCue(p, cmd)
    case 'grade':
      return editGrade(p, cmd)
    case 'style':
      return setStyle(p, cmd)
    case 'tags':
      return tagParts(p, cmd)
    case 'pose':
    case 'applyPose':
    case 'strip':
      return editMoves(p, cmd)
    case 'bone':
    case 'ik':
    case 'attach':
    case 'joint':
    case 'dynamics':
      return editRig(p, cmd)
    case 'mesh':
    case 'vertex':
      return editMesh(p, cmd)
    case 'effect':
      return editEffect(p, cmd)
    case 'angle':
    case 'turn':
      return editAngle(p, cmd)
    case 'timing':
      return editTiming(p, cmd)
    case 'sound':
      return editSound(p, cmd)
    case 'duck':
      throw Error('分析音效需要异步提交')
    case 'voice':
      return editVoice(p, cmd)
    case 'panel':
      return editPanel(p, cmd)
    case 'media':
      return editMaterial(p, cmd)
    case 'lip':
      throw Error('对口型需要单独提交')
    case 'camera':
    case 'shot':
    case 'film':
      return editCut(p, cmd)
    default:
      return paintEdit(p, cmd)
  }
}
export function validateProduction(p: Project) {
  const b = p.production
  if (!b) return
  timeline(p)
  checkRelations(p)
  for (const c of actions(p)) {
    const rig = b.rigs?.[c.action.id]
    if (rig) validateRig(rig, c.layers)
    if (b.effects?.length)
      validateEffects(
        c.layers,
        b.effects.filter((e) => e.clip === c.action.id),
      )
  }
}
function* transaction(p: Project, commands: unknown, action?: string) {
  const list = z
    .array(studioCommand)
    .min(1)
    .parse(Array.isArray(commands) ? commands : [commands])
  const base = clipProject(p, action)
  const results: unknown[] = []
  const sync = list.some((c) => c.op === 'beats' || c.op === 'shot' || c.op === 'film')
  const q = produce(base, (draft) => {
    for (const [i, cmd] of list.entries()) {
      try {
        const result = run(draft, cmd)
        if (
          cmd.op === 'checkIgnore' &&
          !cmd.remove &&
          result &&
          typeof result === 'object' &&
          'kind' in result
        ) {
          const rule = result as import('../ink/schema').CheckException
          const prior = baseline(base, rule)
          if (prior) rule.seen = prior
        }
        results.push(result)
      } catch (e) {
        throw Error(
          '第 ' +
            (i + 1) +
            ' 步 · ' +
            commandNames[cmd.op] +
            '：' +
            (e instanceof Error ? e.message : String(e)),
        )
      }
    }
    if (sync && draft.production?.shots.length) retimeShotCues(draft, timeline(draft))
  })
  validateProduction(q)
  let brushWarnings: BrushNotice[] = []
  if (
    list.some((c) =>
      ['program', 'module', 'param', 'anchor', 'drawing', 'swap', 'perform', 'beats'].includes(c.op),
    ) &&
    q.layers.some((l) => l.live?.program?.enabled)
  ) {
    const tests = new Set(Array.from({ length: 9 }, (_, i) => Math.round(((q.frames - 1) * i) / 8)))
    brushWarnings = yield* probeBrushes(q, tests, (t) => requireFrame(q, t).p)
  }
  const warnings = sync ? beatWarnings(q, timeline(q)) : []
  return {
    p: q === base ? p : clipProject(q, clipID(p)),
    results,
    label: commandNames[list[0].op],
    warnings,
    brushWarnings,
  }
}

// Synchronous edits and the bridge share one atomic transaction. Yield only
// after the Immer producer has closed, never expose a mutable draft to IPC.
export function execute(p: Project, commands: unknown, action?: string) {
  const steps = transaction(p, commands, action)
  let state = steps.next()
  while (!state.done) state = steps.next()
  return state.value
}
export async function executeAsync(p: Project, commands: unknown, action?: string, check?: () => void) {
  const steps = transaction(p, commands, action)
  let tick = performance.now()
  for (;;) {
    const state = steps.next()
    if (state.done) {
      await prepareWindowArt(state.value.p)
      check?.()
      return state.value
    }
    if (performance.now() - tick >= 40) {
      await waitFrame()
      check?.()
      tick = performance.now()
    }
  }
}
export type Query = {
  topic?: string
  film?: boolean
  format?: 'json' | 'tsv'
  action?: string
  shot?: string
  layers?: string[]
  time?: number
  from?: number
  to?: number
  text?: string
  id?: string
  full?: boolean
  brief?: boolean
  limit?: number
}
export function queryProject(source: Project, req: Query = {}): unknown {
  const p = clipProject(source, req.action)
  const b = p.production,
    id = clipID(p)
  const topic = req.topic ?? 'overview'
  if ((req.from !== undefined || req.to !== undefined) && topic !== 'context')
    throw Error(topic + ' 不支持 from / to，请按单帧查询')
  if (topic === 'checkIgnore') return b?.flat?.ignores ?? []
  if (topic === 'beats') return { grid: score(p), film: b?.flat?.film, at: clockAt(p, req.time ?? 0) }
  if (topic === 'subtitles')
    return {
      language: b?.flat?.language ?? 'none',
      tracks: b?.flat?.subtitles.map(({ glyphs, ...track }) => ({ ...track, glyphs: glyphs.length })) ?? [],
    }
  if (topic === 'letters')
    return p.layers
      .filter((l) => !!l.live?.text && (req.layers?.length ? req.layers.includes(l.id) : true))
      .map((l) => {
        const { glyphs, ...data } = l.live!.text!
        return { layer: l.id, ...data, glyphs: req.full ? glyphs : glyphs.length }
      })
  if (topic === 'grades')
    return b?.flat?.grades.filter((g) => g.clip === id || (g.shot && g.shot === req.shot)) ?? []
  if (topic === 'style') return { description: b?.flat?.style ?? '', colors: b?.flat?.colors ?? [] }
  if (inkTopics.includes(topic)) return readInk(p, topic, req)
  if (topic === 'protocol') return commandHelp(req.id, req.brief, req.full)
  if (topic === 'voices')
    return { time: req.time ?? 0, speakers: mouthValues(p, req.time ?? 0), tracks: voiceRows(p, !!req.full) }
  if (topic === 'panels')
    return p.layers.flatMap((l) => {
      const v = l.live?.panel
      if (!v) return []
      return [{ layer: l.id, name: l.name, ...panelInfo(v) }]
    })
  if (topic === 'media')
    return p.layers.flatMap((l) => {
      const v = l.live?.media
      if (!v || (req.layers?.length && !req.layers.includes(l.id)) || (req.id && req.id !== l.id)) return []
      return [
        {
          layer: l.id,
          name: l.name,
          ...mediaInfo(v),
          sourceFrame: pickFrame(p, l, req.time ?? 0)?.index ?? null,
        },
      ]
    })
  if (topic === 'audio')
    return {
      mouths: b?.mouths
        ?.filter((v) => v.clip === id)
        .map(({ layer, forms, closed, source, recording }) => ({
          layer,
          forms,
          closed,
          source,
          stale: stale(p, { source, recording }),
        })),
      voices: voiceRows(p, !!req.full),
      master: p.audio,
      clips:
        req.time === undefined
          ? (b?.audio ?? [])
          : (b?.audio?.map((a) => ({ ...a, currentGain: gainAt(a, req.time!) })) ?? []),
      film: b?.music ?? 'shots',
    }
  if (topic === 'effects') return b?.effects?.filter((e) => e.clip === id) ?? []
  if (topic === 'strips') return stripsAt(p).map((s) => ({ ...s, duration: stripLength(p, s) }))
  if (topic === 'poses')
    return (b?.poses ?? []).map((a) =>
      req.full
        ? a
        : {
            id: a.id,
            name: a.name,
            layers: a.layers.length,
            bones: a.bones.length,
            frame: a.frame,
            clip: a.clip,
          },
    )
  if (topic === 'rig') {
    const r = rigOf(p)
    if (!r) return { bones: [], bindings: [], meshes: [] }
    const t = req.time ?? 0,
      poses = solve(resolveMixer(p, [], t, r)!, p, t)
    return {
      ...r,
      poses: [...poses.values()],
      meshes: r.meshes.map((m) =>
        req.full
          ? { ...m, grid: gridAt(m, poses, p, t) }
          : { layer: m.layer, cols: m.cols, rows: m.rows, bounds: m.bounds },
      ),
    }
  }
  if (topic === 'links')
    return {
      instances: b?.links ?? [],
      angles: b?.angles ?? [],
      turns: b?.turns ?? [],
      resident: externalKeys(),
    }
  if (topic === 'timeline') return { fps: b?.filmFps ?? p.fps, music: b?.music ?? 'shots', shots: timeline(p) }
  if (topic === 'camera')
    return (
      cameraAt(
        p,
        b?.shots.find((s) => s.id === req.shot),
      ) ?? null
    )
  if (topic === 'timing')
    return {
      frames: p.frames,
      fps: p.fps,
      exposures: b?.exposures.filter((e) => e.clip === id) ?? [],
      layers: p.layers
        .filter((l) => !req.layers?.length || req.layers.includes(l.id) || req.layers.includes(l.name))
        .map((l) => ({
          id: l.id,
          name: l.name,
          cells: l.cells.map((c) => c.t),
          keys: [
            ...new Set(
              [
                l.x,
                l.y,
                l.scaleX,
                l.scaleY,
                l.opacity,
                l.rotation,
                ...l.pins.flatMap((q) => [q.dx, q.dy, q.close]),
              ].flatMap((tr) => tr.keys.map((k) => k.t)),
            ),
          ].sort((a, b) => a - b),
        })),
    }
  if (topic !== 'overview') throw Error('未知查询：' + topic)
  return {
    action: id,
    frames: p.frames,
    hasCamera: !!cameraAt(p),
    shots: b?.shots.length ?? 0,
    queries: [
      'grades',
      'beats',
      'style',
      'letters',
      'subtitles',
      ...inkTopics,
      'timing',
      'camera',
      'timeline',
      'audio',
      'voices',
      'panels',
      'media',
      'effects',
      'rig',
      'strips',
      'poses',
      'links',
      'search',
      'context',
      'impact',
      'history',
      'protocol',
    ],
    commands: commands.map((c) => c.shape.op.value),
  }
}
