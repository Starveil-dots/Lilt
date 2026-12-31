import { type Project, type Key, type Track, near } from '../model'
import { clipID, must, type SoundClip } from './data'
import { clipBuffer, audioGroup } from './audio'
import { duckCommand, gainAt } from './gain'
import { putKey } from '../motion'
import { timeline } from './cuts'
import { clipProject } from '../clips'
import { readScene, namespace } from './external'
import { dropSounds } from '../audio'
import { waitFrame } from '../png'

export async function duckKeys(p: Project, input: unknown) {
  const cmd = duckCommand.parse(input)
  const music = must(
    p.production?.audio?.find((s) => s.id === cmd.id && s.lane === 'music'),
    '请选择待压低的音乐片段',
  )
  const film = music.clip === '@film'
  if (!film && music.clip !== clipID(p)) throw Error('音乐片段不在当前动作')
  const fps = film ? (p.production?.filmFps ?? p.fps) : p.fps
  const { threshold = 0.01, level = 0.35, attack = 2, release = 6 } = cmd
  const stop = music.start + music.duration * fps
  const found = new Set<string>()
  const ranges: { from: number; to: number }[] = []
  const scan = async (
    q: Project,
    item: SoundClip,
    rate: number,
    from = 0,
    to = Infinity,
    map = (t: number) => t,
  ) => {
    if (item.lane !== 'sfx' || (cmd.sources && !cmd.sources.includes(item.id))) return
    found.add(item.id)
    if (item.muted) return
    const left = Math.max(item.start, from),
      right = Math.min(item.start + item.duration * rate, to)
    if (right <= left) return
    const buffer = await clipBuffer(q, item)
    const ch = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i))
    const pos = (t: number) =>
      Math.max(
        0,
        Math.min(buffer.length, Math.round((item.offset + (t - item.start) / rate) * buffer.sampleRate)),
      )
    let onset: number | undefined
    const close = (t: number) => {
      if (onset === undefined) return
      const a = map(onset),
        b = map(t)
      const start = Math.max(music.start, Math.min(a, b)),
        end = Math.min(stop, Math.max(a, b))
      if (start < end) ranges.push({ from: start, to: end })
      onset = undefined
    }
    let tick = performance.now()
    for (let t = left; t < right; t += 1) {
      let peak = 0
      const end = pos(Math.min(t + 1, right)),
        begin = pos(t)
      for (const data of ch) for (let i = begin; i < end; i++) peak = Math.max(peak, Math.abs(data[i]))
      const u = t - item.start + 0.5
      const weight = Math.max(
        0,
        Math.min(
          1,
          item.fadeIn ? u / item.fadeIn : 1,
          item.fadeOut ? (item.duration * rate - u) / item.fadeOut : 1,
        ),
      )
      if (peak * weight * gainAt(item, t + 0.5) > threshold) onset ??= t
      else close(t)
      if (performance.now() - tick > 35) {
        await waitFrame()
        tick = performance.now()
      }
    }
    close(right)
  }
  for (const s of audioGroup(p, film)) await scan(p, s, fps)
  if (film)
    for (const row of timeline(p)) {
      const shot = row.shot
      if (shot.muted || (shot.external && !shot.external.audible)) continue
      const scene = shot.external ? namespace(await readScene(p, shot.external)) : clipProject(p, shot.clip)
      try {
        for (const s of audioGroup(scene))
          await scan(scene, s, scene.fps, shot.from, shot.to, (t) =>
            Math.min(
              row.end,
              row.start + ((shot.reverse ? shot.to - t : t - shot.from) * row.fps) / scene.fps / shot.speed,
            ),
          )
      } finally {
        if (shot.external) dropSounds(Object.keys(scene.sounds ?? {}))
      }
    }
  const missing = cmd.sources?.filter((id) => !found.has(id))
  if (missing?.length) throw Error('未找到音效：' + missing.join('、'))
  if (!ranges.length) throw Error('音乐段内没有超过阈值的音效，请检查声轨、区间和阈值')
  ranges.sort((a, b) => a.from - b.from)
  const blocks: typeof ranges = []
  for (const r of ranges) {
    const last = blocks.at(-1)
    if (last && r.from <= last.to + attack + release) last.to = Math.max(last.to, r.to)
    else blocks.push({ ...r })
  }
  const tr: Track = { base: music.gain, keys: (music.gainKeys ?? []).map((k) => ({ ...k })) }
  for (const { from, to } of blocks) {
    const a = Math.max(music.start, from - attack),
      b = Math.min(stop, to + release)
    const write = (at: number, v: number, ease: Key['ease']) => putKey(tr, at, v, ease)
    const cap = music.gain * level
    if (!near(a, from)) write(a, gainAt(music, a), 'smooth')
    if (!near(b, to)) write(b, gainAt(music, b), 'linear')
    for (const k of tr.keys) if (k.t >= from && k.t <= to) k.v = Math.min(cap, k.v)
    write(from, Math.min(gainAt(music, from), cap), 'linear')
    write(to, Math.min(gainAt(music, to), cap), 'smooth')
  }
  return { op: 'sound', id: music.id, gainKeys: tr.keys }
}
