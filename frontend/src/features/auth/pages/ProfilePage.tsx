import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { PageShell } from '../../../app/layouts/PageShell'
import { useAuth } from '../../../app/providers/useAuth'
import { Avatar, AvatarFallback } from '../../../components/ui/avatar'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { Separator } from '../../../components/ui/separator'
import { Input } from '../../../components/ui/input'
import { Label } from '../../../components/ui/label'
import { Alert } from '../../../shared/components'
import { paths } from '../../../shared/constants/paths'
import { ApiError } from '../../../services/api'
import { roleLabel } from '../../../shared/types/session'
import { NotificationPrefsCard } from '../../notifications/components/NotificationPrefsCard'
import {
  changePassword,
  confirmSignedInTotpEnroll,
  getTotpEnrollment,
  requestTotpReset,
  updateMe,
  type TotpEnrollmentChallenge,
} from '../api'
import {
  createMyDelegation,
  getMyDelegations,
  type ApproverDelegation,
  type EligibleDelegate,
} from '../delegationsApi'

const IS_DEV = import.meta.env.DEV

const TOTP_RESET_FALLBACK = IS_DEV
  ? 'Check your inbox (Mailpit in local dev) for a link to reset your authenticator.'
  : 'Check your inbox for a link to reset your authenticator.'

const statusLabel = {
  active: 'Active',
  pending_verification: 'Pending verification',
  inactive: 'Inactive',
} as const

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0].charAt(0)
  const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : ''
  return (first + last).toUpperCase()
}

function Field({
  label,
  name,
  ...props
}: { label: string; name: string } & Omit<
  ComponentProps<typeof Input>,
  'id' | 'name'
>) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} name={name} {...props} />
    </div>
  )
}

function Fact({
  label,
  value,
  extra,
}: {
  label: string
  value: ReactNode
  extra?: Record<string, string>
}) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="text-sm text-foreground" {...extra}>
        {value}
      </dd>
    </div>
  )
}

