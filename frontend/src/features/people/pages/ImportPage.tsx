import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import { Download } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Alert, Button, FileSlot } from '../../../shared/components'
import { Badge } from '../../../components/ui/badge'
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
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table'
import { cn } from '../../../lib/utils'
import { listDepartments } from '../departmentsApi'
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  TEMPLATE_CSV,
  commitRoster,
  previewRoster,
  rowIsReady,
  type CommitResult,
  type RosterPreview,
} from '../rosterImport'
import { listCompanyUsers } from './usersApi'

type Lookups = {
  existingEmails: ReadonlySet<string>
  departmentNames: ReadonlySet<string> | null
  usersLoaded: boolean
}

function downloadTemplate() {
  const blob = new Blob([`﻿${TEMPLATE_CSV}\r\n`], {
    type: 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'staff-import-template.csv'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

export function ImportPage() {
  const [lookups, setLookups] = useState<Lookups | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [fileKey, setFileKey] = useState(0)
  const [preview, setPreview] = useState<RosterPreview | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [committing, setCommitting] = useState(false)
  const [result, setResult] = useState<CommitResult | null>(null)

  useEffect(() => {
    let active = true

    Promise.allSettled([listCompanyUsers(), listDepartments()]).then(
      ([usersResult, departmentsResult]) => {
        if (!active) return
        setLookups({
          existingEmails:
            usersResult.status === 'fulfilled'
              ? new Set(usersResult.value.map((user) => user.email.toLowerCase()))
              : new Set(),
          departmentNames:
            departmentsResult.status === 'fulfilled'
              ? new Set(departmentsResult.value.map((item) => item.name))
              : null,
          usersLoaded: usersResult.status === 'fulfilled',
        })
      },
    )

    return () => {
      active = false
    }
  }, [])

  const readyCount = useMemo(
    () => preview?.rows.filter(rowIsReady).length ?? 0,
    [preview],
  )
  const errorCount = (preview?.rows.length ?? 0) - readyCount

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    setResult(null)
    setPreview(null)
    setReadError(null)
    setFileName(null)
    if (!file || !lookups) return

    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
      setReadError('Choose a .csv file. In Excel, use Save As and pick CSV.')
      return
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setReadError('That file is larger than 1 MB. Split it into smaller files.')
      return
    }

    try {
      const text = await file.text()
      setFileName(file.name)
      setPreview(previewRoster(text, lookups))
    } catch {
      setReadError('Could not read that file. Try saving it as CSV again.')
    }
  }

  function reset() {
    setPreview(null)
    setFileName(null)
    setReadError(null)
    setResult(null)
    setFileKey((current) => current + 1)
  }

  async function commit() {
    if (!preview || readyCount === 0) return
    setCommitting(true)
    try {
      setResult(await commitRoster(preview.rows))
    } catch {
      setReadError('The import did not finish. Nothing was changed. Try again.')
    } finally {
      setCommitting(false)
    }
  }

  return (
    <PageShell title="Import staff list" eyebrow="Company admin">
      <p className="muted">
        Creates person rows from a CSV file. Does not sign them in.
      </p>

      {result ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {result.simulated ? 'Import simulated' : 'Import complete'}
            </CardTitle>
            <CardDescription>
              {plural(result.created, 'person', 'people')}{' '}
              {result.simulated ? 'would have been' : 'was'} added
              {result.skipped > 0
                ? `, ${plural(result.skipped, 'row', 'rows')} skipped because of errors`
                : ''}
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {result.simulated ? (
              <Alert tone="info">
                No one was created. The import is not connected to the server
                yet, so this only shows what the result will look like.
              </Alert>
            ) : null}
            <div>
              <Button variant="secondary" onClick={reset}>
                Import another file
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>1. Choose your file</CardTitle>
              <CardDescription>
                Required columns: first_name, last_name, email. Optional: role
                (staff, manager or company_admin; blank means staff),
                department, phone, employee_number. Up to {MAX_IMPORT_ROWS}{' '}
                people per file.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {lookups && !lookups.usersLoaded ? (
                <Alert tone="error">
                  Could not load your current staff, so rows for people who are
                  already members will not be flagged. Reload the page to try
                  again.
                </Alert>
              ) : null}
              {lookups && lookups.departmentNames === null ? (
                <Alert tone="error">
                  Could not load departments, so department names are not
                  checked.
                </Alert>
              ) : null}
              {readError ? <Alert tone="error">{readError}</Alert> : null}

              <FileSlot
                key={fileKey}
                label="Staff file (.csv)"
                name="roster"
                accept=".csv,text/csv"
                disabled={!lookups}
                onChange={(event) => void handleFile(event)}
              />
              <div>
                <Button variant="secondary" onClick={downloadTemplate}>
                  <Download aria-hidden="true" />
                  Download template
                </Button>
              </div>
            </CardContent>
          </Card>

          {preview?.fileError ? (
            <Alert tone="error">{preview.fileError}</Alert>
          ) : null}

          {preview && !preview.fileError ? (
            <Card>
              <CardHeader>
                <CardTitle>2. Check the preview</CardTitle>
                <CardDescription>
                  {fileName} · {plural(preview.rows.length, 'row', 'rows')}.
                  Rows with errors are skipped. Fix them in the file and choose
                  it again, or import the rows that are ready.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                <div className="flex flex-wrap gap-2" role="status">
                  <Badge
                    variant="secondary"
                    className="border-transparent bg-badge-approved text-success hover:bg-badge-approved"
                  >
                    {readyCount} ready
                  </Badge>
                  <Badge
                    variant="secondary"
                    className={cn(
                      'border-transparent',
                      errorCount > 0
                        ? 'bg-badge-rejected text-destructive hover:bg-badge-rejected'
                        : 'bg-badge-waiting text-muted-foreground hover:bg-badge-waiting',
                    )}
                  >
                    {plural(errorCount, 'row has errors', 'rows have errors')}
                  </Badge>
                </div>

                {preview.ignoredColumns.length > 0 ? (
                  <Alert tone="info">
                    Ignored columns: {preview.ignoredColumns.join(', ')}.
                  </Alert>
                ) : null}

                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Line</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Role</TableHead>
                        <TableHead>Department</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {preview.rows.map((row) => (
                        <TableRow key={row.line}>
                          <TableCell className="tabular-nums">
                            {row.line}
                          </TableCell>
                          <TableCell>
                            {`${row.firstName} ${row.lastName}`.trim() || '—'}
                          </TableCell>
                          <TableCell>{row.email || '—'}</TableCell>
                          <TableCell>{row.role}</TableCell>
                          <TableCell>{row.department || '—'}</TableCell>
                          <TableCell>
                            {rowIsReady(row) ? (
                              <Badge
                                variant="secondary"
                                className="border-transparent bg-badge-approved text-success hover:bg-badge-approved"
                              >
                                Ready
                              </Badge>
                            ) : (
                              <div className="grid gap-1">
                                <Badge
                                  variant="secondary"
                                  className="w-fit border-transparent bg-badge-rejected text-destructive hover:bg-badge-rejected"
                                >
                                  {plural(row.errors.length, 'error', 'errors')}
                                </Badge>
                                <ul className="list-disc pl-4 text-sm">
                                  {row.errors.map((message) => (
                                    <li key={message}>{message}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          ) : null}

          {preview && !preview.fileError ? (
            <Card>
              <CardHeader>
                <CardTitle>3. Import</CardTitle>
                <CardDescription>
                  {readyCount === 0
                    ? 'No rows are ready. Fix the errors and choose the file again.'
                    : `${plural(readyCount, 'person', 'people')} will be added${
                        errorCount > 0
                          ? `; ${plural(errorCount, 'row', 'rows')} will be skipped`
                          : ''
                      }.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-3">
                <Button
                  disabled={readyCount === 0 || committing}
                  onClick={() => void commit()}
                >
                  {committing
                    ? 'Importing…'
                    : `Import ${plural(readyCount, 'person', 'people')}`}
                </Button>
                <Button
                  variant="secondary"
                  disabled={committing}
                  onClick={reset}
                >
                  Start over
                </Button>
              </CardContent>
            </Card>
          ) : null}
        </>
      )}
    </PageShell>
  )
}
