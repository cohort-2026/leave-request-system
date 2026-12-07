import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { PageShell } from '../../../app/layouts/PageShell'
import {
  Alert,
  Button,
  DateField,
  Select,
  TextField,
} from '../../../shared/components'
import { paths } from '../../../shared/constants/paths'
import { ApiError } from '../../../services/api'
import { onboard, previewOnboard, type OnboardPreview } from '../api'

const MIN_PASSWORD_LENGTH = 8
const PASSWORD_TOO_SHORT = 'Password must be at least 8 characters'
const ONBOARD_LINK_BAD = 'This invite link is invalid or has been disabled.'

export function OnboardPage() {
  const { token } = useParams()
  const navigate = useNavigate()
  const inviteToken = token?.trim() ?? ''

  const [preview, setPreview] = useState<OnboardPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(true)
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [position, setPosition] = useState('')
  const [employmentStartDate, setEmploymentStartDate] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!inviteToken) return
    let cancelled = false
    setPreviewLoading(true)
    previewOnboard(inviteToken)
      .then((body) => {
        if (!cancelled) setPreview(body)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (
          error instanceof ApiError &&
          (error.status === 400 || error.status === 404)
        ) {
          navigate(paths.onboardDisabled, { replace: true })
          return
        }
        setFormError(
          error instanceof ApiError
            ? error.message
            : 'Could not load this invite.',
        )
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [inviteToken, navigate])

  if (!inviteToken) {
    return <Navigate to={paths.onboardDisabled} replace />
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErrors({})
    setFormError('')

    if (password !== confirmPassword) {
      setErrors({ confirmPassword: 'Passwords do not match.' })
      return
    }

    if (password.length < MIN_PASSWORD_LENGTH) {
      setErrors({ password: `${PASSWORD_TOO_SHORT}.` })
      return
    }

    setSubmitting(true)

    try {
      await onboard(inviteToken, email, password, displayName, {
        employeeNumber: employeeNumber.trim() || undefined,
        position: position.trim() || undefined,
        employmentStartDate: employmentStartDate || undefined,
        departmentId: departmentId ? Number(departmentId) : null,
      })
      navigate(paths.verify, { replace: true, state: { email } })
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 400 && error.message === ONBOARD_LINK_BAD) {
          navigate(paths.onboardDisabled, { replace: true })
          return
        }
        if (error.status === 400 && error.message === PASSWORD_TOO_SHORT) {
          setErrors({ ...error.fieldErrors, password: error.message })
        } else {
          setErrors(error.fieldErrors)
          setFormError(error.message)
        }
      } else {
        setFormError('Unable to join this company. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const companyName = preview?.companyName?.trim()
  const title = companyName ? `Join ${companyName}` : 'Join your company'

  return (
    <PageShell title={title}>
      <p className="text-muted-foreground">
        Use the invite from your company. Enter your details to create your
        account.
      </p>
      {previewLoading ? (
        <p className="text-sm text-muted-foreground">Loading invite…</p>
      ) : null}
      {formError ? <Alert tone="error">{formError}</Alert> : null}
      <form
        className="auth-form"
        onSubmit={handleSubmit}
        aria-busy={submitting}
      >
        <TextField
          label="Your name"
          name="displayName"
          autoComplete="name"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          error={errors.displayName}
          required
          disabled={submitting}
        />
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={errors.email}
          required
          disabled={submitting}
        />
        <TextField
          label="Employee number"
          name="employeeNumber"
          value={employeeNumber}
          onChange={(event) => setEmployeeNumber(event.target.value)}
          error={errors.employeeNumber}
          disabled={submitting}
        />
        <TextField
          label="Position"
          name="position"
          value={position}
          onChange={(event) => setPosition(event.target.value)}
          error={errors.position}
          disabled={submitting}
        />
        <DateField
          label="Start date"
          name="employmentStartDate"
          value={employmentStartDate}
          onChange={(event) => setEmploymentStartDate(event.target.value)}
          error={errors.employmentStartDate}
          disabled={submitting}
        />
        {preview && preview.departments.length > 0 ? (
          <Select
            label="Department"
            name="departmentId"
            value={departmentId}
            onChange={(event) => setDepartmentId(event.target.value)}
            error={errors.departmentId}
            disabled={submitting}
          >
            <option value="">No department yet</option>
            {preview.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </Select>
        ) : null}
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={errors.password}
          hint="Must be at least 8 characters."
          required
          disabled={submitting}
        />
        <TextField
          label="Confirm password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          error={errors.confirmPassword}
          required
          disabled={submitting}
        />
        <Button variant="primary" type="submit" disabled={submitting}>
          {submitting ? 'Joining…' : 'Join company'}
        </Button>
      </form>
      <p className="auth-footer">
        Already have an account? <Link to={paths.login}>Sign in</Link>
      </p>
    </PageShell>
  )
}
