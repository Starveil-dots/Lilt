import { z } from 'zod'
import type { Project } from '../model'
import { dest, targetLayer, live, requireFree } from '../ink/edit'
import { materialSpec, videoSource, checkMaterial, type Material } from '../ink/media-data'
import { probeSource } from './media-state'
const spec = materialSpec.shape
export const mediaCommand = z.strictObject({
  op: z.literal('media'),
  ...dest,
  file: z.string().min(1).optional(),
  fps: z.number().positive().optional(),
  start: spec.start.optional(),
  offset: spec.offset.optional(),
  speed: spec.speed.optional(),
  freeze: spec.freeze.nullable(),
  to: spec.to.nullable(),
  timeKeys: spec.timeKeys,
  rect: spec.rect.optional(),
  holdLast: spec.holdLast.optional(),
  extend: z.boolean().optional(),
  remove: z.boolean().optional(),
  resolved: videoSource.optional(),
})
export async function resolveMaterial(p: Project, raw: unknown) {
  const cmd = mediaCommand.parse(raw)
  if (cmd.resolved) throw Error('请指定 file 选择本机素材')
  if (cmd.fps !== undefined && !cmd.file) throw Error('设置序列帧率时请指定 file')
  const resolved = cmd.file ? await probeSource(cmd.file, cmd.fps, p.fps) : undefined
  return { ...cmd, file: undefined, fps: undefined, resolved }
}
export function editMaterial(p: Project, cmd: z.infer<typeof mediaCommand>) {
  const l = targetLayer(p, cmd.remove ? { layer: cmd.layer } : cmd)
  const data = live(l)
  if (cmd.remove) {
    if (!data.media) throw Error('该层没有素材片段')
    delete data.media
    return l.id
  }
  requireFree(l, 'media')
  if (cmd.file || cmd.fps) throw Error('载入素材请用异步制作指令')
  if (l.image || l.cells.some((c) => c.paths.length)) throw Error('请新建素材片段，或选择空层')
  const old = data.media,
    source = cmd.resolved ?? old?.source
  if (!source) throw Error('新素材片段需要视频文件或 PNG 序列目录')
  const k = Math.min(p.width / source.width, p.height / source.height)
  const w = k * source.width,
    h = k * source.height
  const media: Material = {
    source,
    rect: cmd.rect ?? old?.rect ?? { x: (p.width - w) / 2, y: (p.height - h) / 2, w, h },
    start: cmd.start ?? old?.start ?? 0,
    offset: cmd.offset ?? old?.offset ?? 0,
    speed: cmd.speed ?? old?.speed ?? 1,
    to: cmd.to === null ? undefined : (cmd.to ?? old?.to),
    freeze: cmd.freeze === null ? undefined : (cmd.freeze ?? old?.freeze),
    holdLast: cmd.holdLast ?? old?.holdLast ?? false,
    timeKeys: cmd.timeKeys ?? old?.timeKeys,
  }
  checkMaterial(media)
  data.media = media
  if (cmd.extend) {
    const end =
      media.to ??
      (media.timeKeys?.length
        ? media.timeKeys.at(-1)!.frame + 1
        : media.start +
          (media.freeze !== undefined || !media.speed
            ? 1
            : ((source.frames - media.offset) * p.fps) / source.fps / media.speed))
    p.frames = Math.max(p.frames, Math.ceil(end - 1e-8))
  }
  return {
    layer: l.id,
    kind: source.kind,
    frames: source.frames,
    fps: source.fps,
    size: [source.width, source.height],
    embedded: !!source.images,
  }
}
