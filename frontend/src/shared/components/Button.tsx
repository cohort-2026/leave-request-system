/**
 * Usage: <Button variant="primary" type="submit">Sign in</Button>
 *
 * Thin wrapper around the shared shadcn Button so auth and app screens
 * share the same shape, colour, and focus styles.
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import {
  Button as UiButton,
  type ButtonVariantProps,
} from '../../components/ui/button'

export type ButtonVariant = 'primary' | 'secondary' | 'danger'

const variantMap: Record<ButtonVariant, NonNullable<ButtonVariantProps['variant']>> = {
  primary: 'default',
  secondary: 'outline',
  danger: 'destructive',
}

type ButtonProps = {
  variant?: ButtonVariant
  className?: string
  children: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>

export function Button({
  variant = 'primary',
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <UiButton
      type={type}
      variant={variantMap[variant]}
      className={className}
      {...rest}
    >
      {children}
    </UiButton>
  )
}
