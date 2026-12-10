import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import { Download } from 'lucide-react'
import { Link } from 'react-router-dom'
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
import { ApiError } from '../../../services/api'
import { paths } from '../../../shared/constants/paths'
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
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [fileKey, setFileKey] = useState(0)
  const [preview, setPreview] = useState<RosterPreview | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [committing, setCommitting] = useState(false)
  const [result, setResult] = useState<CommitResult | null>(null)

  useEffect(() => {
    let active = true

    listCompanyUsers()
      .then((users) => {
        if (!active) return
        setLookups({
          existingEmails: new Set(users.map((user) => user.email.toLowerCase())),
          usersLoaded: true,
        })
      })
      .catch(() => {
        if (!active) return
        setLookups({
          existingEmails: new Set(),
          usersLoaded: false,
        })
      })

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
    setSelectedFile(null)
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
      setSelectedFile(file)
      setFileName(file.name)
      setPreview(previewRoster(text, lookups))
    } catch {
      setReadError('Could not read that file. Try saving it as CSV again.')
    }
  }

  function reset() {
    setPreview(null)
    setSelectedFile(null)
    setFileName(null)
    setReadError(null)
    setResult(null)
    setFileKey((current) => current + 1)
  }

  async function commit() {
    if (!selectedFile) return
    setCommitting(true)
    setReadError(null)
    try {
      setResult(await commitRoster(selectedFile))
    } catch (error: unknown) {
      setReadError(
        error instanceof ApiError
          ? error.message
          : 'The import did not finish. Nothing was changed. Try again.',
      )
    } finally {
      setCommitting(false)
    }
  }

  return (
    <PageShell title="CSV import (backup)" eyebrow="Company admin">
      <p className="text-sm leading-6 text-muted-foreground">
        Use this if you are not using SCIM. Prefer SCIM + SSO when your
        directory supports it.{' '}
        <Link
          className="font-medium text-primary underline-offset-4 hover:underline"
          to={paths.adminScim}
        >
          Open SCIM provisioning
        </Link>
        . This does not sign people in.
      </p>

      {result ? (
        <Card>
          <CardHeader>
            <CardTitle>Import complete</CardTitle>
            <CardDescription>
              {plural(result.created, 'person', 'people')} created
              {result.skipped > 0
                ? `, ${plural(result.skipped, 'row', 'rows')} skipped`
                : ''}
              {result.failed > 0
                ? `, ${plural(result.failed, 'row', 'rows')} failed`
                : ''}
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {result.rows.length > 0 ? (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Row</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Detail</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.rows.map((row) => (
                      <TableRow key={`${row.row}-${row.email ?? ''}`}>
                        <TableCell className="tabular-nums">{row.row}</TableCell>
                        <TableCell>{row.email || '—'}</TableCell>
                        <TableCell className="capitalize">{row.status}</TableCell>
                        <TableCell>
                          {row.message || row.warning || '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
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
                Required column: email. Optional: first_name, last_name, phone,
                role (staff or manager; blank means staff). Other columns are
                ignored. Up to {MAX_IMPORT_ROWS} people per file.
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
                  This preview flags likely problems. Import sends the whole
                  file; the server skips duplicates and invalid rows.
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
                  {preview.rows.length === 0
                    ? 'No people found in this file.'
                    : `${plural(preview.rows.length, 'row', 'rows')} will be sent to the import API${
                        errorCount > 0
                          ? `; ${plural(errorCount, 'row', 'rows')} look invalid in the preview`
                          : ''
                      }.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-3">
                <Button
                  disabled={!selectedFile || preview.rows.length === 0 || committing}
                  onClick={() => void commit()}
                >
                  {committing
                    ? 'Importing…'
                    : `Import ${plural(preview.rows.length, 'row', 'rows')}`}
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
