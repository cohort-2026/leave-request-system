import { ApiError, apiRequest } from '../../services/api'
import type { RequestStatus } from '../../shared/components/StatusBadge'

export type LeaveType = {
  id: number
  name: string
  defaultDays: number
  allowancePeriod: string
  isActive: boolean
  allowBackdate: boolean
  requiresDocumentAfterDays: number | null
  ignoresBlocks?: boolean
}

export type LeaveHalf = 'full' | 'am' | 'pm' | 'morning' | 'afternoon'

export type MyLeaveRequest = {
  id: string
  employeeName: string
  leaveTypeId: number
  leaveType: string
  startDate: string
  endDate: string
  startHalf?: LeaveHalf | null
  endHalf?: LeaveHalf | null
  workingDays: number
  reason: string | null
  supportingFileName: string | null
  documentRequired?: boolean
  status: RequestStatus
  submittedAt: string
  decisionReason: string | null
  reviewerName?: string | null
  approverName?: string | null
  submittedBy?: { id: number; name: string }
  isOwner?: boolean
  hasStarted?: boolean
  canWithdraw?: boolean
  canCancel?: boolean
  approvalSteps?: ApprovalStep[]
  cancelBalance?: {
    hasBalance: boolean
    before: number | null
    after: number | null
  } | null
}

export type UnavailableLeaveType = {
  id: number
  name: string
  availableFrom: string | null
}

type LeaveTypesResponse = {
  leaveTypes: LeaveType[]
  unavailableTypes?: UnavailableLeaveType[]
}

export type DayPart = 'full' | 'morning' | 'afternoon'

export type LeavePreviewHoliday = {
  date: string
  label?: string
  name?: string
}

export type LeaveWarningKind = 'block' | 'warn' | 'clash'

export type LeavePolicyWarning = {
  kind: LeaveWarningKind
  message: string
}

export type LeaveApprovalStep = {
  name: string
  reason?: string | null
}

export type LeavePreviewResponse = {
  workingDaysCount: number
  excludedDates?: string[]
  holidays?: LeavePreviewHoliday[]
  availableAfter?: number | null
  approver?: string | null
  approverName?: string | null
  reviewerName?: string | null
  approvalSteps?: LeaveApprovalStep[]
  documentRequired?: boolean
  documentRule?: string | null
  noticeWarning?: string | null
  noticeWarnings?: string[]
  warnings?: Array<LeavePolicyWarning | string>
}

export type LeaveRequestInput = {
  employeeUserId?: number
  leaveTypeId: number
  start: string
  end: string
  startPart?: DayPart
  endPart?: DayPart
  reason: string
  file?: File
  removeFile?: boolean
  documentDeferred?: boolean
}

export type SubmittedLeaveRequest = {
  id: string
}

export type EligibleLeaveEmployee = {
  id: number
  email: string
  displayName: string
  role: 'staff' | 'manager'
  departmentId: number | null
  departmentName: string | null
}

export async function fetchEligibleLeaveEmployees() {
  const response = await apiRequest<{ employees: EligibleLeaveEmployee[] }>(
    '/api/leave/eligible-employees',
  )
  return response.employees
}

type LeaveSubmitResponse = {
  leaveRequest?: { id?: number | string }
  id?: number | string
}

export async function getLeaveTypes(employeeUserId?: number): Promise<{
  leaveTypes: LeaveType[]
  unavailableTypes: UnavailableLeaveType[]
}> {
  const query =
    employeeUserId === undefined
      ? ''
      : `?employeeUserId=${encodeURIComponent(String(employeeUserId))}`
  const response = await apiRequest<LeaveTypesResponse | LeaveType[]>(
    `/api/leave-types${query}`,
  )
  if (Array.isArray(response)) {
    return { leaveTypes: response, unavailableTypes: [] }
  }
  return {
    leaveTypes: response.leaveTypes ?? [],
    unavailableTypes: Array.isArray(response.unavailableTypes)
      ? response.unavailableTypes
      : [],
  }
}

export function previewLeave(
  leaveTypeId: number,
  start: string,
  end: string,
  signal?: AbortSignal,
  parts?: { startPart?: DayPart; endPart?: DayPart },
  employeeUserId?: number,
): Promise<LeavePreviewResponse> {
  const params = new URLSearchParams({
    leaveTypeId: String(leaveTypeId),
    start,
    end,
  })
  if (parts?.startPart && parts.startPart !== 'full') {
    params.set('startPart', parts.startPart)
  }
  if (parts?.endPart && parts.endPart !== 'full') {
    params.set('endPart', parts.endPart)
  }
  if (employeeUserId !== undefined) {
    params.set('employeeUserId', String(employeeUserId))
  }

  return apiRequest<LeavePreviewResponse>(`/api/leave/preview?${params}`, {
    signal,
  })
}

