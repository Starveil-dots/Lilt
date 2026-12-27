import { useEffect, useRef } from 'react'
import { fmt } from '../core/model'
import type { RenderPlan, SegmentPlan } from '../core/production/movie'

const reasons: Record<string, string> = {
  cold: '首次出片',
  hit: '缓存命中',
  shared: '本次共享',
  'same-output': '核对后画面相同',
  forced: '已选强制重渲',
  evicted: '缓存已淘汰',
  invalid: '缓存不完整',
  program: '程序变动',
  parameters: '参数变化',
  dependency: '依赖或素材变化',
  timeline: '时间或拍点变化',
  camera: '机位变化',
  settings: '编码或尺寸变化',
  subtitles: '字幕变化',
  composition: '合成变化',
  content: '画面内容变化',
}
export type Estimate = { name: string; plan: RenderPlan }
function Rows({ rows }: { rows: SegmentPlan[] }) {
  return (
    <ul className="planRows">
      {rows.map((r) => (
        <li key={r.shot + ':' + r.from}>
          <strong>{r.name}</strong>
          <span>
            {Number.isInteger(+fmt(r.filmFrom)) && Number.isInteger(+fmt(r.filmTo))
              ? 'F' + fmt(r.filmFrom) + ' – ' + fmt(r.filmTo - 1)
              : 'F[' + fmt(r.filmFrom) + ', ' + fmt(r.filmTo) + ')'}
          </span>
          <span>
            {r.reasons.map((key) => reasons[key] ?? key).join('、')}
            {r.changed.length ? ' · ' + r.changed.join('、') : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}
export function PlanView({ estimates }: { estimates: Estimate[] }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [estimates])
  return (
    <div className="shotEstimate" ref={box}>
      {estimates.map(({ name, plan }) => (
        <section key={name}>
          <h2>
            {name} · 重渲 {plan.encoded.length} 镜 / {plan.encodeFrames} 帧
          </h2>
          {!!plan.encoded.length && <Rows rows={plan.segments.filter((r) => !r.reused)} />}
          {!!plan.reuseFrames && (
            <details>
              <summary>可复用 {plan.reuseFrames} 帧 · 查看镜段</summary>
              <Rows rows={plan.segments.filter((r) => r.reused)} />
            </details>
          )}
        </section>
      ))}
    </div>
  )
}
