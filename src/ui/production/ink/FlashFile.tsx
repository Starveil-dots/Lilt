import { useRef, useState, useSyncExternalStore } from 'react'
import { Download, Film } from 'lucide-react'
import { fmt } from '../../../core/model'
import type { FlashReport } from '../../../core/ink/flash-report'
import { checkFlashFile, type WorkProgress } from '../../../remote-work'
import { download } from '../../../io'
import { Btn, Select } from '../../parts'
import { Section, useDesk } from '../Workspace'

// The check belongs to the application, not to the current shot. It can
// finish or be cancelled even after changing tabs.
type Check = { name: string; progress?: WorkProgress; stop?: () => void; report?: FlashReport; error?: string }
let current: Check = { name: '' }
const listeners = new Set<() => void>()
const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
function update(next: Check) {
  current = next
  listeners.forEach((f) => f())
}
async function scan(file: File) {
  if (current.progress) return
  const { name } = file
  try {
    const src = window.lilt!.filePath(file)
    if (!src) throw Error('请选择本机磁盘上的视频文件')
    update({ name })
    const result = await checkFlashFile(
      src,
      {},
      (stop) => update({ ...current, stop }),
      (progress) => update({ ...current, progress }),
    )
    update({ name, report: result })
  } catch (e) {
    update({ name, error: (e as Error).message })
  }
}
export function FlashFile({ disabled }: { disabled: boolean }) {
  const { name, stop, progress, report: r, error } = useSyncExternalStore(subscribe, () => current)
  const { pause } = useDesk()
  const [selected, set] = useState('0')
  const file = useRef<HTMLInputElement>(null)
  if (!window.lilt) return null
  const spans = r && [
    ...r.issues.map((q) => ({ ...q, kind: '复核' })),
    ...r.reviews.map((q) => ({ ...q, kind: '待看' })),
  ]
  const row = spans?.[Number(selected)]
  return (
    <Section title="成片闪光预检" actions={<Film size={16} />}>
      <input
        type="file"
        ref={file}
        hidden
        aria-label="外部成片文件"
        accept=".mp4,.mov,.m4v,.mkv,.avi,.webm"
        onChange={(e) => {
          const video = e.target.files?.[0]
          e.target.value = ''
          if (video) {
            pause()
            set('0')
            void scan(video)
          }
        }}
      />
      {name && (
        <b className="pEllipsis" title={name}>
          {name}
        </b>
      )}
      {progress ? (
        <>
          <progress aria-label="成片预检进度" max={1} value={progress.fraction} />
          <div className="row split">
            <small>
              {progress.stage} · {progress.frame} / {progress.total} 帧
            </small>
            <Btn onClick={() => stop?.()}>停止预检</Btn>
          </div>
        </>
      ) : (
        <Btn className="secondary" disabled={disabled} onClick={() => file.current?.click()}>
          选择外部视频检查
        </Btn>
      )}
      {error && <span role="alert">{error}</span>}
      {r && (
        <>
          <span role="status">
            {r.partial ? '中止 · 仅已检区间' : '已检'} {r.to - r.from} 帧 · {r.total} 处复核 · {r.reviewCount}{' '}
            处待看
          </span>
          <small>
            每秒峰值：滑窗 {r.flash.window.peak}，分区 {r.flash.peak}，红闪 {r.flash.red}
          </small>
          {row && spans && (
            <>
              <Select
                label="成片闪光区间"
                value={selected}
                onChange={set}
                options={spans.map((s, i) => [String(i), s.kind + ' · F' + s.frame + ' – ' + s.end])}
              />
              <small>
                {fmt(row.startSeconds, 3)} – {fmt(row.endSeconds, 3)} 秒 · 峰值 F{row.at} · {row.label}
              </small>
            </>
          )}
          <Btn
            onClick={() =>
              download(
                new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }),
                name + '.闪光预检.json',
              )
            }
          >
            <Download />
            保存预检报告
          </Btn>
        </>
      )}
      <small>{r?.notice ?? '本机 FFmpeg 逐帧检查，不导入工程。不能替代专业检测。'}</small>
    </Section>
  )
}
