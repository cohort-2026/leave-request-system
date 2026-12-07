import { useEffect, useMemo, useState } from 'react'
import { Download, ShieldCheck } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Alert, type CalendarMark } from '../../../shared/components'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { fetchCalendarMarks, isoDate } from '../../calendar/calendarApi'
import { listDepartments, type Department } from '../../people/departmentsApi'
import { listCompanyUsers, type PublicUser } from '../../people/pages/usersApi'
import {
  columnIndex,
  downloadCsv,
  parseCsv,
  toCsv,
  type CsvTable,
} from '../csv'
import {
  fetchReportCsv,
  getLeaveLiability,
  getReportSummary,
  type LeaveLiability,
  type ReportCsvKind,
  type ReportSummary,
} from '../reportsApi'

const zar = new Intl.NumberFormat('en-ZA', {
  style: 'currency',
  currency: 'ZAR',
})
const dayCount = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 1 })

const PREVIEW_ROW_LIMIT = 25

type ExportLogEntry = {
  id: string
  title: string
  rowCount: number
  time: string
  downloaded: boolean
}

type OffRow = {
  key: string
  name: string
  leaveType: string | null
  dates: string[]
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function monthLabel(month: string) {
  const [year, number] = month.split('-').map(Number)
  return new Date(year, number - 1, 1).toLocaleDateString('en-ZA', {
    month: 'long',
    year: 'numeric',
  })
}

function monthOptions(summary: ReportSummary | null, now: Date) {
  const months = new Set<string>()
  for (let offset = 0; offset < 12; offset += 1) {
    months.add(monthKey(new Date(now.getFullYear(), now.getMonth() - offset, 1)))
  }
  for (const row of summary?.byMonth ?? []) months.add(row.month)
  return [...months].sort().reverse()
}

function currentWeekBounds(now: Date) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  const toIso = (date: Date) =>
    isoDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
  return { from: toIso(monday), to: toIso(sunday) }
}

