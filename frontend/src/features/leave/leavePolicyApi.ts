import { apiRequest } from '../../services/api'

export type LeavePolicy = {
  id: number
  name: string
  colour: string | null
  summary: string
  sentences: string[]
}

export function getLeaveTypePolicy(typeId: number) {
  return apiRequest<LeavePolicy>(`/api/leave-types/${typeId}/policy`)
}
