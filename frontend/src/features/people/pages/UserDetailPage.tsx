import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Textarea } from '@/components/ui/textarea'
import { PageShell } from '../../../app/layouts/PageShell'
import { useAuth } from '../../../app/providers/useAuth'
import { Alert, DateField, Select, TextField } from '../../../shared/components'
import { leaveBalancePath, paths } from '../../../shared/constants/paths'
import { ApiError, apiRequest } from '../../../services/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  mapLeaveBalance,
  type LeaveBalance,
} from '../../leave/balancesApi'
import { roleLabel } from '../../../shared/types/session'
import {
  listDepartments,
  updateUserDepartment,
  type Department,
} from '../departmentsApi'
import {
  ASSIGNABLE_ROLES,
  adjustPersonBalance,
  deactivateCompanyUser,
  getCompanyUser,
  getOffboarding,
  isAssignableRole,
  updateCompanyUser,
  updateUserRole,
  type AssignableRole,
  type OffboardingSummary,
  type PublicUser,
} from './usersApi'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function mapPersonBalance(value: unknown): LeaveBalance {
  if (!isRecord(value)) {
    throw new Error('Balance response contains an invalid row.')
  }
  const mapped = mapLeaveBalance(value)
  if (!mapped.leaveType) {
    throw new Error('Balance response is missing a leave type.')
  }
  return mapped
}

function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
}

function formatDays(days: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
    days,
  )
}

function formatZar(value: number): string {
  return new Intl.NumberFormat('en-ZA', {
    style: 'currency',
    currency: 'ZAR',
  }).format(value)
}

function parseUserId(value: string | undefined): number | null {
  if (!value) return null
  const id = Number(value)
  if (!Number.isInteger(id) || id <= 0) return null
  return id
}

