import { useEffect, useId, useState } from 'react'
import { Num, Select } from './parts'
import { problem } from '../studio'
import type { RenderPrefs } from '../core/production/video'
import defaults from '../../desktop/video-defaults.json'

export function useVideoOptions() {
  const [saved, init] = useState<RenderPrefs>(defaults as RenderPrefs)
  const [next, set] = useState<RenderPrefs>()
  const value = next ?? saved
  useEffect(() => {
    let live = true
    window.lilt
      ?.movie('settings')
      .then((opt) => {
        if (live) init(opt as RenderPrefs)
      })
      .catch(problem)
    return () => {
      live = false
    }
  }, [])
  return {
    value,
    changed: !!next,
    update: (changes: Partial<RenderPrefs>) => set({ ...value, ...changes }),
    save: async () => {
      if (next) await window.lilt?.movie('settings', next)
    },
  }
}
export function VideoOptions({
  value,
  update,
  remember,
  mp4 = true,
}: ReturnType<typeof useVideoOptions> & { remember?: boolean; mp4?: boolean }) {
  const group = useId()
  return (
    <div className="pFields">
      <div className="fieldRow">
        <span>{remember ? '视频渲染默认值' : '视频渲染'}</span>
        <Select
          label="渲染设备"
          value={value.mode}
          options={[
            ['auto', '自动'],
            ['gpu', '用显卡'],
            ['cpu', '只用 CPU'],
          ]}
          onChange={(mode) => update({ mode })}
        />
      </div>
      <div className={mp4 ? 'pair' : 'row'}>
        <Num
          label="并行镜头数"
          prefix="并行"
          value={value.jobs}
          min={1}
          max={8}
          integer
          suffix="路"
          onChange={(jobs) => update({ jobs })}
        />
        {mp4 && (
          <Num
            label="视频画质值"
            prefix="画质"
            value={value.quality}
            min={8}
            max={36}
            integer
            onChange={(quality) => update({ quality })}
          />
        )}
      </div>
      {mp4 ? (
        <>
          <fieldset className="qualityPresets" aria-describedby={group + '-note'}>
            <legend>MP4 画质预设</legend>
            {(
              [
                ['日常', 22],
                ['成片', 12],
              ] as const
            ).map(([name, quality]) => (
              <label key={name} htmlFor={group + quality}>
                <input
                  id={group + quality}
                  name={group}
                  type="radio"
                  value={quality}
                  checked={value.quality === quality}
                  onChange={() => update({ quality })}
                />
                {name} <b>{quality}</b>
              </label>
            ))}
          </fieldset>
          <small className="muted" id={group + '-note'}>
            {value.quality === 22
              ? '日常兼顾清晰度和体积。成片保留更多细节，文件更大。'
              : value.quality === 12
                ? '成片适合大块平涂和细线，文件会更大。'
                : '自定义画质：数值越小越精细，文件越大。'}
          </small>
        </>
      ) : (
        <small className="muted">透明 MOV 使用 ProRes 4444。</small>
      )}
    </div>
  )
}
