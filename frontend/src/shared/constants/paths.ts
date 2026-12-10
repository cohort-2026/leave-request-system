import type { Role } from '../types/session'

export const paths = {
  login: '/login',
  forgotPassword: '/forgot-password',
  resetPassword: '/reset-password',
  register: '/register',
  startCompany: '/start-company',
  startCompanyPay: '/start-company/pay',
  pricing: '/pricing',
  onboardDisabled: '/onboard/disabled',
  onboard: '/onboard/:token',
  verify: '/verify',
  resetAuthenticator: '/reset-authenticator',
  profile: '/profile',
  forbidden: '/forbidden',
  home: '/',
  leave: '/leave',
  leaveNew: '/leave/new',
  leaveBalance: '/leave/balances/:type',
  leavePolicy: '/leave/policy/:typeId',
  leaveDetail: '/leave/:id',
  leaveEdit: '/leave/:id/edit',
  calendar: '/calendar',
  teamQueue: '/team/queue',
  teamReview: '/team/queue/:id',
  adminUsers: '/admin/users',
  adminUser: '/admin/users/:id',
  adminApprovals: '/admin/approvals',
  adminRules: '/admin/rules',
  adminImport: '/admin/import',
  adminDepartments: '/admin/departments',
  adminLeaveTypes: '/admin/leave-types',
  adminCalendarSettings: '/admin/calendar-settings',
  adminBlocks: '/admin/blocks',
  adminOnboarding: '/admin/onboarding',
  adminScim: '/admin/scim',
  adminBranding: '/admin/branding',
  adminSso: '/admin/sso',
  adminReports: '/admin/reports',
  adminCycleClose: '/admin/cycle-close',
  platform: '/platform',
  platformNewCompany: '/platform/companies/new',
} as const

export function onboardPath(token: string) {
  return `/onboard/${token}`
}

export function leaveBalancePath(
  type: string | number,
  employeeUserId?: number,
) {
  const path = `/leave/balances/${encodeURIComponent(String(type))}`
  if (employeeUserId === undefined) return path
  return `${path}?employeeUserId=${encodeURIComponent(String(employeeUserId))}`
}

export function leavePolicyPath(typeId: string | number) {
  return `/leave/policy/${encodeURIComponent(String(typeId))}`
}

export function leaveDetailPath(id: string) {
  return `/leave/${id}`
}

export function leaveEditPath(id: string) {
  return `/leave/${id}/edit`
}

export function teamReviewPath(id: string) {
  return `/team/queue/${id}`
}

export function adminUserPath(id: string) {
  return `/admin/users/${id}`
}

export function homeFor(role: Role) {
  return role === 'platform' ? paths.platform : paths.home
}
