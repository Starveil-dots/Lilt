import { useRef, useState } from 'react'
import type { Project } from '../../core/model'
import { type SoundClip } from '../../core/production/data'
import { voiceRows } from '../../core/production/voice'
import { mouthValues } from '../../core/ink/live-inputs'
import { dispatchAsync, importSound } from '../../production'
import { get, notify, problem } from '../../studio'
import { wavFile, soundAccept } from '../../core/audio'
import { Section } from './Workspace'
import { Btn } from '../parts'

export function VoiceTrack({ p, source, time }: { p: Project; source: SoundClip; time: number }) {
  const old = voiceRows(p).find((v) => v.source === source.id)
  const [speaker, choose] = useState(old?.speaker ?? '')
  const [locked, change] = useState(old?.closed.map((q) => q.from + '-' + q.to).join(', ') ?? '')
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const apply = async (analyze: boolean) => {
    setBusy(true)
    try {
      const closed = locked.trim()
        ? locked.split(/[,，]/).map((item) => {
            const pair = item.trim().match(/^(\d+)\s*[-–~]\s*(\d+)$/)
            if (!pair) throw Error('闭口区间写成 4-8, 12-16，结束帧不含在内')
            return { from: +pair[1], to: +pair[2] }
          })
        : []
      const response = await dispatchAsync({
        op: 'voice',
        id: old?.id ?? source.id,
        speaker: speaker.trim(),
        source: analyze ? source.id : undefined,
        analyze,
        closed,
      })
      if (response) notify(analyze ? '已按对白取样，原锁闭区间保留' : '已更新锁闭区间')
    } catch (e) {
      problem(e)
    } finally {
      setBusy(false)
    }
  }
  const replace = async (input: File) => {
    const { documentId, revision } = get()
    setBusy(true)
    try {
      const wav = await wavFile(input)
      if (documentId !== get().documentId || revision !== get().revision)
        throw Error('工程已变更，请重新选取音频')
      await importSound(wav, input.name, { id: source.id, replace: true, lane: 'dialogue' })
    } catch (e) {
      problem(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section title="逐帧开度">
      <label className="inkBlock">
        说话人
        <input
          aria-label="开度说话人"
          value={speaker}
          onChange={(e) => choose(e.target.value)}
          placeholder="和程序里使用的名字一致"
        />
      </label>
      <label className="inkBlock">
        锁闭区间 · 不含结束帧
        <input
          aria-label="锁闭区间"
          value={locked}
          onChange={(e) => change(e.target.value)}
          placeholder="4-8, 12-16"
        />
      </label>
      {old && (
        <small>
          F{old.from} – {old.to - 1} · 此帧开度 {(mouthValues(p, time)[old.speaker] ?? 0).toFixed(2)}
        </small>
      )}
      {old?.stale && (
        <p className="error" role="status">
          这段开度仍对应旧录音。重算前保留原表。
        </p>
      )}
      <div className="row wrap">
        <Btn className="secondary" disabled={busy || !speaker.trim()} onClick={() => apply(true)}>
          {old ? '按新录音重算' : '按对白取样'}
        </Btn>
        {old && (
          <Btn disabled={busy || !speaker.trim()} onClick={() => apply(false)}>
            只改锁闭
          </Btn>
        )}
        <Btn disabled={busy} onClick={() => file.current?.click()}>
          换录音
        </Btn>
        <input
          type="file"
          ref={file}
          accept={soundAccept}
          aria-label="选择替换录音"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void replace(f)
            e.target.value = ''
          }}
        />
      </div>
      <small>程序层调用 c.mouth({JSON.stringify(speaker.trim() || '说话人')})，返回 0 到 1，锁闭时为 0。</small>
    </Section>
  )
}
