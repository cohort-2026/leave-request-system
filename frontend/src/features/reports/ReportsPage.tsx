import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { PageShell } from '../../app/layouts/PageShell'
import { useAuth } from '../../app/providers/useAuth'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card'
import { Progress } from '../../components/ui/progress'
import { Skeleton } from '../../components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table'
import { ApiError } from '../../services/api'
import { Select } from '../../shared/components/Select'
import type { CalendarMark } from '../../shared/components'
import { fetchCalendarMarks } from '../calendar/calendarApi'
import { listDepartments, type Department } from '../people/departmentsApi'
import {
  downloadReportCsv,
  getReportsLiability,
  getReportsSummary,
  type ReportsLiability,
  type ReportsSummary,
} from './reportsApi'

type AwayRequest = {
  id: string
  personName: string
  leaveType: string
  startDate: string
  endDate: string
}

type AwayRequestState = {
  department: string
  userId: number
  requests: AwayRequest[]
  error: string | null
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function isoDate(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function currentWeekRange() {
  const start = new Date()
  start.setHours(12, 0, 0, 0)
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  return { from: isoDate(start), to: isoDate(end) }
}

function groupAwayRequests(marks: CalendarMark[]): AwayRequest[] {
  const requests = new Map<string, AwayRequest>()
  for (const mark of marks) {
    if (
      mark.kind !== 'leave' ||
      mark.status !== 'approved' ||
      !mark.personName
    ) {
      continue
    }
    const key =
      mark.leaveRequestId == null
        ? `${mark.personId ?? mark.personName}:${mark.leaveType ?? 'leave'}`
        : String(mark.leaveRequestId)
    const current = requests.get(key)
    if (current) {
      current.startDate = current.startDate < mark.date ? current.startDate : mark.date
      current.endDate = current.endDate > mark.date ? current.endDate : mark.date
      continue
    }
    requests.set(key, {
      id: key,
      personName: mark.personName,
      leaveType: mark.leaveType ?? 'Leave',
      startDate: mark.date,
      endDate: mark.date,
    })
  }
  return [...requests.values()].sort(
    (left, right) =>
      left.startDate.localeCompare(right.startDate) ||
      left.personName.localeCompare(right.personName),
  )
}

function displayDate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day).toLocaleDateString('en-ZA', {
    day: 'numeric',
    month: 'short',
  })
}

function displayRange(start: string, end: string) {
  return start === end
    ? displayDate(start)
    : `${displayDate(start)} – ${displayDate(end)}`
}

function displayMonth(value: string) {
  const [year, month] = value.split('-').map(Number)
  return new Date(year, month - 1, 1).toLocaleDateString('en-ZA', {
    month: 'long',
    year: 'numeric',
  })
}

function formatDays(days: number) {
  return String(Number(days.toFixed(1)))
}

function formatMoney(value: number) {
  return new Intl.NumberFormat('en-ZA', {
    style: 'currency',
    currency: 'ZAR',
    maximumFractionDigits: 2,
  }).format(value)
}

function ReportSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-4">
      <span className="sr-only" role="status">
        Loading reports
      </span>
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  )
}

function LiabilityCard({ liability }: { liability: ReportsLiability }) {
  const liabilityText =
    liability.totalLiabilityZar === null
      ? 'Unavailable'
      : formatMoney(liability.totalLiabilityZar)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Annual leave liability</CardTitle>
        <CardDescription>
          Available annual leave days multiplied by daily rates
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div>
          <p className="text-3xl font-semibold tracking-tight">{liabilityText}</p>
          {liability.totalLiabilityZar === null ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {liability.employeesMissingDailyRate} employees with available
              leave have no daily rate configured.
            </p>
          ) : null}
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className="text-xs text-muted-foreground">Annual days available</dt>
            <dd className="font-medium">{formatDays(liability.annualLeaveDaysAvailable)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Employees</dt>
            <dd className="font-medium">{liability.employeeCount}</dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  )
}

