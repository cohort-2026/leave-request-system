import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Link } from 'react-router-dom'
import { PageShell } from '../../../app/layouts/PageShell'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { ApiError } from '../../../services/api'
import { Alert } from '../../../shared/components'
import { paths } from '../../../shared/constants/paths'
import {
  deleteScimToken,
  getScimTokenStatus,
  rotateScimToken,
} from '../scimApi'

function apiErrorMessage(error: unknown, fallback: string) {
  if (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 503)
  ) {
    return 'The SCIM token API is not available yet.'
  }
  return error instanceof ApiError ? error.message : fallback
}

function formatCreatedAt(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export function ScimSettingsPage() {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [hasToken, setHasToken] = useState(false)
  const [createdAt, setCreatedAt] = useState<string | null>(null)
  const [rawToken, setRawToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true

    getScimTokenStatus()
      .then((status) => {
        if (!active) return
        setHasToken(status.exists)
        setCreatedAt(status.createdAt)
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            apiErrorMessage(loadError, 'Could not load SCIM token status.'),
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

  async function handleRotate() {
    setBusy(true)
    setError(null)
    setNotice(null)
    setRawToken(null)
    setCopied(false)

    try {
      const result = await rotateScimToken()
      if (!result.token) {
        throw new Error('The SCIM API did not return a token.')
      }
      setHasToken(true)
      setCreatedAt(result.createdAt)
      setRawToken(result.token)
      setNotice(
        'Token rotated. Copy and save it now; it will not be shown again.',
      )
    } catch (rotateError: unknown) {
      setError(
        apiErrorMessage(rotateError, 'Could not rotate the SCIM token.'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    setBusy(true)
    setError(null)
    setNotice(null)

    try {
      await deleteScimToken()
      setHasToken(false)
      setCreatedAt(null)
      setRawToken(null)
      setCopied(false)
      setNotice(
        'SCIM token deleted. Provisioning is disabled until a new token is created.',
      )
    } catch (deleteError: unknown) {
      setError(
        apiErrorMessage(deleteError, 'Could not delete the SCIM token.'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleCopy() {
    if (!rawToken) return
    try {
      await navigator.clipboard.writeText(rawToken)
      setCopied(true)
      setError(null)
    } catch {
      setError('Could not copy the token. Select and copy it manually.')
    }
  }

  return (
    <PageShell title="SCIM provisioning" eyebrow="Company admin">
      <div className="grid max-w-3xl gap-5">
        <p className="text-sm leading-6 text-muted-foreground">
          Primary way to add people. Use CSV import only if you have no identity
          provider.{' '}
          <Link
            className="font-medium text-primary underline-offset-4 hover:underline"
            to={paths.adminImport}
          >
            Go to CSV import
          </Link>
          .
        </p>

        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <Card className="border-border/70 shadow-sm">
          <CardHeader className="border-b border-border/70">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
                <KeyRound className="size-5" aria-hidden="true" />
              </span>
              <div className="grid gap-1">
                <CardTitle>SCIM bearer token</CardTitle>
                <CardDescription>
                  Use this token as a Bearer credential for your identity
                  provider. Rotating it immediately invalidates the previous
                  token.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="grid gap-4 pt-5">
            {loading ? (
              <p className="text-sm text-muted-foreground" role="status">
                Loading SCIM token status…
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground" role="status">
                  {hasToken
                    ? `A token exists${createdAt ? ` (created ${formatCreatedAt(createdAt)})` : ''}. The existing token cannot be retrieved.`
                    : 'No SCIM token exists.'}
                </p>

                {rawToken ? (
                  <div className="grid gap-3 rounded-lg border border-border bg-muted/40 p-4">
                    <p className="m-0 text-sm font-medium">
                      Copy this token now. It is shown only once.
                    </p>
                    <code className="block break-all rounded-md bg-background p-3 text-sm">
                      {rawToken}
                    </code>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void handleCopy()}
                        disabled={busy}
                      >
                        {copied ? 'Copied' : 'Copy token'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setRawToken(null)
                          setCopied(false)
                        }}
                        disabled={busy}
                      >
                        Hide token
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-2 border-t border-border/70 pt-4">
                  <Button
                    type="button"
                    onClick={() => void handleRotate()}
                    disabled={busy}
                  >
                    {busy
                      ? 'Working…'
                      : hasToken
                        ? 'Rotate token'
                        : 'Create token'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleDelete()}
                    disabled={busy || !hasToken}
                  >
                    Delete token
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  )
}