export function UserDetailPage() {
  const { session } = useAuth()
  const { id: rawId } = useParams()
  const id = parseUserId(rawId)

  const [person, setPerson] = useState<PublicUser | null>(null)
  const [balanceResult, setBalanceResult] = useState<{
    userId: number
    balances: LeaveBalance[]
    error: string | null
  } | null>(null)
  const balances = balanceResult?.userId === id ? balanceResult.balances : []
  const balancesLoading = id !== null && balanceResult?.userId !== id
  const balancesError =
    balanceResult?.userId === id ? balanceResult.error : null
  const [selectedRole, setSelectedRole] = useState<AssignableRole>('staff')
  const [departments, setDepartments] = useState<Department[]>([])
  const [selectedDepartmentId, setSelectedDepartmentId] = useState('')
  const [departmentLoadError, setDepartmentLoadError] = useState<string | null>(
    null,
  )
  const [departmentSaveError, setDepartmentSaveError] = useState<string | null>(
    null,
  )
  const [departmentSaved, setDepartmentSaved] = useState(false)
  const [departmentsLoading, setDepartmentsLoading] = useState(true)
  const [savingDepartment, setSavingDepartment] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [position, setPosition] = useState('')
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [employmentStartDate, setEmploymentStartDate] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileSaved, setProfileSaved] = useState(false)
  const [offboarding, setOffboarding] = useState<OffboardingSummary | null>(
    null,
  )
  const [offboardingError, setOffboardingError] = useState<string | null>(null)
  const [confirmDeactivate, setConfirmDeactivate] = useState(false)
  const [deactivating, setDeactivating] = useState(false)
  const [deactivateError, setDeactivateError] = useState<string | null>(null)
  const [adjustDialogOpen, setAdjustDialogOpen] = useState(false)
  const [adjustBalance, setAdjustBalance] = useState<LeaveBalance | null>(null)
  const [adjustDays, setAdjustDays] = useState('')
  const [adjustReason, setAdjustReason] = useState('')
  const [adjusting, setAdjusting] = useState(false)
  const [adjustError, setAdjustError] = useState<string | null>(null)
  const [adjustSaved, setAdjustSaved] = useState(false)

  useEffect(() => {
    let cancelled = false

    listDepartments()
      .then((loadedDepartments) => {
        if (!cancelled) setDepartments(loadedDepartments)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDepartmentLoadError(
            err instanceof ApiError
              ? err.message
              : 'Could not load departments.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setDepartmentsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (id === null) return

    let cancelled = false
    apiRequest<unknown>(`/api/users/${id}/balances`)
      .then((body) => {
        const rows = Array.isArray(body)
          ? body
          : isRecord(body) && Array.isArray(body.balances)
            ? body.balances
            : null
        if (!rows) throw new Error('Unexpected balance response.')
        const loadedBalances = rows.map(mapPersonBalance)
        if (!cancelled) {
          setBalanceResult({
            userId: id,
            balances: loadedBalances,
            error: null,
          })
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setBalanceResult({
          userId: id,
          balances: [],
          error:
            err instanceof ApiError
              ? err.message
              : 'Could not load this person’s leave balances.',
        })
      })

    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (id === null) {
      setLoading(false)
      setLoadError('Invalid user id')
      return
    }

    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setPerson(null)
    setSaved(false)
    setSaveError(null)
    setDepartmentSaveError(null)
    setDepartmentSaved(false)
    setProfileError(null)
    setProfileSaved(false)
    setOffboarding(null)
    setOffboardingError(null)
    setDeactivateError(null)

    getCompanyUser(id)
      .then((user) => {
        if (cancelled) return
        setPerson(user)
        setPosition(user.position ?? '')
        setEmployeeNumber(user.employeeNumber ?? '')
        setEmploymentStartDate(user.employmentStartDate ?? '')
        setSelectedDepartmentId(
          user.departmentId === null ? '' : String(user.departmentId),
        )
        if (isAssignableRole(user.role)) {
          setSelectedRole(user.role)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(
            err instanceof ApiError
              ? err.message
              : 'Could not load this person.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (id === null) return
    let cancelled = false
    getOffboarding(id)
      .then((summary) => {
        if (!cancelled) setOffboarding(summary)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setOffboardingError(
            err instanceof ApiError
              ? err.message
              : 'Could not load offboarding.',
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [id])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (id === null || !person || selectedRole === person.role) return

    setSaving(true)
    setSaveError(null)
    setSaved(false)
    try {
      const updated = await updateUserRole(id, selectedRole)
      setPerson(updated)
      if (isAssignableRole(updated.role)) {
        setSelectedRole(updated.role)
      }
      setSaved(true)
    } catch (err: unknown) {
      setSaveError(
        err instanceof ApiError ? err.message : 'Could not change the role.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleDepartmentSubmit(event: FormEvent) {
    event.preventDefault()
    if (id === null || !person) return

    const departmentId = selectedDepartmentId
      ? Number(selectedDepartmentId)
      : null
    if (departmentId === person.departmentId) return

    setSavingDepartment(true)
    setDepartmentSaveError(null)
    setDepartmentSaved(false)
    try {
      const updated = await updateUserDepartment(id, departmentId)
      setPerson(updated)
      setSelectedDepartmentId(
        updated.departmentId === null ? '' : String(updated.departmentId),
      )
      setDepartmentSaved(true)
    } catch (err: unknown) {
      setDepartmentSaveError(
        err instanceof ApiError
          ? err.message
          : 'Could not change the department.',
      )
    } finally {
      setSavingDepartment(false)
    }
  }

  async function handleProfileSubmit(event: FormEvent) {
    event.preventDefault()
    if (id === null || !person) return

    setSavingProfile(true)
    setProfileError(null)
    setProfileSaved(false)
    try {
      const updated = await updateCompanyUser(id, {
        position: position.trim() || null,
        employeeNumber: employeeNumber.trim() || null,
        ...(employmentStartDate
          ? { employmentStartDate }
          : {}),
      })
      setPerson(updated)
      setPosition(updated.position ?? '')
      setEmployeeNumber(updated.employeeNumber ?? '')
      setEmploymentStartDate(updated.employmentStartDate ?? '')
      setProfileSaved(true)
    } catch (err: unknown) {
      setProfileError(
        err instanceof ApiError
          ? err.message
          : 'Could not save employment details.',
      )
    } finally {
      setSavingProfile(false)
    }
  }

  function openBalanceAdjustment(balance: LeaveBalance) {
    setAdjustBalance(balance)
    setAdjustDays('')
    setAdjustReason('')
    setAdjustError(null)
    setAdjustSaved(false)
    setAdjustDialogOpen(true)
  }

  async function handleBalanceAdjustment(event: FormEvent) {
    event.preventDefault()
    if (id === null || !adjustBalance?.leaveTypeId) return

    const days = Number(adjustDays)
    if (!Number.isFinite(days) || days === 0) {
      setAdjustError('Enter a non-zero number of days.')
      return
    }
    if (!adjustReason.trim()) {
      setAdjustError('Enter a reason for the adjustment.')
      return
    }

    setAdjusting(true)
    setAdjustError(null)
    setAdjustSaved(false)
    try {
      await adjustPersonBalance(id, {
        typeId: adjustBalance.leaveTypeId,
        days,
        reason: adjustReason,
      })
      const body = await apiRequest<unknown>(`/api/users/${id}/balances`)
      const rows = Array.isArray(body)
        ? body
        : isRecord(body) && Array.isArray(body.balances)
          ? body.balances
          : null
      if (!rows) throw new Error('Unexpected balance response.')
      setBalanceResult({
        userId: id,
        balances: rows.map(mapPersonBalance),
        error: null,
      })
      setAdjustSaved(true)
      setAdjustDialogOpen(false)
    } catch (err: unknown) {
      setAdjustError(
        err instanceof ApiError
          ? err.message
          : 'Could not adjust this leave balance.',
      )
    } finally {
      setAdjusting(false)
    }
  }

  async function handleDeactivate() {
    if (id === null || !person) return
    setDeactivating(true)
    setDeactivateError(null)
    try {
      const updated = await deactivateCompanyUser(id)
      setPerson(updated)
      setOffboarding((current) =>
        current ? { ...current, user: updated } : current,
      )
      setConfirmDeactivate(false)
    } catch (err: unknown) {
      setDeactivateError(
        err instanceof ApiError
          ? err.message
          : 'Could not deactivate this person.',
      )
    } finally {
      setDeactivating(false)
    }
  }

  const isInactive = person?.status === 'inactive'
  const isSelf = person != null && session?.id === person.id
  const canBookLeave =
    person != null &&
    !isInactive &&
    (person.role === 'staff' || person.role === 'manager')

  return (
    <PageShell
      title="Person details"
      eyebrow="Company admin"
      action={
        <div className="flex flex-wrap gap-2">
          {canBookLeave && person ? (
            <Button asChild>
              <Link to={`${paths.leaveNew}?for=${person.id}`}>Book leave</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link to={paths.adminUsers}>Back to people</Link>
          </Button>
        </div>
      }
    >
      {loading ? <p className="muted">Loading…</p> : null}
      {loadError ? <Alert tone="error">{loadError}</Alert> : null}

      {person ? (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-4 pt-4">
              <Avatar size="lg" aria-hidden="true">
                <AvatarFallback>{getInitials(person.displayName)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <h2 className="m-0 text-xl font-semibold tracking-tight">
                  {person.displayName}
                </h2>
                {person.email ? (
                  <p className="mt-1 break-all text-sm text-muted-foreground">
                    {person.email}
                  </p>
                ) : null}
                {person.position ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {person.position}
                    {person.employeeNumber
                      ? ` · ${person.employeeNumber}`
                      : ''}
                  </p>
                ) : person.employeeNumber ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {person.employeeNumber}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Badge variant="secondary">
                  {roleLabel[person.role] ?? person.role}
                </Badge>
                <Badge variant="outline" className="capitalize">
                  {person.status.replaceAll('_', ' ')}
                </Badge>
              </div>
            </CardContent>
          </Card>

          <section aria-labelledby="person-balances-heading">
            <div className="mb-3">
              <h2
                id="person-balances-heading"
                className="m-0 text-lg font-semibold"
              >
                Leave balances
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Entitlement, leave taken, pending requests, and available days.
              </p>
            </div>
            {adjustSaved ? (
              <Alert tone="success">Leave balance adjusted.</Alert>
            ) : null}
            {balancesLoading ? (
              <p className="text-sm text-muted-foreground">
                Loading leave balances…
              </p>
            ) : null}
            {balancesError ? <Alert tone="error">{balancesError}</Alert> : null}
            {!balancesLoading && !balancesError ? (
              balances.length === 0 ? (
                <Card>
                  <CardContent className="py-6 text-sm text-muted-foreground">
                    No leave balances yet.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {balances.map((balance, index) => {
                    const usedPercent =
                      balance.hasBalance && balance.entitled > 0
                        ? Math.min(
                            100,
                            Math.max(
                              0,
                              ((balance.taken + balance.pending) /
                                balance.entitled) *
                                100,
                            ),
                          )
                        : 0

                    return (
                      <Card key={`${balance.leaveTypeId ?? balance.leaveType}-${index}`}>
                        <CardHeader>
                          <CardTitle>
                            {balance.leaveTypeId ? (
                              <Link
                                to={leaveBalancePath(balance.leaveTypeId, id ?? undefined)}
                                className="underline-offset-4 hover:underline"
                              >
                                {balance.leaveType}
                              </Link>
                            ) : (
                              balance.leaveType
                            )}
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3">
                          <BalanceMetric
                            label="Entitled"
                            value={
                              balance.hasBalance
                                ? formatDays(balance.entitled)
                                : 'No limit'
                            }
                          />
                          <BalanceMetric
                            label="Taken"
                            value={formatDays(balance.taken)}
                          />
                          <BalanceMetric
                            label="Pending"
                            value={formatDays(balance.pending)}
                          />
                          <BalanceMetric
                            label="Available"
                            value={
                              balance.hasBalance
                                ? formatDays(balance.available ?? 0)
                                : 'No limit'
                            }
                          />
                          {balance.carryRemaining > 0 ? (
                            <p className="col-span-2 m-0 text-xs text-muted-foreground">
                              {formatDays(balance.carryRemaining)} carried
                              {balance.carryExpiresOn
                                ? ` until ${balance.carryExpiresOn}`
                                : ''}
                            </p>
                          ) : null}
                          {balance.hasBalance ? (
                            <div className="col-span-2 space-y-2 pt-1">
                              <Progress
                                value={usedPercent}
                                aria-label={`${balance.leaveType} entitlement used`}
                              />
                              <p className="m-0 text-xs text-muted-foreground">
                                {formatDays(usedPercent)}% of entitlement taken
                                or pending
                              </p>
                            </div>
                          ) : null}
                          {session?.role === 'company_admin' &&
                          balance.hasBalance &&
                          balance.leaveTypeId ? (
                            <div className="col-span-2 pt-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => openBalanceAdjustment(balance)}
                              >
                                Adjust balance
                              </Button>
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    )
                  })}
                </div>
              )
            ) : null}
          </section>

          <AlertDialog
            open={adjustDialogOpen}
            onOpenChange={setAdjustDialogOpen}
          >
            <AlertDialogContent>
              <form className="grid gap-4" onSubmit={handleBalanceAdjustment}>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Adjust {adjustBalance?.leaveType ?? 'leave'} balance
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    Use a positive number to add days or a negative number to
                    remove days.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <TextField
                  label="Days"
                  name="adjust-days"
                  id="adjust-days"
                  type="number"
                  step="0.1"
                  value={adjustDays}
                  disabled={adjusting}
                  onChange={(event) => {
                    setAdjustDays(event.target.value)
                    setAdjustError(null)
                  }}
                />
                <label className="field" htmlFor="adjust-reason">
                  Reason
                  <Textarea
                    id="adjust-reason"
                    name="adjust-reason"
                    rows={3}
                    maxLength={500}
                    value={adjustReason}
                    disabled={adjusting}
                    onChange={(event) => {
                      setAdjustReason(event.target.value)
                      setAdjustError(null)
                    }}
                  />
                </label>
                {adjustError ? <Alert tone="error">{adjustError}</Alert> : null}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={adjusting}>
                    Cancel
                  </AlertDialogCancel>
                  <Button type="submit" disabled={adjusting}>
                    {adjusting ? 'Saving…' : 'Adjust balance'}
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>

          <section
            aria-labelledby="person-settings-heading"
            className="grid gap-4 lg:grid-cols-2"
          >
            <h2 id="person-settings-heading" className="sr-only">
              Person settings
            </h2>
            <Card>
              <CardHeader>
                <CardTitle>Role</CardTitle>
              </CardHeader>
              <CardContent>
                <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
                  <Select
                    label="Company role"
                    name="role"
                    id="person-role"
                    value={selectedRole}
                    disabled={saving || isInactive}
                    onChange={(event) => {
                      const next = event.target.value
                      if (isAssignableRole(next)) {
                        setSelectedRole(next)
                        setSaved(false)
                        setSaveError(null)
                      }
                    }}
                  >
                    {ASSIGNABLE_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {roleLabel[role]}
                      </option>
                    ))}
                  </Select>

                  <Button
                    type="submit"
                    className="w-fit"
                    disabled={
                      saving || isInactive || selectedRole === person.role
                    }
                  >
                    {saving ? 'Saving…' : 'Save role'}
                  </Button>

                  {saveError ? <Alert tone="error">{saveError}</Alert> : null}
                  {saved ? <Alert tone="success">Role updated.</Alert> : null}
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Department</CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  className="flex flex-col gap-4"
                  onSubmit={handleDepartmentSubmit}
                >
                  {departmentLoadError ? (
                    <Alert tone="error">{departmentLoadError}</Alert>
                  ) : null}
                  <Select
                    label="Department"
                    name="department"
                    id="person-department"
                    value={selectedDepartmentId}
                    disabled={
                      departmentsLoading || savingDepartment || isInactive
                    }
                    onChange={(event) => {
                      setSelectedDepartmentId(event.target.value)
                      setDepartmentSaved(false)
                      setDepartmentSaveError(null)
                    }}
                  >
                    <option value="">No department</option>
                    {departments.map((department) => (
                      <option key={department.id} value={department.id}>
                        {department.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="submit"
                    variant="secondary"
                    className="w-fit"
                    disabled={
                      isInactive ||
                      departmentsLoading ||
                      savingDepartment ||
                      departmentLoadError !== null ||
                      (selectedDepartmentId
                        ? Number(selectedDepartmentId)
                        : null) === person.departmentId
                    }
                  >
                    {savingDepartment ? 'Saving…' : 'Save department'}
                  </Button>
                  {departmentSaveError ? (
                    <Alert tone="error">{departmentSaveError}</Alert>
                  ) : null}
                  {departmentSaved ? (
                    <Alert tone="success">Department updated.</Alert>
                  ) : null}
                </form>
              </CardContent>
            </Card>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Employment</CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  className="flex flex-col gap-4"
                  onSubmit={handleProfileSubmit}
                >
                  <TextField
                    label="Position"
                    name="position"
                    value={position}
                    disabled={savingProfile || isInactive}
                    onChange={(event) => {
                      setPosition(event.target.value)
                      setProfileSaved(false)
                      setProfileError(null)
                    }}
                  />
                  <TextField
                    label="Employee number"
                    name="employeeNumber"
                    value={employeeNumber}
                    disabled={savingProfile || isInactive}
                    onChange={(event) => {
                      setEmployeeNumber(event.target.value)
                      setProfileSaved(false)
                      setProfileError(null)
                    }}
                  />
                  <DateField
                    label="Start date"
                    name="employmentStartDate"
                    value={employmentStartDate}
                    disabled={savingProfile || isInactive}
                    onChange={(event) => {
                      setEmploymentStartDate(event.target.value)
                      setProfileSaved(false)
                      setProfileError(null)
                    }}
                  />
                  <Button
                    type="submit"
                    className="w-fit"
                    disabled={savingProfile || isInactive}
                  >
                    {savingProfile ? 'Saving…' : 'Save employment'}
                  </Button>
                  {profileError ? (
                    <Alert tone="error">{profileError}</Alert>
                  ) : null}
                  {profileSaved ? (
                    <Alert tone="success">Employment details updated.</Alert>
                  ) : null}
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Offboarding</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {offboardingError ? (
                  <Alert tone="error">{offboardingError}</Alert>
                ) : null}
                {offboarding ? (
                  <>
                    <p className="m-0 text-sm text-muted-foreground">
                      {formatDays(offboarding.payoutDays)} unused days
                      {offboarding.estimatedPayoutZar != null
                        ? ` · about ${formatZar(offboarding.estimatedPayoutZar)}`
                        : offboarding.dailyRateZar == null
                          ? ' · no daily rate on file'
                          : ''}
                    </p>
                    {offboarding.balances.length > 0 ? (
                      <ul className="m-0 list-none space-y-1 p-0 text-sm">
                        {offboarding.balances.map((balance) => (
                          <li key={balance.leaveType}>
                            {balance.leaveType}:{' '}
                            {balance.hasBalance
                              ? `${formatDays(balance.available ?? 0)} available`
                              : 'No limit'}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ) : null}
                {isInactive ? (
                  <p className="m-0 text-sm text-muted-foreground">
                    This person is inactive
                    {person.deactivatedAt
                      ? ` since ${person.deactivatedAt.slice(0, 10)}`
                      : ''}
                    . They cannot sign in.
                  </p>
                ) : isSelf ? (
                  <p className="m-0 text-sm text-muted-foreground">
                    You cannot deactivate your own account.
                  </p>
                ) : (
                  <Button
                    type="button"
                    variant="destructive"
                    className="w-fit"
                    onClick={() => setConfirmDeactivate(true)}
                  >
                    Deactivate account
                  </Button>
                )}
                {deactivateError ? (
                  <Alert tone="error">{deactivateError}</Alert>
                ) : null}
              </CardContent>
            </Card>
          </section>
        </>
      ) : null}

      <AlertDialog open={confirmDeactivate} onOpenChange={setConfirmDeactivate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Deactivate this person?</AlertDialogTitle>
            <AlertDialogDescription>
              They keep their leave history and cannot sign in. This does not
              delete the account.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deactivating}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deactivating}
              onClick={(event) => {
                event.preventDefault()
                void handleDeactivate()
              }}
            >
              {deactivating ? 'Deactivating…' : 'Deactivate'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  )
}

function BalanceMetric({
  label,
  value,
  detail,
}: {
  label: string
  value: string
  detail?: string
}) {
  return (
    <div>
      <p className="m-0 text-xs text-muted-foreground">{label}</p>
      <p className="m-0 mt-1 text-lg font-semibold tabular-nums">{value}</p>
      {detail ? (
        <p className="m-0 mt-0.5 text-xs text-muted-foreground">{detail}</p>
      ) : null}
    </div>
  )
}
