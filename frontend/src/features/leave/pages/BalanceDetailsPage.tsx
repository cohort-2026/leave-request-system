import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { PageShell } from '../../../app/layouts/PageShell'
import { useAuth } from '../../../app/providers/useAuth'
import { Alert, AlertDescription } from '../../../components/ui/alert'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '../../../components/ui/breadcrumb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table'
import { ApiError } from '../../../services/api'
import {
  adminUserPath,
  leavePolicyPath,
  paths,
} from '../../../shared/constants/paths'
import {
  getBalanceEntries,
  getLeaveBalances,
  type BalanceLedger,
  type BalanceLedgerKind,
  type LeaveBalance,
} from '../balancesApi'

const KIND_LABEL: Record<BalanceLedgerKind, string> = {
  grant: 'Grant',
  accrual: 'Accrual',
  taken: 'Taken',
  booked: 'Booked',
  carry_in: 'Carried in',
  expire: 'Expired',
  adjust: 'Adjustment',
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function formatDays(days: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
    days,
  )
}

function formatDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return value
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

function cycleSentence(cycle: { start: string; end: string } | null) {
  if (!cycle) return null
  return `${formatDate(cycle.start)} – ${formatDate(cycle.end)}`
}

function policySentence(balance: LeaveBalance): string {
  if (!balance.hasBalance) {
    return `${balance.leaveType} has no day limit.`
  }
  const days = `${formatDays(balance.entitled)} days this cycle`
  if (balance.accruedToDate > 0 && balance.accruedToDate < balance.entitled) {
    return `${days}, earned so far ${formatDays(balance.accruedToDate)}.`
  }
  return `${days}.`
}

function matchBalance(
  balances: LeaveBalance[],
  typeParam: string,
): LeaveBalance | null {
  const byId = balances.find((row) => String(row.leaveTypeId) === typeParam)
  if (byId) return byId
  const slug = typeParam.trim().toLowerCase()
  return (
    balances.find(
      (row) =>
        row.leaveType.trim().toLowerCase() === slug ||
        row.leaveType.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') === slug,
    ) ?? null
  )
}

