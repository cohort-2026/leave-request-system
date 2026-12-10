import { apiRequest } from '../../services/api'

export type PlatformCompany = {
  id: number
  name: string
  slug: string
  status: string
  planCode: string | null
  subscriptionStatus: string | null
  planName: string | null
  seatLimit: number | null
  seatsUsed: number
}

export type PlatformPlanCode = 'starter' | 'growth' | 'business'

export const platformPlans: {
  code: PlatformPlanCode
  name: string
  seatLimit: number
}[] = [
  { code: 'starter', name: 'Starter', seatLimit: 15 },
  { code: 'growth', name: 'Growth', seatLimit: 50 },
  { code: 'business', name: 'Business', seatLimit: 200 },
]

type PlatformCompaniesResponse = {
  companies: PlatformCompany[]
}

export async function fetchPlatformCompanies(): Promise<PlatformCompany[]> {
  const response = await apiRequest<PlatformCompaniesResponse>(
    '/api/platform/companies',
  )
  return response.companies
}

export function createPlatformCompany(companyName: string, adminEmail: string) {
  return apiRequest<{
    company: Pick<PlatformCompany, 'id' | 'name' | 'slug'>
    adminEmailSent: boolean
  }>('/api/platform/companies', {
    method: 'POST',
    body: JSON.stringify({ companyName, adminEmail }),
  })
}

export function updatePlatformCompanyStatus(
  companyId: number,
  status: 'active' | 'suspended',
) {
  return apiRequest<{ ok: true; status: string }>(
    `/api/platform/companies/${companyId}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    },
  )
}

export function updatePlatformCompanyPlan(
  companyId: number,
  planCode: PlatformPlanCode,
) {
  return apiRequest<{ ok: true; planCode: string }>(
    `/api/platform/companies/${companyId}/plan`,
    {
      method: 'PATCH',
      body: JSON.stringify({ planCode }),
    },
  )
}