export function ReportsPage() {
  const { session } = useAuth()
  const [summary, setSummary] = useState<ReportsSummary | null>(null)
  const [liability, setLiability] = useState<ReportsLiability | null>(null)
  const [departments, setDepartments] = useState<Department[]>([])
  const [selectedDepartment, setSelectedDepartment] = useState('all')
  const [selectedMonth, setSelectedMonth] = useState('all')
  const [awayState, setAwayState] = useState<AwayRequestState | null>(null)
  const [loading, setLoading] = useState(true)
  const [reportError, setReportError] = useState<string | null>(null)
  const [departmentError, setDepartmentError] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'payroll' | 'balances' | null>(null)
  const isAwayStateCurrent =
    awayState?.department === selectedDepartment &&
    awayState.userId === session?.id
  const awayLoading = !isAwayStateCurrent
  const awayRequests = isAwayStateCurrent ? awayState.requests : []
  const awayError = isAwayStateCurrent ? awayState.error : null

  useEffect(() => {
    let active = true
    Promise.all([getReportsSummary(), getReportsLiability()])
      .then(([loadedSummary, loadedLiability]) => {
        if (!active) return
        setSummary(loadedSummary)
        setLiability(loadedLiability)
      })
      .catch((error: unknown) => {
        if (active) {
          setReportError(getErrorMessage(error, 'Could not load reports.'))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    listDepartments()
      .then((rows) => {
        if (active) setDepartments(rows)
      })
      .catch((error: unknown) => {
        if (active) {
          setDepartmentError(
            getErrorMessage(error, 'Department filtering is unavailable.'),
          )
        }
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!session) return
    let active = true
    const range = currentWeekRange()
    const departmentId =
      selectedDepartment === 'all' ? null : Number(selectedDepartment)

    fetchCalendarMarks({
      ...range,
      scope: 'company',
      departmentId,
      viewerId: session.id,
      viewerRole: session.role,
    })
      .then((marks) => {
        if (active) {
          setAwayState({
            department: selectedDepartment,
            userId: session.id,
            requests: groupAwayRequests(marks),
            error: null,
          })
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setAwayState({
            department: selectedDepartment,
            userId: session.id,
            requests: [],
            error: getErrorMessage(error, 'Could not load leave this week.'),
          })
        }
      })

    return () => {
      active = false
    }
  }, [selectedDepartment, session])

  const months = useMemo(
    () => [...(summary?.byMonth ?? [])].sort((a, b) => b.month.localeCompare(a.month)),
    [summary],
  )
  const monthSummary = useMemo(() => {
    if (!summary) return null
    if (selectedMonth === 'all') {
      return {
        approvedDays: summary.approvedDays,
        unpaidDays: summary.unpaidDays,
      }
    }
    const month = summary.byMonth.find((row) => row.month === selectedMonth)
    return month
      ? { approvedDays: month.approvedDays, unpaidDays: month.unpaidDays }
      : { approvedDays: 0, unpaidDays: 0 }
  }, [selectedMonth, summary])
  const maxTypeDays = Math.max(
    1,
    ...(summary?.byLeaveType ?? []).map((row) => row.approvedDays),
  )

  async function handleExport(kind: 'payroll' | 'balances') {
    setExporting(kind)
    try {
      await downloadReportCsv(kind)
      toast.success(
        `${kind === 'payroll' ? 'Payroll' : 'Balances'} CSV downloaded. Export logged.`,
      )
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Could not download the report.'))
    } finally {
      setExporting(null)
    }
  }

  return (
    <PageShell title="Reports" eyebrow="Company admin">
      <div className="grid gap-5">
        <Alert>
          <AlertDescription>
            Report views and CSV downloads are recorded in the export audit log.
            Department filtering applies to the weekly leave list only. Site
            filtering and employee-level balance data are not available from
            the current report API. CSV exports are unfiltered: they include
            the whole company and all available months.
          </AlertDescription>
        </Alert>

        {reportError ? (
          <Alert variant="destructive">
            <AlertDescription>{reportError}</AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Report filters</CardTitle>
            <CardDescription>
              Month filters the monthly totals; department filters who is away this week.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Month"
              name="report-month"
              value={selectedMonth}
              onChange={(event) => setSelectedMonth(event.target.value)}
              disabled={!summary}
            >
              <option value="all">All months</option>
              {months.map((row) => (
                <option key={row.month} value={row.month}>
                  {displayMonth(row.month)}
                </option>
              ))}
            </Select>
            <Select
              label="Department (weekly leave)"
              name="report-department"
              value={selectedDepartment}
              onChange={(event) => setSelectedDepartment(event.target.value)}
              disabled={Boolean(departmentError)}
            >
              <option value="all">All departments</option>
              {departments.map((department) => (
                <option key={department.id} value={String(department.id)}>
                  {department.name}
                </option>
              ))}
            </Select>
            <Select label="Site" name="report-site" value="unavailable" disabled>
              <option value="unavailable">Site filtering unavailable</option>
            </Select>
            {departmentError ? (
              <p className="text-sm text-destructive sm:col-span-3">
                {departmentError}
              </p>
            ) : null}
          </CardContent>
        </Card>

        {loading ? (
          <ReportSkeleton />
        ) : (
          <>
            <div className="grid gap-4 lg:grid-cols-2">
              {liability ? (
                <LiabilityCard liability={liability} />
              ) : (
                <Card>
                  <CardHeader>
                    <CardTitle>Annual leave liability</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm text-muted-foreground">
                      Liability details are unavailable.
                    </p>
                  </CardContent>
                </Card>
              )}
              <Card>
                <CardHeader>
                  <CardTitle>Days taken</CardTitle>
                  <CardDescription>
                    {selectedMonth === 'all'
                      ? 'Approved leave in all reported months'
                      : displayMonth(selectedMonth)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">Approved days</span>
                    <strong>{monthSummary ? formatDays(monthSummary.approvedDays) : 'Unavailable'}</strong>
                  </div>
                  <Progress
                    value={
                      monthSummary && monthSummary.approvedDays > 0
                        ? (monthSummary.unpaidDays / monthSummary.approvedDays) * 100
                        : 0
                    }
                    aria-label="Unpaid leave days as a share of approved leave"
                    className="h-2"
                  />
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">Approved unpaid days</span>
                    <strong>{monthSummary ? formatDays(monthSummary.unpaidDays) : 'Unavailable'}</strong>
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Days taken by leave type</CardTitle>
                  <CardDescription>
                    Company-wide totals; this API does not break these down by month or department.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {summaryErrorMessage(summary) ? (
                    <p className="text-sm text-muted-foreground">
                      {summaryErrorMessage(summary)}
                    </p>
                  ) : (
                    <div className="grid gap-4">
                      {(summary?.byLeaveType ?? []).map((row) => (
                        <div key={row.leaveType} className="grid gap-2">
                          <div className="flex justify-between gap-3">
                            <span>{row.leaveType}</span>
                            <Badge variant="secondary">
                              {formatDays(row.approvedDays)} days
                            </Badge>
                          </div>
                          <Progress
                            value={(row.approvedDays / maxTypeDays) * 100}
                            aria-label={`${row.leaveType} approved days`}
                          />
                        </div>
                      ))}
                      {summary && summary.byLeaveType.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No approved leave was reported.
                        </p>
                      ) : null}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Monthly totals</CardTitle>
                  <CardDescription>
                    {selectedMonth === 'all'
                      ? 'Approved and unpaid leave by month'
                      : `Showing ${displayMonth(selectedMonth)}`}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {summary ? (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Month</TableHead>
                          <TableHead className="text-right">Approved days</TableHead>
                          <TableHead className="text-right">Unpaid days</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {months
                          .filter(
                            (row) =>
                              selectedMonth === 'all' || row.month === selectedMonth,
                          )
                          .map((row) => (
                            <TableRow key={row.month}>
                              <TableCell>{displayMonth(row.month)}</TableCell>
                              <TableCell className="text-right">
                                {formatDays(row.approvedDays)}
                              </TableCell>
                              <TableCell className="text-right">
                                {formatDays(row.unpaidDays)}
                              </TableCell>
                            </TableRow>
                          ))}
                        {months.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={3} className="text-muted-foreground">
                              No monthly leave data is available.
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </TableBody>
                    </Table>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Monthly totals are unavailable.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle>Who’s off this week</CardTitle>
                <CardDescription>
                  Approved leave only · {displayDate(currentWeekRange().from)} –{' '}
                  {displayDate(currentWeekRange().to)}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {awayError ? (
                  <p className="text-sm text-destructive">{awayError}</p>
                ) : awayLoading ? (
                  <div aria-busy="true" className="grid gap-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : awayRequests.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No one is away this week for the selected department.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Employee</TableHead>
                        <TableHead>Leave type</TableHead>
                        <TableHead>Dates</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {awayRequests.map((request) => (
                        <TableRow key={request.id}>
                          <TableCell className="font-medium">
                            {request.personName}
                          </TableCell>
                          <TableCell>{request.leaveType}</TableCell>
                          <TableCell>
                            {displayRange(request.startDate, request.endDate)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Payroll export</CardTitle>
                  <CardDescription>
                    Download approved leave and unpaid-day deductions as a UTF-8 CSV.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button
                    type="button"
                    disabled={exporting !== null}
                    onClick={() => void handleExport('payroll')}
                  >
                    {exporting === 'payroll' ? 'Preparing…' : 'Download payroll CSV'}
                  </Button>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Balances export</CardTitle>
                  <CardDescription>
                    Download employee leave balances. Detailed balance rows are
                    provided in this export, not the current report summary API.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={exporting !== null}
                    onClick={() => void handleExport('balances')}
                  >
                    {exporting === 'balances' ? 'Preparing…' : 'Download balances CSV'}
                  </Button>
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </div>
    </PageShell>
  )
}

function summaryErrorMessage(summary: ReportsSummary | null) {
  return summary === null ? 'Leave type totals are unavailable.' : null
}
