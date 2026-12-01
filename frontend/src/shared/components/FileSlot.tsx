/**
 * Usage: <FileSlot label="Supporting file" name="attachment" />
 */
import type { InputHTMLAttributes } from 'react'
import { Input } from '../../components/ui/input'

type FileSlotProps = {
  label: string
  error?: string
  className?: string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'type'>

export function FileSlot({
  label,
  error,
  className = '',
  id,
  name,
  ...rest
}: FileSlotProps) {
  const inputId = id ?? name
  const classes = ['field', className].filter(Boolean).join(' ')

  return (
    <label className={classes} htmlFor={inputId}>
      {label}
      <Input id={inputId} name={name} type="file" {...rest} />
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  )
}