function formatDay(iso: string) {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year, month - 1, day).toLocaleDateString('en-ZA', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

function groupWhosOff(marks: CalendarMark[]): OffRow[] {
  const rows = new Map<string, OffRow>()

  for (const mark of marks) {
    if (mark.kind !== 'leave') continue
    if (mark.status === 'pending' || mark.status === 'pending_hr') continue

    const name = mark.personName ?? mark.label ?? 'Unknown'
    const key = `${mark.personId ?? name}:${mark.leaveType ?? ''}`
    const row = rows.get(key) ?? {
      key,
      name,
      leaveType: mark.leaveType ?? null,
      dates: [],
    }
    row.dates.push(mark.date)
    rows.set(key, row)
  }

  return [...rows.values()]
    .map((row) => ({ ...row, dates: [...new Set(row.dates)].sort() }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

function emailsInDepartment(people: PublicUser[], departmentId: number) {
  return new Set(
    people
      .filter((person) => person.departmentId === departmentId)
      .map((person) => person.email.toLowerCase()),
  )
}

function filterTable(
  table: CsvTable,
  kind: ReportCsvKind,
  month: string,
  emails: Set<string> | null,
): CsvTable {
  const filterByMonth = kind === 'payroll' && month !== 'all'
  const monthColumn = filterByMonth ? columnIndex(table, 'month') : -1
  const emailColumn = emails ? columnIndex(table, 'employee_email') : -1

  if ((filterByMonth && monthColumn < 0) || (emails && emailColumn < 0)) {
    throw new Error(
      'The report layout is not what this page expects, so it cannot be filtered. Choose all months and all departments, or ask a developer to check the report.',
    )
  }

  return {
    headers: table.headers,
    rows: table.rows.filter((row) => {
      if (filterByMonth && row[monthColumn] !== month) return false
      if (emails && !emails.has((row[emailColumn] ?? '').toLowerCase())) {
        return false
      }
      return true
    }),
  }
}

function StatCard({
  label,
  value,
  scope,
}: {
  label: string
  value: string
  scope: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">{scope}</CardContent>
    </Card>
  )
}

function BarRows({
  rows,
  highlight,
  emptyText,
}: {
  rows: { key: string; label: string; value: number }[]
  highlight?: string
  emptyText: string
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>
  }

  const max = Math.max(...rows.map((row) => row.value), 0)

  return (
    <ul className="grid gap-3">
      {rows.map((row) => {
        const dimmed = highlight !== undefined && row.key !== highlight
        return (
          <li key={row.key} className="grid gap-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className={cn(row.key === highlight && 'font-semibold')}>
                {row.label}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {dayCount.format(row.value)} {row.value === 1 ? 'day' : 'days'}
              </span>
            </div>
            <div className="h-2 rounded-full bg-muted" aria-hidden="true">
              <div
                className={cn(
                  'h-full rounded-full',
                  dimmed ? 'bg-primary/40' : 'bg-primary',
                )}
                style={{ width: `${max > 0 ? (row.value / max) * 100 : 0}%` }}
              />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function CsvPreview({ title, table }: { title: string; table: CsvTable }) {
  const shown = table.rows.slice(0, PREVIEW_ROW_LIMIT)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Last export</CardTitle>
        <CardDescription>{title}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {table.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No rows matched this selection.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {table.headers.map((header) => (
                    <TableHead key={header} className="capitalize">
                      {header.replace(/_/g, ' ')}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row, rowIndex) => (
                  <TableRow key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <TableCell key={cellIndex}>{cell}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {table.rows.length > shown.length ? (
          <p className="text-sm text-muted-foreground">
            Showing the first {shown.length} of {table.rows.length} rows. The
            downloaded file has all of them.
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export function ReportsPage() {
  const now = useMemo(() => new Date(), [])
  const week = useMemo(() => currentWeekBounds(now), [now])

  // Payroll runs for the month that just ended, so default to last month.
  const [month, setMonth] = useState(() =>
    monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
  )
  const [departmentId, setDepartmentId] = useState('all')

  const [summary, setSummary] = useState<ReportSummary | null>(null)
  const [liability, setLiability] = useState<LeaveLiability | null>(null)
  const [totalsLoading, setTotalsLoading] = useState(true)
  const [totalsError, setTotalsError] = useState<string | null>(null)

  const [departments, setDepartments] = useState<Department[]>([])
  const [people, setPeople] = useState<PublicUser[] | null>(null)

  const [marks, setMarks] = useState<CalendarMark[]>([])
  const [offLoading, setOffLoading] = useState(true)
  const [offError, setOffError] = useState<string | null>(null)

  const [exporting, setExporting] = useState<ReportCsvKind | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportLog, setExportLog] = useState<ExportLogEntry[]>([])
  const [preview, setPreview] = useState<{
    title: string
    table: CsvTable
  } | null>(null)

  useEffect(() => {
    let active = true

    Promise.all([getReportSummary(), getLeaveLiability()])
      .then(([nextSummary, nextLiability]) => {
        if (!active) return
        setSummary(nextSummary)
        setLiability(nextLiability)
      })
      .catch((error: unknown) => {
        if (active) {
          setTotalsError(errorMessage(error, 'Could not load the report totals.'))
        }
      })
      .finally(() => {
        if (active) setTotalsLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true

    Promise.allSettled([listDepartments(), listCompanyUsers()]).then(
      ([departmentsResult, peopleResult]) => {
        if (!active) return
        if (departmentsResult.status === 'fulfilled') {
          setDepartments(departmentsResult.value)
        }
        if (peopleResult.status === 'fulfilled') {
          setPeople(peopleResult.value)
        }
      },
    )

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setOffLoading(true)
    setOffError(null)

    fetchCalendarMarks({
      from: week.from,
      to: week.to,
      scope: 'company',
      departmentId: departmentId === 'all' ? null : Number(departmentId),
      viewerRole: 'company_admin',
    })
      .then((next) => {
        if (active) setMarks(next)
      })
      .catch((error: unknown) => {
        if (active) {
          setMarks([])
          setOffError(errorMessage(error, "Could not load who is off this week."))
        }
      })
      .finally(() => {
        if (active) setOffLoading(false)
      })

    return () => {
      active = false
    }
  }, [week, departmentId])

  const months = useMemo(() => monthOptions(summary, now), [summary, now])
  const whosOff = useMemo(() => groupWhosOff(marks), [marks])
  const departmentName =
    departmentId === 'all'
      ? null
      : (departments.find((item) => String(item.id) === departmentId)?.name ??
        null)

  const selectedMonth =
    month === 'all'
      ? null
      : (summary?.byMonth.find((row) => row.month === month) ?? null)
  const periodLabel = month === 'all' ? 'All time' : monthLabel(month)
  const approvedDays =
    month === 'all' ? (summary?.approvedDays ?? 0) : (selectedMonth?.approvedDays ?? 0)
  const unpaidDays =
    month === 'all' ? (summary?.unpaidDays ?? 0) : (selectedMonth?.unpaidDays ?? 0)

  async function exportCsv(kind: ReportCsvKind) {
    setExporting(kind)
    setExportError(null)
    setExportNotice(null)

    try {
      if (departmentId !== 'all' && people === null) {
        setExportError(
          "The department filter isn't available because people could not be loaded. Choose all departments or reload the page.",
        )
        return
      }

      const emails =
        departmentId === 'all' || people === null
          ? null
          : emailsInDepartment(people, Number(departmentId))

      // The server logs the export before it sends the file.
      const text = await fetchReportCsv(kind)
      const table = filterTable(parseCsv(text), kind, month, emails)

      const scope = [
        kind === 'payroll' ? periodLabel : 'Balances today',
        departmentName,
      ]
        .filter(Boolean)
        .join(' · ')
      const title = `${kind === 'payroll' ? 'Payroll CSV' : 'Balances CSV'} · ${scope}`
      const today = isoDate(now.getFullYear(), now.getMonth() + 1, now.getDate())
      const filename =
        kind === 'payroll'
          ? `payroll-${month === 'all' ? 'all-months' : month}.csv`
          : `balances-${today}.csv`
      const downloaded = table.rows.length > 0

      if (downloaded) downloadCsv(filename, toCsv(table))

      setPreview({ title, table })
      setExportLog((current) => [
        {
          id: `${Date.now()}-${kind}`,
          title,
          rowCount: table.rows.length,
          time: new Date().toLocaleTimeString('en-ZA', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          downloaded,
        },
        ...current,
      ])
      setExportNotice(
        downloaded
          ? `${title} downloaded (${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'}) and recorded in the audit log.`
          : `No rows matched ${scope}, so no file was downloaded. The export request was still recorded in the audit log.`,
      )
    } catch (error) {
      setExportError(errorMessage(error, 'Could not export this report.'))
    } finally {
      setExporting(null)
    }
  }

  return (
    <PageShell title="Reports">
      <Card>
        <CardHeader>
          <CardTitle>Filters</CardTitle>
          <CardDescription>
            Month and department apply to who is off and to the CSV exports.
            The totals and the liability card always cover the whole company.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="report-month">Month</Label>
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger id="report-month" className="w-52">
                <SelectValue placeholder="Choose a month" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All months</SelectItem>
                {months.map((value) => (
                  <SelectItem key={value} value={value}>
                    {monthLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="report-department">Department</Label>
            <Select value={departmentId} onValueChange={setDepartmentId}>
              <SelectTrigger id="report-department" className="w-52">
                <SelectValue placeholder="Choose a department" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All departments</SelectItem>
                {departments.map((department) => (
                  <SelectItem key={department.id} value={String(department.id)}>
                    {department.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {totalsError ? <Alert tone="error">{totalsError}</Alert> : null}

      {totalsLoading ? (
        <div className="grid gap-4 md:grid-cols-3">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      ) : summary ? (
        <div className="grid gap-4 md:grid-cols-3">
          <StatCard
            label="Approved leave days"
            value={dayCount.format(approvedDays)}
            scope={periodLabel}
          />
          <StatCard
            label="Unpaid leave days"
            value={dayCount.format(unpaidDays)}
            scope={periodLabel}
          />
          <StatCard
            label="Approved requests"
            value={String(summary.approvedRequestCount)}
            scope="All time"
          />
        </div>
      ) : null}

      {totalsLoading ? (
        <Skeleton className="h-56" />
      ) : liability ? (
        <Card>
          <CardHeader>
            <CardTitle>Leave liability</CardTitle>
            <CardDescription>
              Annual leave days available, multiplied by each employee's daily
              rate.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <p className="text-4xl font-semibold tabular-nums">
              {liability.totalLiabilityZar !== null
                ? zar.format(liability.totalLiabilityZar)
                : 'Not available'}
            </p>
            {liability.totalLiabilityZar === null ? (
              <p className="text-sm text-muted-foreground">
                {liability.employeesMissingDailyRate > 0
                  ? `${liability.employeesMissingDailyRate} ${
                      liability.employeesMissingDailyRate === 1
                        ? 'employee has'
                        : 'employees have'
                    } annual leave available but no daily rate, so a total cannot be calculated yet.`
                  : 'There are no active employees to calculate a liability for.'}
              </p>
            ) : null}
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">Annual leave days available</dt>
                <dd className="font-medium tabular-nums">
                  {dayCount.format(liability.annualLeaveDaysAvailable)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Employees</dt>
                <dd className="font-medium tabular-nums">
                  {liability.employeeCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">With a daily rate</dt>
                <dd className="font-medium tabular-nums">
                  {liability.employeesWithDailyRate}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Missing a daily rate</dt>
                <dd className="font-medium tabular-nums">
                  {liability.employeesMissingDailyRate}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Who is off this week</CardTitle>
          <CardDescription>
            {formatDay(week.from)} to {formatDay(week.to)}
            {departmentName ? ` · ${departmentName}` : ' · all departments'}.
            Approved leave only.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {offError ? <Alert tone="error">{offError}</Alert> : null}
          {offLoading ? (
            <Skeleton className="h-24" />
          ) : !offError && whosOff.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nobody is on approved leave this week.
            </p>
          ) : whosOff.length > 0 ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Leave type</TableHead>
                    <TableHead>When</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {whosOff.map((row) => {
                    const first = row.dates[0]
                    const last = row.dates[row.dates.length - 1]
                    return (
                      <TableRow key={row.key}>
                        <TableCell className="font-medium">{row.name}</TableCell>
                        <TableCell>{row.leaveType ?? '—'}</TableCell>
                        <TableCell>
                          {first === last
                            ? formatDay(first)
                            : `${formatDay(first)} to ${formatDay(last)}`}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {summary ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Days taken by leave type</CardTitle>
              <CardDescription>
                Approved working days, all time.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <BarRows
                rows={summary.byLeaveType.map((row) => ({
                  key: row.leaveType,
                  label: row.leaveType,
                  value: row.approvedDays,
                }))}
                emptyText="No approved leave has been recorded yet."
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Approved days by month</CardTitle>
              <CardDescription>
                The last 12 months with approved leave.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <BarRows
                rows={summary.byMonth.slice(-12).map((row) => ({
                  key: row.month,
                  label: monthLabel(row.month),
                  value: row.approvedDays,
                }))}
                highlight={month === 'all' ? undefined : month}
                emptyText="No approved leave has been recorded yet."
              />
            </CardContent>
          </Card>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Exports</CardTitle>
          <CardDescription>
            Payroll uses the month and department above. Balances use the
            department. Every download is recorded in the audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap gap-3">
            <Button
              disabled={exporting !== null}
              onClick={() => void exportCsv('payroll')}
            >
              <Download aria-hidden="true" />
              {exporting === 'payroll'
                ? 'Preparing payroll CSV…'
                : `Payroll CSV · ${periodLabel}`}
            </Button>
            <Button
              variant="outline"
              disabled={exporting !== null}
              onClick={() => void exportCsv('balances')}
            >
              <Download aria-hidden="true" />
              {exporting === 'balances'
                ? 'Preparing balances CSV…'
                : 'Balances CSV'}
            </Button>
          </div>

          {exportError ? <Alert tone="error">{exportError}</Alert> : null}
          {exportNotice ? <Alert tone="success">{exportNotice}</Alert> : null}

          {exportLog.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="text-sm font-semibold">Exported in this session</h3>
              <ul className="grid gap-2 text-sm">
                {exportLog.map((entry) => (
                  <li key={entry.id} className="flex items-start gap-2">
                    <ShieldCheck
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                    <span>
                      {entry.title} · {entry.rowCount}{' '}
                      {entry.rowCount === 1 ? 'row' : 'rows'} · {entry.time} ·{' '}
                      <span className="font-medium">
                        Logged{entry.downloaded ? '' : ', no file'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {preview ? <CsvPreview title={preview.title} table={preview.table} /> : null}
    </PageShell>
  )
}
