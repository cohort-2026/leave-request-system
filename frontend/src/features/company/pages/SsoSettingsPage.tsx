import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { Alert, Button, TextField } from '../../../shared/components'
import { ApiError } from '../../../services/api'
import { getSsoSettings, saveSsoSettings } from '../api'

const emptySettings = {
  issuer: '',
  clientId: '',
  emailDomain: '',
  enabled: false,
  clientSecretConfigured: false,
}

export function SsoSettingsPage() {
  const [settings, setSettings] = useState(emptySettings)
  const [clientSecret, setClientSecret] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true

    getSsoSettings()
      .then((result) => {
        if (active) {
          setSettings({
            issuer: result.issuer ?? '',
            clientId: result.clientId ?? '',
            emailDomain: result.emailDomain ?? '',
            enabled: result.enabled ?? false,
            clientSecretConfigured: result.clientSecretConfigured ?? false,
          })
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            loadError instanceof ApiError &&
              (loadError.status === 404 || loadError.status === 503)
              ? 'The company SSO settings API is not available yet.'
              : loadError instanceof ApiError
                ? loadError.message
              : 'Unable to load company SSO settings.',
          )
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setNotice('')
    setSaving(true)

    try {
      const saved = await saveSsoSettings({
        issuer: settings.issuer.trim(),
        clientId: settings.clientId.trim(),
        emailDomain: settings.emailDomain.trim().replace(/^@/, ''),
        enabled: settings.enabled,
        ...(clientSecret ? { clientSecret } : {}),
      })
      setSettings({
        issuer: saved.issuer ?? settings.issuer,
        clientId: saved.clientId ?? settings.clientId,
        emailDomain: saved.emailDomain ?? settings.emailDomain,
        enabled: saved.enabled ?? settings.enabled,
        clientSecretConfigured:
          saved.clientSecretConfigured ??
          (Boolean(clientSecret) || settings.clientSecretConfigured),
      })
      setClientSecret('')
      setNotice('SSO settings saved.')
    } catch (saveError) {
      setError(
        saveError instanceof ApiError &&
          (saveError.status === 404 || saveError.status === 503)
          ? 'The company SSO settings API is not available yet. Settings were not saved.'
          : saveError instanceof ApiError
            ? saveError.message
          : 'Unable to save company SSO settings. Try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <PageShell title="Company SSO" eyebrow="Company admin">
      <div className="grid max-w-4xl gap-5">
        <p className="text-sm leading-6 text-muted-foreground">
          Configure the simulated identity provider. Sign-in still asks for
          the account password and authenticator. The login box stays hidden
          unless mock SSO is enabled.
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <Card className="border-border/70 shadow-sm">
          <CardHeader className="border-b border-border/70">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
                <ShieldCheck className="size-5" aria-hidden="true" />
              </span>
              <div className="grid gap-1">
                <CardTitle>Identity provider</CardTitle>
                <CardDescription>
                  Set the company details used by the local OpenID Connect
                  simulation.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-5">
            <form
              className="grid gap-5"
              onSubmit={handleSave}
              aria-busy={saving || loading}
            >
              <div className="grid gap-5 md:grid-cols-2">
                <TextField
                  label="Issuer URL"
                  name="sso-issuer"
                  type="url"
                  autoComplete="url"
                  value={settings.issuer}
                  onChange={(event) =>
                    setSettings((current) => ({
                      ...current,
                      issuer: event.target.value,
                    }))
                  }
                  placeholder="https://identity.example.com"
                  required={settings.enabled}
                  disabled={loading || saving}
                />
                <TextField
                  label="Client ID"
                  name="sso-client-id"
                  autoComplete="off"
                  value={settings.clientId}
                  onChange={(event) =>
                    setSettings((current) => ({
                      ...current,
                      clientId: event.target.value,
                    }))
                  }
                  required={settings.enabled}
                  disabled={loading || saving}
                />
                <TextField
                  label="Client secret"
                  name="sso-client-secret"
                  type="password"
                  autoComplete="new-password"
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  hint={
                    settings.clientSecretConfigured
                      ? 'A secret is saved. Leave blank to keep it, or enter a new value to replace it.'
                      : 'The secret is write-only and will not be shown after saving.'
                  }
                  required={settings.enabled && !settings.clientSecretConfigured}
                  disabled={loading || saving}
                />
                <TextField
                  label="Email domain"
                  name="sso-email-domain"
                  autoComplete="off"
                  value={settings.emailDomain}
                  onChange={(event) =>
                    setSettings((current) => ({
                      ...current,
                      emailDomain: event.target.value,
                    }))
                  }
                  placeholder="example.com"
                  hint="Used to match work email addresses to this company."
                  required={settings.enabled}
                  disabled={loading || saving}
                />
              </div>

              <div className="flex flex-col gap-4 rounded-xl border border-border/70 bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 text-primary">
                    <KeyRound className="size-5" aria-hidden="true" />
                  </span>
                  <div className="grid gap-1">
                    <label className="text-sm font-medium" htmlFor="sso-enabled">
                      Enable company SSO
                    </label>
                    <p className="m-0 text-sm leading-5 text-muted-foreground">
                      Simulated sign-in still requires the account password and
                      the usual authenticator step.
                    </p>
                  </div>
                </div>
                <input
                  id="sso-enabled"
                  className="size-4 shrink-0 accent-primary"
                  name="sso-enabled"
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(event) =>
                    setSettings((current) => ({
                      ...current,
                      enabled: event.target.checked,
                    }))
                  }
                  disabled={loading || saving}
                />
              </div>

              {loading ? (
                <p className="m-0 text-sm text-muted-foreground" role="status">
                  Loading SSO settings…
                </p>
              ) : null}
              <div className="flex justify-end border-t border-border/70 pt-5">
                <Button
                  variant="primary"
                  type="submit"
                  disabled={loading || saving}
                >
                  {loading
                    ? 'Loading…'
                    : saving
                      ? 'Saving…'
                      : 'Save SSO settings'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  )
}