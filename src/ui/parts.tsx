import { useEffect, useRef, useState, useId, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { flushSync } from 'react-dom'
import { X, Diamond, ChevronDown } from 'lucide-react'
import { fmt, clamp } from '../core/model'
import { beginGroup, endGroup, modal } from '../studio'

export function Btn({
  title,
  children,
  className = '',
  active,
  icon = false,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; icon?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={icon ? title : undefined}
      aria-pressed={active}
      className={['btn', icon ? 'icon' : '', active ? 'active' : '', className].join(' ')}
      {...rest}
    >
      {children}
    </button>
  )
}
export function Separator() {
  return <span aria-hidden="true" className="separator" />
}
export function Dialog({
  title,
  children,
  onClose = noModal,
  cls = '',
  locked = false,
}: {
  title: string
  children: ReactNode
  onClose?: () => void
  cls?: string
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId()
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={cls}
      aria-labelledby={id}
      onCancel={(e) => {
        if (locked) e.preventDefault()
      }}
      onClose={() => {
        if (ref.current && !locked) onClose()
      }}
    >
      <div className="dialogHead">
        <h1 id={id}>{title}</h1>
        {!locked && (
          <Btn icon title="关闭" onClick={onClose}>
            <X />
          </Btn>
        )}
      </div>
      {children}
    </dialog>
  )
}
const noModal = () => modal()
type NumProps = {
  value: number
  onChange: (n: number) => void
  label: string
  prefix?: ReactNode
  suffix?: string
  min?: number
  max?: number
  step?: number
  digits?: number
  disabled?: boolean
  onFocus?: () => void
  className?: string
  integer?: boolean
}
export function Num({
  value,
  onChange,
  label,
  prefix,
  suffix,
  min = -Infinity,
  max = Infinity,
  step = 1,
  digits = 6,
  disabled,
  onFocus,
  className = '',
  integer = false,
}: NumProps) {
  const [text, setText] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const canceled = useRef(false)
  const change = (v: number) => {
    if (Number.isFinite(v)) onChange(clamp(integer ? Math.round(v) : v, min, max))
  }
  const finish = () => {
    if (!canceled.current && text?.trim() !== '' && text !== undefined && Number(text) !== value)
      change(Number(text))
    setText(undefined)
    canceled.current = false
    endGroup()
  }
  return (
    <label
      className={'num ' + className}
      title={label + '：' + value + (disabled ? '' : ' · Shift ×10 / Alt ×0.01')}
    >
      {prefix !== undefined && <span>{prefix}</span>}
      <input
        ref={input}
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={text ?? fmt(value, digits)}
        disabled={disabled}
        onFocus={(e) => {
          // Expanding rounded display text also resets the native selection.
          // Commit that expansion before selecting, so typing replaces the value.
          flushSync(() => {
            beginGroup()
            setText(String(value))
            onFocus?.()
          })
          e.currentTarget.select()
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            canceled.current = true
            e.currentTarget.blur()
            e.stopPropagation()
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const delta = step * (e.shiftKey ? 10 : e.altKey ? 0.01 : 1) * (e.key === 'ArrowUp' ? 1 : -1)
            const v = clamp(Number(((Number(text) || 0) + delta).toPrecision(14)), min, max)
            setText(String(v))
            change(v)
          }
        }}
      />
      {suffix && <span>{suffix}</span>}
    </label>
  )
}
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 0.1,
  label,
  onChange,
  disabled = false,
}: Pick<NumProps, 'value' | 'label' | 'onChange' | 'min' | 'max' | 'step' | 'disabled'>) {
  const fill = clamp(((value - min) / (max - min)) * 100, 0, 100)
  return (
    <input
      className="range"
      disabled={disabled}
      type="range"
      aria-label={label}
      value={clamp(value, min, max)}
      min={min}
      max={max}
      step={step}
      style={{ background: `linear-gradient(90deg,var(--mint) ${fill}%,var(--rail) ${fill}%)` }}
      onPointerDown={beginGroup}
      onPointerUp={endGroup}
      onPointerCancel={endGroup}
      onBlur={endGroup}
      onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
    />
  )
}
export function KeyButton({
  title,
  keyed,
  current,
  onClick,
  disabled,
}: {
  title: string
  keyed: boolean
  current: boolean
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <Btn
      icon
      title={(current ? '移除' : '插入') + title + '关键帧'}
      className={'keyButton ' + (keyed ? 'keyed' : '')}
      disabled={disabled}
      onClick={onClick}
    >
      <Diamond size={12} fill={current ? 'currentColor' : 'transparent'} strokeWidth={2.2} />
    </Btn>
  )
}
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className = '',
  disabled,
}: {
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (v: T) => void
  label: string
  className?: string
  disabled?: boolean
}) {
  return (
    <label className={'select ' + className} title={label}>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map(([v, name]) => (
          <option value={v} key={v}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" size={13} />
    </label>
  )
}
export function Color({
  color,
  label,
  onChange,
}: {
  color: string
  label: string
  onChange: (s: string) => void
}) {
  const full = color.length <= 5 ? '#' + [...color.slice(1)].map((s) => s + s).join('') : color
  return (
    <label className="swatch" title={label + ' ' + color} style={{ backgroundColor: color }}>
      <input
        type="color"
        aria-label={label}
        value={full.slice(0, 7)}
        onChange={(e) => onChange(e.target.value + full.slice(7))}
      />
    </label>
  )
}
