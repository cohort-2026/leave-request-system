import { apiRequest } from '../../../services/api'
import type { AccountStatus, Role } from '../../../shared/types/session'

export type AssignableRole = 'staff' | 'manager' | 'company_admin'

export const ASSIGNABLE_ROLES: AssignableRole[] = [
  'staff',
  'manager',
  'company_admin',
]

export type PublicUser = {
  id: number
  email: string
  role: Role
  displayName: string
  status: AccountStatus
  companyName: string | null
  departmentId: number | null
  departmentName: string | null
  position?: string | null
  employeeNumber?: string | null
  employmentStartDate?: string | null
  deactivatedAt?: string | null
}

export type OffboardingSummary = {
  user: PublicUser
  balances: Array<{
    leaveType: string
    available: number | null
    hasBalance: boolean
  }>
  payoutDays: number
  dailyRateZar: number | null
  estimatedPayoutZar: number | null
}

type UsersListResponse = {
  users: PublicUser[]
}

export function isAssignableRole(value: string): value is AssignableRole {
  return (ASSIGNABLE_ROLES as readonly string[]).includes(value)
}

export function listCompanyUsers() {
  return apiRequest<UsersListResponse>('/api/companies/current/users').then(
    (body) => body.users,
  )
}

export function getCompanyUser(id: number) {
  return apiRequest<PublicUser>(`/api/users/${id}`)
}

export function updateUserRole(id: number, role: AssignableRole) {
  return apiRequest<PublicUser>(`/api/users/${id}/role`, {
    method: 'PATCH',
    body: JSON.stringify({ role }),
  })
}

export type PersonProfileInput = {
  position?: string | null
  employeeNumber?: string | null
  employmentStartDate?: string
}

export function updateCompanyUser(id: number, body: PersonProfileInput) {
  return apiRequest<PublicUser>(`/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function deactivateCompanyUser(id: number) {
  return apiRequest<PublicUser>(`/api/users/${id}/deactivate`, {
    method: 'POST',
  })
}

export function getOffboarding(id: number) {
  return apiRequest<OffboardingSummary>(`/api/users/${id}/offboarding`)
}

export function adjustPersonBalance(
  id: number,
  input: { typeId: number; days: number; reason: string },
) {
  return apiRequest<{ balance: unknown }>(
    `/api/users/${id}/balance-adjustments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}
