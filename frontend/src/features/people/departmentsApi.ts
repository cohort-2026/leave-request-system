import { apiRequest } from '../../services/api'
import type { PublicUser } from './pages/usersApi'

export type Department = {
  id: number
  name: string
  managerId: number | null
  managerName: string | null
}

type DepartmentsResponse = {
  departments: Department[]
}

export function listDepartments() {
  return apiRequest<DepartmentsResponse>(
    '/api/companies/current/departments',
  ).then((body) => body.departments)
}

export function createDepartment(input: {
  name: string
  managerId?: number | null
  memberIds?: number[]
}) {
  return apiRequest<Department>('/api/companies/current/departments', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      managerId: input.managerId ?? null,
      memberIds: input.memberIds ?? [],
    }),
  })
}

export function updateDepartmentRoster(
  id: number,
  input: { managerId: number | null; memberIds: number[] },
) {
  return apiRequest<Department>(
    `/api/companies/current/departments/${id}/roster`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  )
}

export function updateUserDepartment(
  id: number,
  departmentId: number | null,
) {
  return apiRequest<PublicUser>(`/api/users/${id}/department`, {
    method: 'PATCH',
    body: JSON.stringify({ departmentId }),
  })
}