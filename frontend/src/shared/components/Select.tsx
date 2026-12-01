/**
 * Usage: <Select label="Leave type" name="leaveType"><option>Annual</option></Select>
 */
import type { ReactNode, SelectHTMLAttributes } from 'react'
import { cn } from '../../lib/utils'

type SelectProps = {
  label: string
  error?: string
  className?: string
  children: ReactNode
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className'>

export function Select({
  label,
  error,
  className = '',
  id,
  name,
  children,
  ...rest
}: SelectProps) {
  const selectId = id ?? name
  const classes = ['field', className].filter(Boolean).join(' ')

  return (
    <label className={classes} htmlFor={selectId}>
      {label}
      <select
        id={selectId}
        name={name}
        data-slot="select"
        className={cn(
          'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm',
        )}
        aria-invalid={error ? true : undefined}
        {...rest}
      >
        {children}
      </select>
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  )
}
