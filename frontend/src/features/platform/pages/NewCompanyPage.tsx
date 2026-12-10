import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Building2 } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { Input } from '../../../components/ui/input'
import { ApiError } from '../../../services/api'
import { Alert } from '../../../shared/components'
import { paths } from '../../../shared/constants/paths'
import { createPlatformCompany } from '../platformApi'

export function NewCompanyPage() {
  const [companyName, setCompanyName] = useState('')
  const [adminEmail, setAdminEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    companyName: string
    adminEmail: string
    emailSent: boolean
  } | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setResult(null)
    setSubmitting(true)

    try {
      const created = await createPlatformCompany(companyName, adminEmail)
      setResult({
        companyName: created.company.name,
        adminEmail,
        emailSent: created.adminEmailSent,
      })
      setCompanyName('')
      setAdminEmail('')
    } catch (submitError) {
      setError(
        submitError instanceof ApiError
          ? submitError.message
          : 'Could not create the company. Please try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <PageShell title="New company" eyebrow="Platform">
      <div className="grid max-w-3xl gap-5">
        <p className="text-sm leading-6 text-muted-foreground">
          Creates the company and its first administrator. The administrator
          receives an email link to set their password. A Starter plan is
          assigned initially; you can change it from the company list.
        </p>

        {error ? <Alert tone="error">{error}</Alert> : null}
        {result ? (
          <Alert tone={result.emailSent ? 'success' : 'error'}>
            {result.emailSent
              ? `Created ${result.companyName}. A password setup link was emailed to ${result.adminEmail}.`
              : `Created ${result.companyName}, but the password setup email to ${result.adminEmail} could not be sent. Check the mail service and use Forgot password to resend it.`}
          </Alert>
        ) : null}

        <Card className="border-border/70 shadow-sm">
          <CardHeader className="border-b border-border/70">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
                <Building2 className="size-5" aria-hidden="true" />
              </span>
              <div className="grid gap-1">
                <CardTitle>Company details</CardTitle>
                <CardDescription>
                  Add the workspace and its first administrator.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-5">
            <form
              className="grid gap-5"
              onSubmit={handleSubmit}
              aria-busy={submitting}
            >
              <label
                className="grid gap-2 text-sm font-medium"
                htmlFor="companyName"
              >
                Company name
                <Input
                  id="companyName"
                  name="companyName"
                  autoComplete="organization"
                  placeholder="Acme"
                  value={companyName}
                  onChange={(event) => setCompanyName(event.target.value)}
                  minLength={2}
                  maxLength={80}
                  required
                  disabled={submitting}
                />
              </label>
              <label
                className="grid gap-2 text-sm font-medium"
                htmlFor="adminEmail"
              >
                First admin email
                <Input
                  id="adminEmail"
                  type="email"
                  name="adminEmail"
                  autoComplete="email"
                  autoCapitalize="none"
                  placeholder="admin@acme.com"
                  value={adminEmail}
                  onChange={(event) => setAdminEmail(event.target.value)}
                  maxLength={254}
                  required
                  disabled={submitting}
                />
              </label>

              <div className="flex flex-col-reverse gap-3 border-t border-border/70 pt-5 sm:flex-row sm:justify-end">
                <Button asChild variant="outline">
                  <Link to={paths.platform}>Back to companies</Link>
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Creating…' : 'Create company'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  )
}
