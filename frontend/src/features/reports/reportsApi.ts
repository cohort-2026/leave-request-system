import { apiRequest, ApiError } from '../../services/api'

export type ReportsSummary = {
  approvedRequestCount: number
  approvedDays: number
  unpaidDays: number
  byLeaveType: Array<{
    leaveType: string
    approvedDays: number
  }>
  byMonth: Array<{
    month: string
    approvedDays: number
    unpaidDays: number
  }>
}

export type ReportsLiability = {
  annualLeaveDaysAvailable: number
  totalLiabilityZar: number | null
  employeeCount: number
  employeesWithDailyRate: number
  employeesMissingDailyRate: number
}

export function getReportsSummary() {
  return apiRequest<ReportsSummary>('/api/reports/summary')
}

export function getReportsLiability() {
  return apiRequest<ReportsLiability>('/api/reports/liability')
}

export async function downloadReportCsv(
  kind: 'payroll' | 'balances',
): Promise<void> {
  const filename = `${kind}.csv`
  const response = await fetch(`/api/reports/${filename}`, {
    credentials: 'include',
  })

  if (!response.ok) {
    let message = 'Could not download the report.'
    try {
      const body: unknown = await response.json()
      if (
        typeof body === 'object' &&
        body !== null &&
        'error' in body &&
        typeof body.error === 'string'
      ) {
        message = body.error
      }
    } catch {
      // Keep the explicit status-based message for non-JSON responses.
    }
    throw new ApiError(message, response.status)
  }

  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
