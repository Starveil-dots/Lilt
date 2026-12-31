import { useState } from 'react'
import { Diamond, Trash2 } from 'lucide-react'
import type { Effect } from '../../core/production/data'
import { fxDefaults, fxFields, type ScreenType, type FXKey } from '../../core/production/effect-data'
import { fmt, near, type Moment } from '../../core/model'
import { value } from '../../core/motion'
import { dispatch } from '../../production'
import { Field, useDesk } from './Workspace'
import { When } from './ink/kit'
import { Btn, Num, Select } from '../parts'

export const fxLabel: Record<ScreenType, string> = {
  split: '色彩错位',
  tear: '横向撕裂',
  glow: '辉光',
  zoom: '径向模糊',
  motion: '运动模糊',
}
const info: Record<FXKey, [string, string?, number?, number?, boolean?]> = {
  distance: ['错位距离', 'px'],
  angle: ['错位方向', '°'],
  amplitude: ['幅度', 'px', 0],
  bandHeight: ['条带高度', 'px', 0.001],
  density: ['密度', '', 0, 1],
  seed: ['随机种子', '', undefined, undefined, true],
  radius: ['发光半径', 'px', 0],
  threshold: ['亮度阈值', '', 0, 1],
  strength: ['强度', '', 0],
  centerX: ['中心 X', 'px'],
  centerY: ['中心 Y', 'px'],
  shutter: ['快门角度', '°', 0, 360],
  samples: ['采样次数', '次', 1, 64, true],
}
export type FxValues = Partial<Record<FXKey, number>>
export function ScreenKeys({
  type,
  effect,
  patch,
  change,
}: {
  type: ScreenType
  effect?: Effect
  patch: FxValues
  change: (value: FxValues) => void
}) {
  const { p, time, seek } = useDesk()
  const keys = fxFields[type]
  const [channel, choose] = useState<FXKey>(keys[0])
  const [at, bind] = useState<Moment>()
  const [ease, setEase] = useState<'linear' | 'smooth' | 'hold'>('linear')
  const defaults = fxDefaults(p, type)
  const tr = effect?.parameters?.[channel]
  const knots = tr?.keys ?? []
  const keyNow = knots.find((k) => near(time, k.t))
  const when = at ?? keyNow?.when ?? time
  const read = (k: FXKey) => {
    const param = effect?.parameters?.[k]
    const v = param
      ? value(param, time, { frames: p.frames, loop: false })
      : effect
        ? defaults[k]
        : (patch[k] ?? defaults[k])
    return info[k][4] ? Math.round(v) : v
  }
  const set = (k: FXKey, n: number) => {
    if (!effect) return change({ ...patch, [k]: n })
    const keys = effect.parameters?.[k]?.keys
    const current = keys?.find((a) => near(a.t, time))
    dispatch({
      op: 'effect',
      id: effect.id,
      [k]: n,
      ...(keys?.length ? { frame: current?.when ?? time, ease: current?.ease } : {}),
    })
  }
  return (
    <>
      {keys.map((k) => {
        const [label, suffix, min, max, integer] = info[k]
        const limit = type === 'zoom' && k === 'strength' ? 1 : max
        return (
          <Field title={label} key={k}>
            <Num
              label={fxLabel[type] + ' · ' + label}
              suffix={suffix}
              min={min}
              max={limit}
              step={limit === 1 ? 0.01 : k === 'strength' ? 0.05 : 1}
              integer={integer}
              value={read(k)}
              onChange={(v) => set(k, v)}
            />
          </Field>
        )
      })}
      {type === 'motion' && <small>只取图层和机位的变换。单颗贴图的位移请在 c.sprite 里写 motion。</small>}
      {effect && (
        <>
          <small>参数即时生效。已有键的参数会在当前帧写键，种子默认保持。</small>
          <Field title="打键参数">
            <Select
              label="打键参数"
              value={channel}
              onChange={(k) => {
                choose(k)
                bind(undefined)
                setEase(k === 'seed' ? 'hold' : 'linear')
              }}
              options={keys.map((k) => [k, info[k][0]])}
            />
          </Field>
          <When value={when} label="特效落点" change={bind} />
          <div className="pair">
            <Select
              value={ease}
              label="特效插值"
              options={[
                ['linear', '线性'],
                ['smooth', '平滑'],
                ['hold', '保持'],
              ]}
              onChange={setEase}
            />
            <Btn
              className="accentGhost"
              onClick={() =>
                dispatch({ op: 'effect', id: effect.id, [channel]: read(channel), frame: when, ease })
              }
            >
              <Diamond />
              写入键
            </Btn>
          </div>
          {at !== undefined && (
            <Btn className="textLink" onClick={() => bind(undefined)}>
              改回当前帧
            </Btn>
          )}
          {knots.map((k) => (
            <div className="row split" key={k.t}>
              <Btn
                active={k === keyNow}
                onClick={() => {
                  seek(k.t)
                  bind(undefined)
                  setEase(k.ease === 'smooth' || k.ease === 'hold' ? k.ease : 'linear')
                }}
              >
                F{fmt(k.t)}
                {k.when && 'beat' in k.when ? ' · 拍 ' + fmt(k.when.beat) : ''}　{fmt(k.v)}
                {info[channel][1]}
              </Btn>
              <Btn
                icon
                title={'删除' + info[channel][0] + '键 F' + fmt(k.t)}
                onClick={() => dispatch({ op: 'effect', id: effect.id, channel, removeKey: true, frame: k.t })}
              >
                <Trash2 />
              </Btn>
            </div>
          ))}
        </>
      )}
    </>
  )
}
