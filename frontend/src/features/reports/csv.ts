export type CsvTable = {
  headers: string[]
  rows: string[][]
}

/** Parses RFC 4180 style CSV, including quoted cells, "" escapes and a BOM. */
export function parseCsv(text: string): CsvTable {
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

  const [headers = [], ...rows] = records
  return {
    headers,
    rows: rows.filter((row) => !(row.length === 1 && row[0] === '')),
  }
}

function quoteCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`
}

/** Serialises a table the same way the API does: quoted cells, CRLF, BOM for Excel. */
export function toCsv(table: CsvTable): string {
  const lines = [table.headers, ...table.rows].map((row) =>
    row.map(quoteCell).join(','),
  )
  return `﻿${lines.join('\r\n')}\r\n`
}

export function columnIndex(table: CsvTable, header: string): number {
  return table.headers.indexOf(header)
}

export function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
