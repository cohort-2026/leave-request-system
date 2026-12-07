import { useEffect, useMemo, useState } from 'react'
import { PageShell } from '../../../app/layouts/PageShell'
import { ApiError } from '../../../services/api'
import { Alert } from '../../../shared/components'
import { Select } from '../../../shared/components/Select'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  getCompanyLeaveTypes,
  type CompanyLeaveType,
} from '../leaveTypesApi'
import {
  confirmCycleClose,
  previewCycleClose,
  type CycleClosePreview,
} from '../cycleCloseApi'

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function formatDays(value: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
    value,
  )
}

export function CycleClosePage() {
  const currentYear = new Date().getFullYear()
  const years = [currentYear - 1, currentYear, currentYear + 1]
  const [leaveTypes, setLeaveTypes] = useState<CompanyLeaveType[]>([])
  const [typeId, setTypeId] = useState('')
  const [cycle, setCycle] = useState(String(currentYear - 1))
  const [preview, setPreview] = useState<CycleClosePreview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    let cancelled = false
    getCompanyLeaveTypes()
      .then((types) => {
        if (cancelled) return
        const carryTypes = types.filter(
          (type) => (type.carryOverCap ?? 0) > 0 && type.hasBalance !== false,
        )
        setLeaveTypes(carryTypes.length > 0 ? carryTypes : types)
        const annual = types.find(
          (type) => type.name.trim().toLocaleLowerCase() === 'annual',
        )
        setTypeId(String((annual ?? carryTypes[0] ?? types[0])?.id ?? ''))
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(getErrorMessage(error, 'Could not load leave types.'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const totals = useMemo(() => {
    if (!preview) return null
    return preview.rows.reduce(
      (sum, row) => ({
        unused: sum.unused + row.unused,
        carried: sum.carried + row.carried,
        forfeited: sum.forfeited + row.forfeited,
      }),
      { unused: 0, carried: 0, forfeited: 0 },
    )
  }, [preview])

  async function loadPreview() {
    const parsedTypeId = Number(typeId)
    const parsedCycle = Number(cycle)
    if (!Number.isInteger(parsedTypeId) || parsedTypeId <= 0) {
      setActionError('Choose a leave type.')
      return
    }
    setLoading(true)
    setActionError(null)
    setNotice(null)
    try {
      setPreview(await previewCycleClose(parsedTypeId, parsedCycle))
    } catch (error: unknown) {
      setPreview(null)
      setActionError(getErrorMessage(error, 'Could not load the dry run.'))
    } finally {
      setLoading(false)
    }
  }

  async function handleClose() {
    if (!preview) return
    setClosing(true)
    setActionError(null)
    try {
      const closed = await confirmCycleClose(preview.typeId, preview.cycle)
      setPreview(closed)
      setNotice(
        `Closed ${closed.typeName} ${closed.cycle}. Carried days expire on the dates shown.`,
      )
      setConfirmOpen(false)
    } catch (error: unknown) {
      setActionError(getErrorMessage(error, 'Could not close this cycle.'))
    } finally {
      setClosing(false)
    }
  }

  return (
    <PageShell title="Year-end close" eyebrow="Company admin">
      <p className="text-muted-foreground">
        Preview unused days, then close the cycle in one step. Carried days are
        capped and expire on the date shown. Always review the dry run first.
      </p>
      {loadError ? <Alert tone="error">{loadError}</Alert> : null}
      {actionError ? <Alert tone="error">{actionError}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}

      <Card>
        <CardHeader>
          <CardTitle>Dry run</CardTitle>
          <CardDescription>
            Choose the leave type and cycle year, then load who keeps days and
            who forfeits them.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Leave type"
              name="typeId"
              value={typeId}
              onChange={(event) => setTypeId(event.target.value)}
              disabled={loading}
            >
              <option value="">Select a type</option>
              {leaveTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </Select>
            <Select
              label="Cycle year"
              name="cycle"
              value={cycle}
              onChange={(event) => setCycle(event.target.value)}
              disabled={loading}
            >
              {years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </Select>
            <div className="flex items-end">
              <Button
                type="button"
                onClick={() => void loadPreview()}
                disabled={loading || !typeId}
              >
                {loading ? 'Loading…' : 'Load dry run'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {preview ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {preview.typeName} {preview.cycle}
            </CardTitle>
            <CardDescription>
              Cap {formatDays(preview.cap)} days · expiry {preview.expiryMonths}{' '}
              months after {preview.cycleEnd}
              {preview.closed ? ' · already closed' : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {totals ? (
              <p className="text-sm text-muted-foreground">
                {formatDays(totals.unused)} unused · {formatDays(totals.carried)}{' '}
                carried · {formatDays(totals.forfeited)} forfeited
              </p>
            ) : null}
            {preview.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nobody has a balance for this cycle.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    <TableHead>Unused</TableHead>
                    <TableHead>Carried</TableHead>
                    <TableHead>Forfeited</TableHead>
                    <TableHead>Expires</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((row) => (
                    <TableRow key={row.userId}>
                      <TableCell>
                        <div className="font-medium">{row.displayName}</div>
                        <div className="text-xs text-muted-foreground">
                          {row.email}
                        </div>
                      </TableCell>
                      <TableCell>{formatDays(row.unused)}</TableCell>
                      <TableCell>{formatDays(row.carried)}</TableCell>
                      <TableCell>{formatDays(row.forfeited)}</TableCell>
                      <TableCell>{row.expiresOn ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <Button
              type="button"
              className="w-fit"
              disabled={preview.closed || preview.rows.length === 0}
              onClick={() => setConfirmOpen(true)}
            >
              {preview.closed ? 'Already closed' : 'Close this cycle'}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this cycle?</AlertDialogTitle>
            <AlertDialogDescription>
              This posts carried and forfeited days for everyone in the dry run.
              You cannot close the same cycle twice.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={closing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={closing}
              onClick={(event) => {
                event.preventDefault()
                void handleClose()
              }}
            >
              {closing ? 'Closing…' : 'Confirm close'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  )
}
