import { useMemo, useState } from 'react'
import { Diamond, Trash2 } from 'lucide-react'
import { fmt, near, type Moment } from '../../core/model'
import { clipID, type SoundClip } from '../../core/production/data'
import { gainAt } from '../../core/production/gain'
import { dispatch, dispatchAsync } from '../../production'
import { notify } from '../../studio'
import { Btn, Num, Select } from '../parts'
import { Section, useDesk, Field } from './Workspace'
import { When } from './ink/kit'

function Dip({ id }: { id: string }) {
  const [level, setLevel] = useState(35)
  const [attack, lead] = useState(2)
  const [release, recover] = useState(6)
  const [threshold, setThreshold] = useState(1)
  const [busy, work] = useState(false)
  const dip = async () => {
    work(true)
    try {
      const r = await dispatchAsync(
        { op: 'duck', id, level: level / 100, attack, release, threshold: threshold / 100 },
        '音效避让',
      )
      if (r?.changed) notify('已为音乐写入可编辑的音量键')
    } finally {
      work(false)
    }
  }
  return (
    <details>
      <summary>音效响起时压低音乐</summary>
      <div className="inkBlock">
        <Field title="压到原音量">
          <Num label="避让音量比例" suffix="%" value={level} min={0} max={100} onChange={setLevel} />
        </Field>
        <div className="pair">
          <Num prefix="提前" label="压低提前量" suffix="帧" min={0.01} value={attack} onChange={lead} />
          <Num prefix="恢复" label="恢复时间" suffix="帧" min={0.01} value={release} onChange={recover} />
        </div>
        <Field title="音效峰值阈值">
          <Num
            label="音效峰值阈值"
            suffix="%"
            min={0}
            max={100}
            value={threshold}
            step={0.1}
            onChange={setThreshold}
          />
        </Field>
        <small>检测未静音的音效，保留低于目标音量的手动键。</small>
        <Btn disabled={busy} className="secondary" onClick={dip}>
          {busy ? '读取音效…' : '生成避让键'}
        </Btn>
      </div>
    </details>
  )
}

export function VolumeKeys({ item }: { item: SoundClip }) {
  const { p, time, view, seek } = useDesk()
  const [selected, bind] = useState<Moment>()
  const [ease, change] = useState<'linear' | 'smooth' | 'hold'>('linear')
  const [level, set] = useState<number>()
  const keys = item.gainKeys ?? []
  const current = keys.find((k) => near(k.t, time))
  const at = selected ?? current?.when ?? time
  const gain = level ?? gainAt(item, time) * 100
  const clock = useMemo(() => {
    if (item.clip !== '@film') return p
    const b = p.production,
      flat = b?.flat
    if (!b || !flat) return view
    return {
      ...view,
      production: {
        ...b,
        flat: { ...flat, beats: flat.film ? { [clipID(view)]: flat.film } : {}, songStarts: {} },
      },
    }
  }, [p, view, item.clip])
  const clear = () => {
    bind(undefined)
    set(undefined)
  }
  const write = () => {
    if (dispatch({ op: 'sound', id: item.id, gain: gain / 100, frame: at, ease })) clear()
  }
  return (
    <Section title="音量关键帧" actions={<small>{keys.length} 个键</small>}>
      <When value={at} scene={clock} label="音量落点" change={bind} />
      <div className="pair">
        <Num label="关键帧音量" prefix="音量" suffix="%" min={0} max={1600} value={gain} onChange={set} />
        <Select
          label="音量插值"
          value={ease}
          onChange={change}
          options={[
            ['linear', '线性'],
            ['smooth', '平滑'],
            ['hold', '保持'],
          ]}
        />
      </div>
      <Btn className="secondary" onClick={write}>
        <Diamond />
        写入音量键
      </Btn>
      {selected !== undefined && (
        <Btn className="textLink" onClick={clear}>
          改回当前帧
        </Btn>
      )}
      {keys.length > 0 && (
        <>
          <div className="row">
            <Select
              label="定位音量键"
              value={current ? String(current.t) : ''}
              options={[
                ['', '定位音量键'],
                ...keys.map(
                  (k) =>
                    [
                      String(k.t),
                      'F' +
                        fmt(k.t) +
                        (k.when && 'beat' in k.when ? ' · 拍 ' + fmt(k.when.beat) : '') +
                        '　' +
                        fmt(k.v * 100, 2) +
                        '%',
                    ] as const,
                ),
              ]}
              onChange={(s) => {
                if (!s) return
                const k = keys.find((q) => q.t === Number(s))!
                clear()
                seek(k.t)
                change(k.ease === 'smooth' || k.ease === 'hold' ? k.ease : 'linear')
              }}
            />
            <Btn
              icon
              title="删除当前音量键"
              disabled={!current}
              onClick={() => dispatch({ op: 'sound', id: item.id, removeKey: true, frame: time })}
            >
              <Trash2 />
            </Btn>
          </div>
          <small>波形上的标记对应音量键。已有键时，调整片段音量会在当前帧打键。</small>
          <Btn
            className="textLink"
            onClick={() => {
              if (dispatch({ op: 'sound', id: item.id, clearKeys: true, gain: gainAt(item, time) })) clear()
            }}
          >
            清除音量键，保持当前音量
          </Btn>
        </>
      )}
      {item.lane === 'music' && <Dip id={item.id} />}
    </Section>
  )
}