function submittedLeaveId(body: LeaveSubmitResponse | MyLeaveRequest): string | null {
  if ('id' in body && body.id != null && body.id !== '') {
    return String(body.id)
  }
  const nested = 'leaveRequest' in body ? body.leaveRequest?.id : undefined
  return nested == null ? null : String(nested)
}

export async function submitLeaveRequest(
  input: LeaveRequestInput,
): Promise<SubmittedLeaveRequest> {
  const body = await apiRequest<LeaveSubmitResponse>('/api/leave', {
    method: 'POST',
    body: leaveRequestForm(input),
  })
  const id = submittedLeaveId(body)
  if (!id) {
    throw new Error('Leave request was saved without an id.')
  }
  return { id }
}

function leaveRequestForm(input: LeaveRequestInput): FormData {
  const body = new FormData()
  if (input.employeeUserId !== undefined) {
    body.set('employeeUserId', String(input.employeeUserId))
  }
  body.set('leaveTypeId', String(input.leaveTypeId))
  body.set('start', input.start)
  body.set('end', input.end)
  body.set('reason', input.reason)
  if (input.startPart) body.set('startPart', input.startPart)
  if (input.endPart) body.set('endPart', input.endPart)
  if (input.file) body.set('file', input.file)
  if (input.removeFile) body.set('removeFile', 'true')
  if (input.documentDeferred) body.set('documentDeferred', 'true')
  return body
}

export function updateLeaveRequest(
  id: string,
  input: LeaveRequestInput,
): Promise<MyLeaveRequest> {
  return apiRequest<MyLeaveRequest>(`/api/leave/${id}`, {
    method: 'PATCH',
    body: leaveRequestForm(input),
  })
}

export async function fetchMyLeaveRequests(): Promise<MyLeaveRequest[]> {
  const response = await apiRequest<MyLeaveRequest[] | { requests?: MyLeaveRequest[] }>(
    '/api/leave',
  )
  return Array.isArray(response) ? response : response.requests ?? []
}

export function fetchMyLeaveRequest(id: string): Promise<MyLeaveRequest> {
  return apiRequest<MyLeaveRequest>(`/api/leave/${id}`)
}

export async function downloadSupportingFile(
  id: string,
  filename: string,
): Promise<void> {
  const response = await fetch(`/api/leave/${id}/file`, {
    credentials: 'include',
  })
  if (!response.ok) {
    let message = 'Could not download the supporting file.'
    try {
      const body = (await response.json()) as { error?: unknown }
      if (typeof body.error === 'string') message = body.error
    } catch {
      // Keep the fallback message.
    }
    throw new ApiError(message, response.status)
  }

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function cancelMyLeaveRequest(
  id: string,
  reason?: string,
): Promise<MyLeaveRequest> {
  const trimmedReason = reason?.trim()
  return apiRequest<MyLeaveRequest>(`/api/leave/${id}/cancel`, {
    method: 'POST',
    ...(trimmedReason ? { body: JSON.stringify({ reason: trimmedReason }) } : {}),
  })
}

export type TeamQueueItem = {
  id: string
  employeeName: string
  startDate: string
  endDate: string
  workingDays: number
  leaveType: string
  status: RequestStatus
  supportingFileName?: string | null
  submittedAt?: string | null
  balanceAfter?: number | null
  clashCount?: number | null
  documentRequired?: boolean
  waitingWorkingDays?: number
  escalationDue?: boolean
  currentStepKind?: 'manager' | 'hr' | null
  sickPatternCount?: number
  sickPatternAlert?: boolean
}

export type ApprovalStep = {
  stepNumber: number
  kind: 'manager' | 'hr'
  status: 'pending' | 'waiting' | 'approved' | 'skipped'
  assigneeUserId: number | null
  assigneeName: string | null
  actedByName: string | null
  onBehalfOfName: string | null
  actedAt: string | null
}

export type TeamQueueTab = 'waiting' | 'awaiting_hr'

export function fetchTeamQueue(
  tab: TeamQueueTab = 'waiting',
): Promise<TeamQueueItem[]> {
  return apiRequest<TeamQueueItem[]>(
    `/api/team/queue?tab=${encodeURIComponent(tab)}`,
  )
}

export function fetchTeamQueueDetail(id: string): Promise<TeamQueueItem> {
  return apiRequest<TeamQueueItem>(`/api/leave/${id}`)
}

export function approveTeamRequest(id: string): Promise<void> {
  return apiRequest<void>(`/api/leave/${id}/approve`, { method: 'POST' })
}

export function rejectTeamRequest(id: string, reason: string): Promise<void> {
  const trimmedReason = reason.trim()
  if (!trimmedReason) throw new Error('A rejection reason is required')

  return apiRequest<void>(`/api/leave/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ decisionReason: trimmedReason }),
  })
}
