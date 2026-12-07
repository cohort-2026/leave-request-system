import { apiRequest } from '../../services/api'

export type ScimTokenStatus = {
  exists: boolean
  createdAt: string | null
}

export type RotatedScimToken = {
  token: string
  createdAt: string
}

export function getScimTokenStatus() {
  return apiRequest<ScimTokenStatus>('/api/companies/current/scim-token')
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
