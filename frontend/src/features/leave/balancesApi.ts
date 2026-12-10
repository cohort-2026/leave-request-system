import { apiRequest } from '../../services/api'

export type LeaveBalance = {
  leaveTypeId: number | null
  leaveType: string
  entitled: number
  taken: number
  pending: number
  available: number | null
  hasBalance: boolean
  cycleLabel: string | null
  cycle: { start: string; end: string } | null
  accruedToDate: number
  availableFrom: string | null
  carryRemaining: number
  carryExpiresOn: string | null
  /** @deprecated alias of entitled */
  totalAllowance: number
  /** @deprecated alias of taken */
  usedDays: number
  /** @deprecated alias of available; 0 when unlimited */
  daysRemaining: number
  pendingDays: number
}

type LeaveBalancesResponse = {
  balances: LeaveBalance[]
}

type BalancePayload = {
  leaveTypeId?: unknown
  id?: unknown
  leave_type_id?: unknown
  leaveType?: unknown
  entitled?: unknown
  totalAllowance?: unknown
  total?: unknown
  taken?: unknown
  usedDays?: unknown
  used?: unknown
  pending?: unknown
  pendingDays?: unknown
  pending_days?: unknown
  reservedDays?: unknown
  available?: unknown
  daysRemaining?: unknown
  remainingDays?: unknown
  remaining?: unknown
  hasBalance?: unknown
  has_balance?: unknown
  cycleLabel?: unknown
  cycle_label?: unknown
  cycle?: unknown
  accruedToDate?: unknown
  accrued_to_date?: unknown
  availableFrom?: unknown
  available_from?: unknown
  carryRemaining?: unknown
  carry_remaining?: unknown
  carryExpiresOn?: unknown
  carry_expires_on?: unknown
}

function asDays(value: unknown, fallback = 0): number {
  if (value === undefined || value === null || value === '') return fallback
  const days = Number(value)
  return Number.isFinite(days) ? days : fallback
}

function asOptionalDays(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  const days = Number(value)
  return Number.isFinite(days) ? days : null
}

function asPositiveId(value: unknown): number | null {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

function asOptionalLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const label = value.trim()
  return label.length > 0 ? label : null
}

function asCycle(
  value: unknown,
): { start: string; end: string } | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as { start?: unknown; end?: unknown }
  const start = asOptionalLabel(record.start)
  const end = asOptionalLabel(record.end)
  return start && end ? { start, end } : null
}

export function mapLeaveBalance(
  row: BalancePayload | Record<string, unknown>,
): LeaveBalance {
  const leaveType = String(row.leaveType ?? '').trim()
  const entitled = asDays(row.entitled ?? row.totalAllowance ?? row.total)
  const taken = asDays(row.taken ?? row.usedDays ?? row.used)
  const pending = asDays(
    row.pending ?? row.pendingDays ?? row.pending_days ?? row.reservedDays,
  )
  const hasBalanceFlag = row.hasBalance ?? row.has_balance
  const availableRaw = asOptionalDays(row.available)
  const hasBalance =
    typeof hasBalanceFlag === 'boolean'
      ? hasBalanceFlag
      : availableRaw !== null
  const available = hasBalance
    ? (typeof availableRaw === 'number'
        ? availableRaw
        : asDays(row.daysRemaining ?? row.remainingDays ?? row.remaining))
    : null

  return {
    leaveTypeId: asPositiveId(row.leaveTypeId ?? row.id ?? row.leave_type_id),
    leaveType,
    entitled,
    taken,
    pending,
    available,
    hasBalance,
    cycleLabel: asOptionalLabel(row.cycleLabel ?? row.cycle_label),
    cycle: asCycle(row.cycle),
    accruedToDate: asDays(row.accruedToDate ?? row.accrued_to_date),
    availableFrom: asOptionalLabel(row.availableFrom ?? row.available_from),
    carryRemaining: asDays(row.carryRemaining ?? row.carry_remaining),
    carryExpiresOn: asOptionalLabel(row.carryExpiresOn ?? row.carry_expires_on),
    totalAllowance: entitled,
    usedDays: taken,
    daysRemaining: available ?? 0,
    pendingDays: pending,
  }
}

export async function getLeaveBalances(
  employeeUserId?: number,
): Promise<LeaveBalance[]> {
  const query =
    employeeUserId === undefined
      ? ''
      : `?employeeUserId=${encodeURIComponent(String(employeeUserId))}`
  const body = await apiRequest<LeaveBalance[] | LeaveBalancesResponse>(
    `/api/leave/balances${query}`,
  )
  const list = Array.isArray(body) ? body : body.balances ?? []
  return list.map(mapLeaveBalance).filter((row) => row.leaveType.length > 0)
}

export type BalanceLedgerKind =
  | 'grant'
  | 'accrual'
  | 'taken'
  | 'booked'
  | 'carry_in'
  | 'expire'
  | 'adjust'

export type BalanceLedgerEntry = {
  id: number
  kind: BalanceLedgerKind
  days: number
  effectiveOn: string
  note: string | null
}

export type BalanceLedger = {
  leaveTypeId: number | null
  leaveType: string
  employee: {
    id: number | null
    displayName: string
    employmentStartDate: string | null
  } | null
  cycle: { start: string; end: string } | null
  entries: BalanceLedgerEntry[]
}

type LedgerPayload = {
  leaveTypeId?: unknown
  leaveType?: unknown
  employee?: {
    id?: unknown
    displayName?: unknown
    employmentStartDate?: unknown
  } | null
  cycle?: unknown
  entries?: Array<{
    id?: unknown
    kind?: unknown
    days?: unknown
    effectiveOn?: unknown
    note?: unknown
  }>
}

const LEDGER_KINDS: BalanceLedgerKind[] = [
  'grant',
  'accrual',
  'taken',
  'booked',
  'carry_in',
  'expire',
  'adjust',
]

function asLedgerKind(value: unknown): BalanceLedgerKind | null {
  return typeof value === 'string' &&
    (LEDGER_KINDS as readonly string[]).includes(value)
    ? (value as BalanceLedgerKind)
    : null
}

export async function getBalanceEntries(
  typeId: number,
  employeeUserId?: number,
): Promise<BalanceLedger> {
  const query =
    employeeUserId === undefined
      ? ''
      : `?employeeUserId=${encodeURIComponent(String(employeeUserId))}`
  const body = await apiRequest<LedgerPayload>(
    `/api/balances/${typeId}/entries${query}`,
  )
  const entries = Array.isArray(body.entries)
    ? body.entries.flatMap((row) => {
        const kind = asLedgerKind(row.kind)
        const id = Number(row.id)
        const days = Number(row.days)
        const effectiveOn = asOptionalLabel(row.effectiveOn)
        if (!kind || !Number.isInteger(id) || !effectiveOn) return []
        return [
          {
            id,
            kind,
            days: Number.isFinite(days) ? days : 0,
            effectiveOn,
            note: asOptionalLabel(row.note),
          },
        ]
      })
    : []
  const employee = body.employee
  return {
    leaveTypeId: asPositiveId(body.leaveTypeId),
    leaveType: asOptionalLabel(body.leaveType) ?? '',
    employee: employee
      ? {
          id: asPositiveId(employee.id),
          displayName: asOptionalLabel(employee.displayName) ?? '',
          employmentStartDate: asOptionalLabel(employee.employmentStartDate),
        }
      : null,
    cycle: asCycle(body.cycle),
    entries,
  }
}
