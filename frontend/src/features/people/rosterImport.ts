import { ASSIGNABLE_ROLES, type AssignableRole } from './pages/usersApi'

export const MAX_IMPORT_ROWS = 500
export const MAX_IMPORT_BYTES = 1024 * 1024

export const REQUIRED_COLUMNS = ['first_name', 'last_name', 'email'] as const
export const OPTIONAL_COLUMNS = [
  'role',
  'department',
  'phone',
  'employee_number',
] as const

const KNOWN_COLUMNS: readonly string[] = [
  ...REQUIRED_COLUMNS,
  ...OPTIONAL_COLUMNS,
]

export const TEMPLATE_CSV = [
  'first_name,last_name,email,role,department,phone,employee_number',
  'Thandi,Nkosi,thandi.nkosi@example.com,staff,Operations,0821234567,E1001',
  'Sipho,Dlamini,sipho.dlamini@example.com,manager,Operations,,E1002',
].join('\r\n')

export type RosterRow = {
  /** 1-based line in the file, counting the header as line 1. */
  line: number
  firstName: string
  lastName: string
  email: string
  role: AssignableRole
  department: string
  phone: string
  employeeNumber: string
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
  /** null means departments could not be loaded, so the check is skipped. */
  departmentNames: ReadonlySet<string> | null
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

  const departmentsByLowerName = context.departmentNames
    ? new Map([...context.departmentNames].map((name) => [name.toLowerCase(), name]))
    : null

  const seenEmails = new Map<string, number>()
  const seenEmployeeNumbers = new Map<string, number>()

  const rows = dataRecords.map(({ record, line }): RosterRow => {
    const errors: string[] = []
    const firstName = cell(record, 'first_name')
    const lastName = cell(record, 'last_name')
    const email = cell(record, 'email').toLowerCase()
    const roleText = cell(record, 'role').toLowerCase()
    const departmentText = cell(record, 'department')
    const phone = cell(record, 'phone')
    const employeeNumber = cell(record, 'employee_number')

    if (!firstName) errors.push('First name is required.')
    if (!lastName) errors.push('Last name is required.')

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

    let role: AssignableRole = 'staff'
    if (roleText) {
      const match = ASSIGNABLE_ROLES.find((item) => item === roleText)
      if (match) {
        role = match
      } else {
        errors.push(
          `Role "${cell(record, 'role')}" is not one of ${ASSIGNABLE_ROLES.join(', ')}.`,
        )
      }
    }

    let department = departmentText
    if (departmentText && departmentsByLowerName) {
      const match = departmentsByLowerName.get(departmentText.toLowerCase())
      if (match) {
        department = match
      } else {
        errors.push(`Department "${departmentText}" does not exist.`)
      }
    }

    if (phone && !/^\+?[\d\s()-]{7,20}$/.test(phone)) {
      errors.push('Phone number is not valid.')
    }

    if (employeeNumber) {
      const earlier = seenEmployeeNumbers.get(employeeNumber.toLowerCase())
      if (earlier !== undefined) {
        errors.push(`Employee number repeats line ${earlier}.`)
      } else {
        seenEmployeeNumbers.set(employeeNumber.toLowerCase(), line)
      }
    }

    return {
      line,
      firstName,
      lastName,
      email,
      role,
      department,
      phone,
      employeeNumber,
      errors,
    }
  })

  return { rows, ignoredColumns, fileError: null }
}

export function rowIsReady(row: RosterRow) {
  return row.errors.length === 0
}

export type CommitResult = {
  created: number
  skipped: number
  /** True while no backend import endpoint exists. */
  simulated: boolean
}

/**
 * Commits the valid rows. There is no backend import endpoint yet, so this
 * simulates the call: it creates nobody and reports what would have happened.
 * When the endpoint exists, replace the body with an apiRequest POST of the
 * ready rows; the page already handles a real CommitResult.
 */
export async function commitRoster(rows: RosterRow[]): Promise<CommitResult> {
  const ready = rows.filter(rowIsReady)
  await new Promise((resolve) => window.setTimeout(resolve, 600))
  return {
    created: ready.length,
    skipped: rows.length - ready.length,
    simulated: true,
  }
}
