import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { PageShell } from '../../../app/layouts/PageShell'
import { Alert, AlertDescription } from '../../../components/ui/alert'
import { Button } from '../../../components/ui/button'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '../../../components/ui/breadcrumb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
} from '../../../components/ui/item'
import { ApiError } from '../../../services/api'
import { leaveBalancePath, paths } from '../../../shared/constants/paths'
import { getLeaveTypePolicy, type LeavePolicy } from '../leavePolicyApi'

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

export function LeavePolicyPage() {
  const { typeId: rawTypeId } = useParams()
  const typeId = Number(rawTypeId)
  const validId = Number.isInteger(typeId) && typeId > 0
  const [policy, setPolicy] = useState<LeavePolicy | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!validId) {
      setLoading(false)
      setError('Invalid leave type.')
      return
    }
    let cancelled = false
    getLeaveTypePolicy(typeId)
      .then((data) => {
        if (!cancelled) {
          setPolicy(data)
          setError(null)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(getErrorMessage(loadError, 'Could not load this policy.'))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [typeId, validId])

  return (
    <PageShell
      title={policy ? `${policy.name} policy` : 'Leave policy'}
      action={
        <div className="flex flex-wrap gap-2">
          {validId ? (
            <Button asChild variant="outline">
              <Link to={leaveBalancePath(typeId)}>Balance details</Link>
            </Button>
          ) : null}
          <Button asChild>
            <Link to={paths.leaveNew}>Request leave</Link>
          </Button>
        </div>
      }
    >
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to={paths.home}>Home</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{policy?.name ?? 'Policy'}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading policy…</p>
      ) : null}

      {!loading && policy ? (
        <Card>
          <CardHeader>
            <CardTitle>{policy.name}</CardTitle>
            <CardDescription>{policy.summary}</CardDescription>
          </CardHeader>
          <CardContent>
            <ItemGroup>
              {policy.sentences
                .filter((sentence) => sentence !== policy.summary)
                .map((sentence) => (
                  <Item key={sentence} variant="muted">
                    <ItemContent>
                      <ItemDescription>{sentence}</ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
            </ItemGroup>
          </CardContent>
        </Card>
      ) : null}
    </PageShell>
  )
}
