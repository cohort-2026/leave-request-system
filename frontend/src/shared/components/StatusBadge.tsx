/**
 * Usage: <StatusBadge status="pending" />
 */
import type { HTMLAttributes } from 'react'
import { Badge } from '../../components/ui/badge'
import { cn } from '../../lib/utils'

export type RequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'waiting'
  | 'pending_hr'

const labels: Record<RequestStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Declined',
  cancelled: 'Cancelled',
  waiting: 'Waiting',
  pending_hr: 'Awaiting HR',
}

const toneClass: Record<RequestStatus, string> = {
  pending: 'border-transparent bg-badge-pending text-warning hover:bg-badge-pending',
  approved: 'border-transparent bg-badge-approved text-success hover:bg-badge-approved',
  rejected: 'border-transparent bg-badge-rejected text-destructive hover:bg-badge-rejected',
  cancelled:
    'border-transparent bg-badge-waiting text-muted-foreground hover:bg-badge-waiting',
  waiting:
    'border-transparent bg-badge-pending-hr text-[color-mix(in_srgb,var(--color-leave-parental)_70%,var(--color-text))] hover:bg-badge-pending-hr',
  pending_hr:
    'border-transparent bg-badge-pending-hr text-[color-mix(in_srgb,var(--color-leave-parental)_70%,var(--color-text))] hover:bg-badge-pending-hr',
}

type StatusBadgeProps = {
  status: RequestStatus
  className?: string
} & Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'children'>

export function StatusBadge({
  status,
  className = '',
  ...rest
}: StatusBadgeProps) {
  return (
    <Badge
      variant="secondary"
      data-status={status}
      className={cn(toneClass[status], className)}
      {...rest}
    >
      {labels[status]}
    </Badge>
  )
}
