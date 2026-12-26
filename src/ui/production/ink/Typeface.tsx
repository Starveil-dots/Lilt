import { useEffect, useState } from 'react'
import { problem } from '../../../studio'
import { Select, Num } from '../../parts'
import { Field } from '../Workspace'
let fonts: Promise<{ name: string; id: string }[]> | undefined
export function Font({
  current,
  set,
  backup = false,
}: {
  current: string
  set: (id: string) => void
  backup?: boolean
}) {
  const [options, list] = useState<{ name: string; id: string }[]>([])
  useEffect(() => {
    if (window.lilt) (fonts ??= window.lilt.fonts('list')).then(list).catch(problem)
  }, [])
  return (
    <Field title={backup ? '补字字体' : '字体'}>
      <Select
        label={backup ? '补字字体' : '轮廓字体'}
        value={current}
        onChange={set}
        options={[
          ...(backup ? [['', '不替换缺字'] as const] : []),
          ...(!current || options.some((q) => q.id === current) ? [] : [[current, current] as const]),
          ...options.map((v) => [v.id, v.name] as const),
        ]}
      />
    </Field>
  )
}

export function Typeface({
  font,
  setFont,
  weight,
  bold,
  fallback,
  substitute,
}: {
  font: string
  setFont: (v: string) => void
  weight?: number
  bold: (k: number | undefined) => void
  fallback: string
  substitute: (v: string) => void
}) {
  const [axis, range] = useState<{ min: number; max: number; default: number } | null>(null)

  useEffect(() => {
    let live = true
    void window.lilt
      ?.fonts('axes', font)
      .then((q) => {
        if (live) range(q)
      })
      .catch(() => {
        if (live) range(null)
      })
    return () => {
      live = false
    }
  }, [font])

  return (
    <>
      {' '}
      <Font
        current={font}
        set={(id) => {
          setFont(id)
          bold(undefined)
        }}
      />
      {axis && (
        <Num
          label="可变字体字重"
          prefix="字重"
          min={axis.min}
          max={axis.max}
          value={weight ?? axis.default}
          onChange={bold}
        />
      )}
      <Font current={fallback} set={substitute} backup />
    </>
  )
}