function parseEmployeeUserId(value: string | null): number | undefined {
  if (!value) return undefined
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

function Tile({
  label,
  value,
  hint,
}: {
  label: string
  value: string
  hint?: string
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tracking-tight">{value}</CardTitle>
      </CardHeader>
      {hint ? (
        <CardContent>
          <p className="m-0 text-sm text-muted-foreground">{hint}</p>
        </CardContent>
      ) : null}
    </Card>
  )
}

export function BalanceDetailsPage() {
  const { session } = useAuth()
  const { type: typeParam } = useParams()
  const [searchParams] = useSearchParams()
  const employeeUserId = parseEmployeeUserId(searchParams.get('employeeUserId'))
  const viewingOther =
    employeeUserId !== undefined && employeeUserId !== session?.id

  const [balances, setBalances] = useState<LeaveBalance[]>([])
  const [ledger, setLedger] = useState<BalanceLedger | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!session || !typeParam) return
    let cancelled = false

    async function load() {
      try {
        setLoading(true)
        setError(null)
        const list = await getLeaveBalances(employeeUserId)
        if (cancelled) return
        setBalances(list)
        const match = matchBalance(list, typeParam ?? '')
        if (!match?.leaveTypeId) {
          setLedger(null)
          return
        }
        const entries = await getBalanceEntries(match.leaveTypeId, employeeUserId)
        if (!cancelled) setLedger(entries)
      } catch (loadError: unknown) {
        if (!cancelled) {
          setError(
            getErrorMessage(loadError, 'Could not load this balance.'),
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [session, typeParam, employeeUserId])

  const balance = useMemo(
    () => (typeParam ? matchBalance(balances, typeParam) : null),
    [balances, typeParam],
  )

  const stillToEarn =
    balance &&
    balance.hasBalance &&
    balance.entitled > balance.accruedToDate
      ? Math.round((balance.entitled - balance.accruedToDate) * 10) / 10
      : 0
  const takenAndBooked = balance
    ? Math.round((balance.taken + balance.pending) * 10) / 10
    : 0
  const cycleText = cycleSentence(balance?.cycle ?? ledger?.cycle ?? null)
  const employeeName =
    ledger?.employee?.displayName ||
    (viewingOther ? 'This person' : session?.displayName || 'You')
  const startDate =
    ledger?.employee?.employmentStartDate ?? session?.employmentStartDate
  const earned = ledger?.entries.reduce(
    (sum, entry) => sum + (entry.days > 0 ? entry.days : 0),
    0,
  ) ?? 0
  const used = ledger?.entries.reduce(
    (sum, entry) => sum + (entry.days < 0 ? entry.days : 0),
    0,
  ) ?? 0

  const title = balance ? `${balance.leaveType} leave` : 'Balance details'
  const backHref =
    viewingOther && employeeUserId
      ? adminUserPath(String(employeeUserId))
      : paths.home

  return (
    <PageShell
      title={title}
      eyebrow={employeeName}
      action={
        <div className="flex flex-wrap gap-2">
          {balance?.leaveTypeId ? (
            <Button asChild variant="outline">
              <Link to={leavePolicyPath(balance.leaveTypeId)}>Read policy</Link>
            </Button>
          ) : null}
          <Button asChild>
            <Link to={paths.leaveNew}>Request leave</Link>
          </Button>
        </div>
      }
    >
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to={backHref}>
                {viewingOther ? 'Person' : 'Home'}
              </Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>
              {balance?.leaveType ?? 'Balances'}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading balance details…</p>
      ) : !error && !balance ? (
        <p className="text-sm text-muted-foreground">
          That leave type was not found for this person.
        </p>
      ) : null}

      {!loading && balance ? (
        <>
          <p className="m-0 text-sm text-muted-foreground">
            {cycleText ? `Cycle ${cycleText}` : 'Current cycle'}
            {startDate ? ` · joined ${formatDate(startDate)}` : ''}
            {` · ${policySentence(balance)}`}
          </p>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Tile
              label="Available to book"
              value={
                balance.hasBalance
                  ? formatDays(balance.available ?? 0)
                  : 'No limit'
              }
              hint={
                stillToEarn > 0
                  ? `includes ${formatDays(stillToEarn)} still to earn this cycle`
                  : undefined
              }
            />
            <Tile
              label="Earned so far"
              value={
                balance.hasBalance
                  ? `${formatDays(balance.accruedToDate || balance.entitled)} of ${formatDays(balance.entitled)}`
                  : '—'
              }
              hint={
                stillToEarn > 0
                  ? `pro-rata for this cycle`
                  : balance.hasBalance
                    ? 'Full entitlement for this cycle'
                    : undefined
              }
            />
            <Tile
              label="Taken and booked"
              value={formatDays(takenAndBooked)}
              hint={`${formatDays(balance.taken)} taken · ${formatDays(balance.pending)} booked`}
            />
            <Tile
              label="Carries into next"
              value={formatDays(balance.carryRemaining)}
              hint={
                balance.carryExpiresOn
                  ? `expires ${formatDate(balance.carryExpiresOn)}`
                  : 'Unused days that already carried over'
              }
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>How this balance was built</CardTitle>
              <CardDescription>Ledger · newest first</CardDescription>
            </CardHeader>
            <CardContent>
              {!ledger || ledger.entries.length === 0 ? (
                <p className="m-0 text-sm text-muted-foreground">
                  No ledger rows for this cycle yet.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>What happened</TableHead>
                      <TableHead className="text-right">Earned</TableHead>
                      <TableHead className="text-right">Used</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ledger.entries.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell>{formatDate(entry.effectiveOn)}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">
                              {KIND_LABEL[entry.kind]}
                            </Badge>
                            <span>
                              {entry.note ?? KIND_LABEL[entry.kind]}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          {entry.days > 0 ? `+${formatDays(entry.days)}` : ''}
                        </TableCell>
                        <TableCell className="text-right">
                          {entry.days < 0 ? formatDays(entry.days) : ''}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell colSpan={2}>Total this cycle</TableCell>
                      <TableCell className="text-right">
                        {formatDays(earned)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatDays(used)}
                      </TableCell>
                    </TableRow>
                  </TableFooter>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </PageShell>
  )
}
