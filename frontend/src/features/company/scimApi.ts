import { apiRequest } from '../../services/api'

export type ScimTokenStatus = {
  exists: boolean
  createdAt: string | null
}

type ScimTokenApiStatus = {
  configured?: boolean
  exists?: boolean
  createdAt: string | null
}

function toScimTokenStatus(status: ScimTokenApiStatus): ScimTokenStatus {
  return {
    exists: status.exists ?? status.configured ?? false,
    createdAt: status.createdAt,
  }
}

export type RotatedScimToken = {
  token: string
  createdAt: string
}

export async function getScimTokenStatus() {
  const status = await apiRequest<ScimTokenApiStatus>(
    '/api/companies/current/scim-token',
  )
  return toScimTokenStatus(status)
}

export function rotateScimToken() {
  return apiRequest<RotatedScimToken>(
    '/api/companies/current/scim-token',
    { method: 'POST' },
  )
}

export function deleteScimToken() {
  return apiRequest<{ ok: true }>('/api/companies/current/scim-token', {
    method: 'DELETE',
  })
}
