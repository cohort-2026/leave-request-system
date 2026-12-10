import { ApiError, apiRequest } from '../../services/api'
import { mapLeaveBalance, type LeaveBalance } from './balancesApi'
import type { LeaveRequestSummary } from '../../shared/components'

export type HomeRecentRequest = Omit<LeaveRequestSummary, 'id'> & {
  id: string | number
}

export type HomeAwayPerson = {
  id: string | number
  displayName: string
  departmentName?: string | null
  leaveType: string
  startDate: string
  endDate: string
  when?: 'today' | 'this_week'
}

export type HomeHoliday = {
  id?: string | number
  date: string
  name: string
}

export type HomeQueueItem = {
  id: string | number
  employeeName: string
  leaveType: string
  startDate: string
  endDate: string
  workingDays: number
  clashCount?: number | null
  supportingFileName?: string | null
  documentRequired?: boolean
}

export type HomeLiabilitySummary = {
  totalDaysRemaining: number
  totalDaysUsed?: number | null
  employeeCount?: number | null
}

export type HomeSickPatternAlert = {
  id: string | number
  employeeName: string
  sickCount: number
}

export type HomeSummary = {
  balances: LeaveBalance[]
  pendingCount: number
  recent: HomeRecentRequest[]
  // Employee / Staff
  comingUp?: HomeRecentRequest[]
  awayThisWeek?: HomeAwayPerson[]
  holidays?: HomeHoliday[]
  goodToKnow?: Array<string | { text: string; leaveTypeId?: number }>
  // Manager
  waitingForYou?: HomeQueueItem[]
  awayToday?: HomeAwayPerson[]
  // HR (company_admin)
  companyAwayToday?: HomeAwayPerson[]
  liability?: HomeLiabilitySummary | null
  waitingForHr?: HomeQueueItem[]
  sickPatternAlerts?: HomeSickPatternAlert[]
}

export async function getHomeSummary(): Promise<HomeSummary> {
  const data = await apiRequest<HomeSummary>('/api/home')
  return {
    ...data,
    balances: Array.isArray(data.balances)
      ? data.balances.map((row) =>
          mapLeaveBalance(row as unknown as Record<string, unknown>),
        )
      : [],
  }
}

export async function fetchHomeBriefing(): Promise<{
  data: HomeSummary | null
  missingEndpoint: boolean
}> {
  try {
    const data = await getHomeSummary()
    return { data, missingEndpoint: false }
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 404 || error.status === 501)
    ) {
      return { data: null, missingEndpoint: true }
    }
    throw error
  }
}



