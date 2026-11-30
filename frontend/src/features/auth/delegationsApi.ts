import { apiRequest } from '../../services/api'

export type ApproverDelegation = {
  id: number
  delegateUserId: number
  delegateName: string
  startsOn: string
  endsOn: string
}

export type EligibleDelegate = {
  id: number
  name: string
  role: 'manager' | 'company_admin'
}

export type MyDelegationsResponse = {
  delegations: ApproverDelegation[]
  eligibleDelegates: EligibleDelegate[]
}

export function getMyDelegations() {
  return apiRequest<MyDelegationsResponse>('/api/me/delegations')
}

export function createMyDelegation(input: {
  delegateUserId: number
  startsOn: string
  endsOn: string
}) {
  return apiRequest<ApproverDelegation>('/api/me/delegations', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}
