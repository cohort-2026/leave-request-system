import { apiRequest } from '../../services/api'

export const MAX_IMPORT_ROWS = 500
export const MAX_IMPORT_BYTES = 1024 * 1024

export const IMPORT_ROLES = ['staff', 'manager'] as const
export type ImportRole = (typeof IMPORT_ROLES)[number]

export const REQUIRED_COLUMNS = ['email'] as const
export const OPTIONAL_COLUMNS = [
  'first_name',
  'last_name',
  'phone',
  'role',
] as const

const KNOWN_COLUMNS: readonly string[] = [
  ...REQUIRED_COLUMNS,
  ...OPTIONAL_COLUMNS,
]

export const TEMPLATE_CSV = [
  'email,first_name,last_name,phone,role',
  'thandi.nkosi@example.com,Thandi,Nkosi,0821234567,staff',
  'sipho.dlamini@example.com,Sipho,Dlamini,,manager',
].join('\r\n')

export type RosterRow = {
  /** 1-based line in the file, counting the header as line 1. */
  line: number
  firstName: string
  lastName: string
  email: string
  role: ImportRole
  phone: string
  errors: string[]
}

export type RosterPreview = {
  rows: RosterRow[]
  ignoredColumns: string[]
  /** Problems with the file as a whole. When set, there are no rows. */
  fileError: string | null
}

export type RosterContext = {
  existingEmails: ReadonlySet<string>
}

/** Parses RFC 4180 style CSV: quoted cells, "" escapes, CRLF or LF, a BOM. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, '')
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let inQuotes = false

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]

    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      inQuotes = true
    } else if (char === ',') {
      record.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      record.push(field)
      records.push(record)
      record = []
      field = ''
    } else {
      field += char
    }
  }

  if (field !== '' || record.length > 0) {
    record.push(field)
    records.push(record)
  }

  return records
}

export function normaliseHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isRosterEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value)
}

function isBlankRecord(record: string[]) {
  return record.every((cell) => cell.trim() === '')
}

export function previewRoster(
  text: string,
  context: RosterContext,
): RosterPreview {
  const records = parseCsv(text)
  const emptyPreview = (fileError: string): RosterPreview => ({
    rows: [],
    ignoredColumns: [],
    fileError,
  })

  if (records.length === 0 || isBlankRecord(records[0])) {
    return emptyPreview('The file is empty. Use the template to get started.')
  }

  const headers = records[0].map(normaliseHeader)
  const missing = REQUIRED_COLUMNS.filter((name) => !headers.includes(name))
  if (missing.length > 0) {
    return emptyPreview(
      `The file is missing the ${missing.join(', ')} ${
        missing.length === 1 ? 'column' : 'columns'
      }. The first row must be a header row.`,
    )
  }

  const duplicateHeader = headers.find(
    (name, index) => name !== '' && headers.indexOf(name) !== index,
  )
  if (duplicateHeader) {
    return emptyPreview(`The column ${duplicateHeader} appears more than once.`)
  }

  const dataRecords = records
    .map((record, index) => ({ record, line: index + 1 }))
    .slice(1)
    .filter(({ record }) => !isBlankRecord(record))

  if (dataRecords.length === 0) {
    return emptyPreview('The file has a header row but no people in it.')
  }
  if (dataRecords.length > MAX_IMPORT_ROWS) {
    return emptyPreview(
      `The file has ${dataRecords.length} rows. Import at most ${MAX_IMPORT_ROWS} people at a time.`,
    )
  }

  const ignoredColumns = headers.filter(
    (name) => name !== '' && !KNOWN_COLUMNS.includes(name),
  )
  const cell = (record: string[], name: string) =>
    (record[headers.indexOf(name)] ?? '').trim()

  const seenEmails = new Map<string, number>()

  const rows = dataRecords.map(({ record, line }): RosterRow => {
    const errors: string[] = []
    const firstName = cell(record, 'first_name')
    const lastName = cell(record, 'last_name')
    const email = cell(record, 'email').toLowerCase()
    const roleText = cell(record, 'role').toLowerCase()
    const phone = cell(record, 'phone')

    if (!email) {
      errors.push('Email is required.')
    } else if (!isRosterEmail(email)) {
      errors.push('Email is not a valid address.')
    } else if (context.existingEmails.has(email)) {
      errors.push('Already a member of this company.')
    } else if (seenEmails.has(email)) {
      errors.push(`Email repeats line ${seenEmails.get(email)}.`)
    } else {
      seenEmails.set(email, line)
    }

    let role: ImportRole = 'staff'
    if (roleText) {
      const match = IMPORT_ROLES.find((item) => item === roleText)
      if (match) {
        role = match
      } else {
        errors.push(
          `Role "${cell(record, 'role')}" is not one of ${IMPORT_ROLES.join(', ')}.`,
        )
      }
    }

    return {
      line,
      firstName,
      lastName,
      email,
      role,
      phone,
      errors,
    }
  })

  return { rows, ignoredColumns, fileError: null }
}

export function rowIsReady(row: RosterRow) {
  return row.errors.length === 0
}

export type ImportRowResult = {
  row: number
  email: string | null
  status: 'created' | 'skipped' | 'failed'
  message?: string
  warning?: string
}

export type CommitResult = {
  created: number
  skipped: number
  failed: number
  rows: ImportRowResult[]
}

export function commitRoster(file: File) {
  const body = new FormData()
  body.set('file', file)
  return apiRequest<CommitResult>('/api/companies/current/import', {
    method: 'POST',
    body,
  })
}
