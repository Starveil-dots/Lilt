import { type Project, type Key, type Track, type Moment, near, clamp, at } from '../model'
import { type SoundClip, clipID, must } from './data'
import { saveKnot, frameNumber, timeOf } from '../ink/score'
import { easeAt, value } from '../motion'
import { z } from 'zod'
import { moment, easing } from '../model'

export const gainInput = {
  frame: moment.optional(),
  ease: easing.optional(),
  removeKey: z.boolean().optional(),
  clearKeys: z.boolean().optional(),
}
type Control = {
  frame?: Moment
  gain?: number
  ease?: Key['ease']
  removeKey?: boolean
  clearKeys?: boolean
  gainKeys?: Key[]
  duplicate?: boolean
}
export function gainAt(item: SoundClip, t: number) {
  return item.gainKeys?.length
    ? value({ base: item.gain, keys: item.gainKeys }, t, { loop: false, frames: Infinity })
    : item.gain
}
export function changeGain(p: Project, item: SoundClip, edit: Control, prev?: SoundClip) {
  if (
    edit.gainKeys &&
    (edit.removeKey || edit.clearKeys || edit.frame !== undefined || edit.gain !== undefined || edit.ease)
  )
    throw Error('请单独写入音量键列表')
  if (edit.clearKeys && edit.frame !== undefined) throw Error('清空音量轨和打键请分开操作')
  if (edit.removeKey && (edit.clearKeys || edit.gain !== undefined || edit.ease))
    throw Error('删除音量键不能同时写入音量')
  const track: Track = {
    base: prev?.gain ?? item.gain,
    keys: edit.clearKeys ? [] : (edit.gainKeys ?? prev?.gainKeys ?? []).map((k) => ({ ...k })),
  }
  if (edit.duplicate && prev && item.start !== prev.start) {
    const dt = item.start - prev.start
    track.keys = track.keys
      .map((k) => ({ ...k, t: k.t + dt, when: k.when && { ...k.when, offset: (k.when.offset ?? 0) + dt } }))
      .filter((k) => k.t >= 0)
  }
  if (edit.frame !== undefined) {
    if (item.clip !== '@film' && clipID(p) !== item.clip) throw Error('请在声音所属动作上打键')
    const when = typeof edit.frame === 'number' ? undefined : edit.frame
    const t =
      when && item.clip === '@film'
        ? timeOf(must(p.production?.flat?.film, '请先设定整片拍表'), when, p.production?.filmFps ?? p.fps)
        : frameNumber(p, edit.frame)
    if (!Number.isFinite(t) || t < 0) throw Error('音量键不能早于画面开头')
    if (edit.removeKey) {
      if (!track.keys.some((k) => near(k.t, t))) throw Error('当前帧没有音量键')
      track.keys = track.keys.filter((k) => !near(k.t, t))
    } else {
      const v = must(edit.gain, '请指定音量 gain')
      if (!track.keys.length && t > 0) saveKnot(track, { t: 0 }, track.base, 'linear')
      saveKnot(track, { t, when }, v, edit.ease ?? 'linear')
    }
    item.gain = track.base
  } else if (edit.removeKey || edit.ease) throw Error('请选择音量关键帧 frame')
  else if (edit.gain !== undefined && track.keys.length)
    throw Error('已有音量关键帧，请传 frame 或用 clearKeys:true 改为固定音量')
  item.gainKeys = track.keys.length ? track.keys : undefined
}

// One cursor per mix span; no key searches or per-sample object creation.
// The cursor can walk either way for reversed shots.
export function volumeSampler(keys: Key[]) {
  let i = -1
  return (t: number) => {
    while (i + 1 < keys.length && t + 1e-8 >= keys[i + 1].t) i++
    while (i >= 0 && t + 1e-8 < keys[i].t) i--
    if (i === -1) return keys[0].v
    const a = keys[i],
      b = keys[i + 1]
    if (!b || a.ease === 'hold') return a.v
    const u = easeAt((t - a.t) / (b.t - a.t), a.ease, a.curve)
    return clamp(a.v + (b.v - a.v) * u, 0, 16)
  }
}
export const duckCommand = z.strictObject({
  op: z.literal('duck'),
  id: z.string().min(1),
  sources: z.array(z.string().min(1)).min(1).optional(),
  level: at.max(1).optional(),
  attack: z.number().positive().optional(),
  release: z.number().positive().optional(),
  threshold: at.max(1).optional(),
})