export function ProfilePage() {
  const { session, signIn } = useAuth()
  const [displayName, setDisplayName] = useState(session?.displayName ?? '')
  const [detailsMessage, setDetailsMessage] = useState('')
  const [detailsError, setDetailsError] = useState('')
  const [savingDetails, setSavingDetails] = useState(false)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordMessage, setPasswordMessage] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [savingPassword, setSavingPassword] = useState(false)

  const [enrollment, setEnrollment] = useState<TotpEnrollmentChallenge | null>(
    null,
  )
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [totpCode, setTotpCode] = useState('')
  const [totpMessage, setTotpMessage] = useState('')
  const [totpError, setTotpError] = useState('')
  const [totpBusy, setTotpBusy] = useState(false)
  const [delegations, setDelegations] = useState<ApproverDelegation[]>([])
  const [eligibleDelegates, setEligibleDelegates] = useState<EligibleDelegate[]>([])
  const [delegateUserId, setDelegateUserId] = useState('')
  const [delegationStartsOn, setDelegationStartsOn] = useState('')
  const [delegationEndsOn, setDelegationEndsOn] = useState('')
  const [delegationError, setDelegationError] = useState('')
  const [delegationMessage, setDelegationMessage] = useState('')
  const [delegationLoading, setDelegationLoading] = useState(true)
  const [delegationSaving, setDelegationSaving] = useState(false)

  useEffect(() => {
    if (session) {
      setDisplayName(session.displayName)
    }
  }, [session])

  useEffect(() => {
    let cancelled = false
    getTotpEnrollment()
      .then((pending) => {
        if (!cancelled) {
          setEnrollment(pending)
        }
      })
      .catch((error) => {
        if (cancelled) return
        if (!(error instanceof ApiError) || error.status !== 404) {
          setTotpError(
            error instanceof ApiError
              ? error.message
              : 'Unable to load authenticator enrollment.',
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (session?.role !== 'manager' && session?.role !== 'company_admin') return
    let cancelled = false
    getMyDelegations()
      .then((result) => {
        if (cancelled) return
        setDelegations(result.delegations)
        setEligibleDelegates(result.eligibleDelegates)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setDelegationError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load your delegations.',
        )
      })
      .finally(() => {
        if (!cancelled) setDelegationLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [session?.role])

  if (!session) {
    return <Navigate to={paths.login} replace />
  }

  async function handleDetails(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setDetailsError('')
    setDetailsMessage('')
    setSavingDetails(true)
    try {
      const next = await updateMe(displayName)
      signIn(next)
      setDetailsMessage('Display name saved.')
    } catch (error) {
      setDetailsError(
        error instanceof ApiError
          ? error.message
          : 'Unable to save your display name.',
      )
    } finally {
      setSavingDetails(false)
    }
  }

  async function handlePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPasswordError('')
    setPasswordMessage('')

    if (newPassword.length < 8) {
      setPasswordError('Password must be at least 8 characters')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match.')
      return
    }

    setSavingPassword(true)
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordMessage('Password updated. You are still signed in.')
    } catch (error) {
      setPasswordError(
        error instanceof ApiError
          ? error.message
          : 'Unable to change your password.',
      )
    } finally {
      setSavingPassword(false)
    }
  }

  async function handleTotpResetRequest() {
    setTotpError('')
    setTotpMessage('')
    setTotpBusy(true)
    try {
      const result = await requestTotpReset()
      setTotpMessage(result.message ?? TOTP_RESET_FALLBACK)
    } catch (error) {
      setTotpError(
        error instanceof ApiError
          ? error.message
          : 'Unable to send the authenticator reset email.',
      )
    } finally {
      setTotpBusy(false)
    }
  }

  async function handleEnroll(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTotpError('')
    setTotpMessage('')
    setTotpBusy(true)
    try {
      const { recoveryCodes: codes, ...nextSession } =
        await confirmSignedInTotpEnroll(totpCode)
      signIn(nextSession)
      setEnrollment(null)
      setTotpCode('')
      setRecoveryCodes(codes)
    } catch (error) {
      setTotpError(
        error instanceof ApiError
          ? error.message
          : 'Unable to confirm the authenticator.',
      )
    } finally {
      setTotpBusy(false)
    }
  }

  async function handleDelegation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!delegateUserId || delegationSaving) return
    setDelegationSaving(true)
    setDelegationError('')
    setDelegationMessage('')
    try {
      const created = await createMyDelegation({
        delegateUserId: Number(delegateUserId),
        startsOn: delegationStartsOn,
        endsOn: delegationEndsOn,
      })
      setDelegations((current) =>
        [...current, created].sort((left, right) =>
          left.startsOn.localeCompare(right.startsOn),
        ),
      )
      setDelegateUserId('')
      setDelegationStartsOn('')
      setDelegationEndsOn('')
      setDelegationMessage('Delegation saved.')
      window.dispatchEvent(new Event('team-queue-updated'))
    } catch (error) {
      setDelegationError(
        error instanceof ApiError
          ? error.message
          : 'Unable to save this delegation.',
      )
    } finally {
      setDelegationSaving(false)
    }
  }

  return (
    <PageShell title="Profile" eyebrow={roleLabel[session.role]}>
      <div className="grid gap-6 md:grid-cols-2 md:items-start">
        <div className="grid gap-6">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-4">
                <Avatar size="lg" className="data-[size=lg]:size-16">
                  <AvatarFallback className="bg-primary/15 text-lg font-medium text-primary">
                    {initials(session.displayName)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <CardTitle className="truncate">{session.displayName}</CardTitle>
                  <CardDescription className="truncate">
                    {session.email}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <form onSubmit={handleDetails}>
              <CardContent className="grid gap-5">
                {detailsError ? (
                  <Alert tone="error">{detailsError}</Alert>
                ) : null}
                {detailsMessage ? (
                  <Alert tone="success">{detailsMessage}</Alert>
                ) : null}
                <Field
                  label="Display name"
                  name="displayName"
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  disabled={savingDetails}
                />
                <dl className="grid gap-4 sm:grid-cols-2">
                  <Fact label="Email" value={session.email} />
                  <Fact label="Role" value={roleLabel[session.role]} />
                  <Fact
                    label="Company"
                    value={session.companyName ?? 'None'}
                    extra={{
                      'data-company-id': String(session.companyId ?? ''),
                    }}
                  />
                  <Fact
                    label="Status"
                    value={
                      <Badge variant="secondary">
                        {statusLabel[session.status]}
                      </Badge>
                    }
                  />
                </dl>
              </CardContent>
              <CardFooter className="justify-end">
                <Button type="submit" disabled={savingDetails}>
                  {savingDetails ? 'Saving…' : 'Save display name'}
                </Button>
              </CardFooter>
            </form>
          </Card>

          <NotificationPrefsCard />
        </div>

        <div className="grid gap-6">
          {session.role === 'manager' || session.role === 'company_admin' ? (
            <Card>
              <CardHeader>
                <CardTitle>While I’m away</CardTitle>
                <CardDescription>
                  Assign another reviewer for a date range. Delegates can review
                  your team only while the delegation is active.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                {delegationError ? (
                  <Alert tone="error">{delegationError}</Alert>
                ) : null}
                {delegationMessage ? (
                  <Alert tone="success">{delegationMessage}</Alert>
                ) : null}
                {delegationLoading ? (
                  <p className="text-sm text-muted-foreground">
                    Loading delegations…
                  </p>
                ) : delegations.length > 0 ? (
                  <ul className="m-0 grid list-none gap-3 p-0">
                    {delegations.map((delegation) => (
                      <li
                        key={delegation.id}
                        className="grid gap-1 text-sm sm:grid-cols-[1fr_auto]"
                      >
                        <span className="font-medium">
                          {delegation.delegateName}
                        </span>
                        <span className="text-muted-foreground">
                          {delegation.startsOn} – {delegation.endsOn}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No delegations scheduled.
                  </p>
                )}
                {!delegationLoading &&
                !delegationError &&
                eligibleDelegates.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No other active manager or HR reviewer is available to
                    delegate to.
                  </p>
                ) : null}
                <Separator />
                <form className="grid gap-4" onSubmit={handleDelegation}>
                  <div className="grid gap-2">
                    <Label htmlFor="delegationUser">Delegate to</Label>
                    <select
                      id="delegationUser"
                      name="delegationUser"
                      className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"
                      value={delegateUserId}
                      required
                      disabled={delegationSaving || eligibleDelegates.length === 0}
                      onChange={(event) => setDelegateUserId(event.target.value)}
                    >
                      <option value="">Choose a manager or HR reviewer</option>
                      {eligibleDelegates.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field
                      label="Starts on"
                      name="delegationStartsOn"
                      type="date"
                      max={delegationEndsOn || undefined}
                      value={delegationStartsOn}
                      required
                      disabled={
                        delegationSaving || eligibleDelegates.length === 0
                      }
                      onChange={(event) =>
                        setDelegationStartsOn(event.target.value)
                      }
                    />
                    <Field
                      label="Ends on"
                      name="delegationEndsOn"
                      type="date"
                      min={delegationStartsOn || undefined}
                      value={delegationEndsOn}
                      required
                      disabled={
                        delegationSaving || eligibleDelegates.length === 0
                      }
                      onChange={(event) =>
                        setDelegationEndsOn(event.target.value)
                      }
                    />
                  </div>
                  <div>
                    <Button
                      type="submit"
                      disabled={
                        delegationSaving || eligibleDelegates.length === 0
                      }
                    >
                      {delegationSaving ? 'Saving…' : 'Save delegation'}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : null}

          <form onSubmit={handlePassword}>
            <Card>
              <CardHeader>
                <CardTitle>Password</CardTitle>
                <CardDescription>
                  Use at least 8 characters. You stay signed in after changing
                  it.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                {passwordError ? (
                  <Alert tone="error">{passwordError}</Alert>
                ) : null}
                {passwordMessage ? (
                  <Alert tone="success">{passwordMessage}</Alert>
                ) : null}
                <Field
                  label="Current password"
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  required
                  disabled={savingPassword}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="New password"
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    required
                    disabled={savingPassword}
                  />
                  <Field
                    label="Confirm new password"
                    name="confirmNewPassword"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    required
                    disabled={savingPassword}
                  />
                </div>
              </CardContent>
              <CardFooter className="justify-end">
                <Button type="submit" disabled={savingPassword}>
                  {savingPassword ? 'Updating…' : 'Change password'}
                </Button>
              </CardFooter>
            </Card>
          </form>

          <Card>
            <CardHeader>
              <CardTitle>Authenticator</CardTitle>
              <CardDescription>
                Google Authenticator protects your sign-in with a 6-digit code.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {totpError ? <Alert tone="error">{totpError}</Alert> : null}
              {totpMessage ? <Alert tone="success">{totpMessage}</Alert> : null}

              {recoveryCodes.length > 0 ? (
                <>
                  <Alert tone="info">
                    Store these recovery codes somewhere safe. Each code works
                    once if you lose the authenticator. They will not be shown
                    again.
                  </Alert>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {recoveryCodes.map((item) => (
                      <li key={item}>
                        <code className="block rounded-md bg-muted px-2.5 py-1.5 font-mono text-sm">
                          {item}
                        </code>
                      </li>
                    ))}
                  </ul>
                  <div>
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => setRecoveryCodes([])}
                    >
                      Done
                    </Button>
                  </div>
                </>
              ) : null}

              {enrollment && recoveryCodes.length === 0 ? (
                <form className="grid gap-4" onSubmit={handleEnroll}>
                  <Alert tone="info">
                    Your previous authenticator was removed. Scan this QR with
                    Google Authenticator to set up a new one. If you cannot
                    scan, type the secret by hand.
                  </Alert>
                  <div
                    role="img"
                    aria-label="Authenticator QR code"
                    className="w-fit max-w-48 rounded-lg border bg-card p-3"
                    dangerouslySetInnerHTML={{ __html: enrollment.qrSvg }}
                  />
                  <dl>
                    <Fact
                      label="Secret"
                      value={
                        <code className="font-mono break-all">
                          {enrollment.secret}
                        </code>
                      }
                    />
                  </dl>
                  <Field
                    label="6-digit code"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(event) => setTotpCode(event.target.value)}
                    required
                    disabled={totpBusy}
                  />
                  <div>
                    <Button type="submit" disabled={totpBusy}>
                      {totpBusy ? 'Confirming…' : 'Confirm authenticator'}
                    </Button>
                  </div>
                </form>
              ) : null}

              {!enrollment && recoveryCodes.length === 0 ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Resetting Google Authenticator requires an email
                    confirmation. Your current authenticator keeps working until
                    you open the link.
                  </p>
                  <div>
                    <Button
                      variant="outline"
                      type="button"
                      disabled={totpBusy}
                      onClick={() => void handleTotpResetRequest()}
                    >
                      {totpBusy ? 'Sending…' : 'Email authenticator reset link'}
                    </Button>
                  </div>
                  {IS_DEV ? (
                    <p className="text-xs text-muted-foreground">
                      Open <a href="http://localhost:8025">Mailpit</a> to read
                      the link in local development.
                    </p>
                  ) : null}
                </>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </PageShell>
  )
}
