import { ApiError, apiRequest } from '../../services/api'

export type LeaveTypeDays = {
  leaveType: string
  approvedDays: number
}

export type MonthDays = {
  /** YYYY-MM */
  month: string
  approvedDays: number
  unpaidDays: number
}

export type ReportSummary = {
  approvedRequestCount: number
  approvedDays: number
  unpaidDays: number
  byLeaveType: LeaveTypeDays[]
  byMonth: MonthDays[]
}

export type LeaveLiability = {
  annualLeaveDaysAvailable: number
  /** null when any employee with annual leave available has no daily rate. */
  totalLiabilityZar: number | null
  employeeCount: number
  employeesWithDailyRate: number
  employeesMissingDailyRate: number
}

export type ReportCsvKind = 'payroll' | 'balances'

export function getReportSummary() {
  return apiRequest<ReportSummary>('/api/reports/summary')
}

export function getLeaveLiability() {
  return apiRequest<LeaveLiability>('/api/reports/liability')
}

/**
 * Downloads a report CSV as text. The server records the export in
 * report_exports before it sends the file, so a successful response means the
 * export has been logged.
 */
export async function fetchReportCsv(kind: ReportCsvKind): Promise<string> {
  const response = await fetch(`/api/reports/${kind}.csv`, {
    credentials: 'include',
  })

  if (!response.ok) {
    let message = 'Could not export this report. Please try again.'
    try {
      const body = (await response.json()) as { error?: unknown; message?: unknown }
      if (typeof body.error === 'string') message = body.error
      else if (typeof body.message === 'string') message = body.message
    } catch {
      // Keep the fallback message.
    }
    throw new ApiError(message, response.status)
  }

  return response.text()
}
