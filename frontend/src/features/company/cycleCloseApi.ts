import { apiRequest } from '../../services/api'

export type CycleCloseRow = {
  userId: number
  displayName: string
  email: string
  unused: number
  carried: number
  forfeited: number
  expiresOn: string | null
}

export type CycleClosePreview = {
  typeId: number
  typeName: string
  cycle: number
  cycleStart: string
  cycleEnd: string
  cap: number
  expiryMonths: number
  closed: boolean
  rows: CycleCloseRow[]
}

export function previewCycleClose(typeId: number, cycle: number) {
  return apiRequest<CycleClosePreview>(
    `/api/admin/cycle-close/preview?typeId=${typeId}&cycle=${cycle}`,
  )
}

export function confirmCycleClose(typeId: number, cycle: number) {
  return apiRequest<CycleClosePreview>('/api/admin/cycle-close', {
    method: 'POST',
    body: JSON.stringify({ typeId, cycle }),
  })
}
