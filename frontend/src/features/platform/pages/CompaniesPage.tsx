import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Building2 } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../../../components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table'
import { ApiError } from '../../../services/api'
import { Alert } from '../../../shared/components'
import { paths } from '../../../shared/constants/paths'
import {
  fetchPlatformCompanies,
  platformPlans,
  updatePlatformCompanyPlan,
  updatePlatformCompanyStatus,
  type PlatformCompany,
  type PlatformPlanCode,
} from '../platformApi'

export function CompaniesPage() {
  const [companies, setCompanies] = useState<PlatformCompany[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [busyCompanyId, setBusyCompanyId] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    fetchPlatformCompanies()
      .then((result) => {
        if (active) {
          setCompanies(result)
          setError(null)
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            loadError instanceof ApiError
              ? loadError.message
              : 'Could not load companies.',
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

  return (
    <PageShell
      title="Companies"
      eyebrow="Platform"
      action={
        <Button asChild>
          <Link to={paths.platformNewCompany}>New company</Link>
        </Button>
      }
    >
      <p className="max-w-2xl text-sm text-muted-foreground">
        Company status, subscription plan, and seats used against each plan
        limit. Platform access does not open a company’s leave data.
      </p>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {actionMessage ? <Alert tone="success">{actionMessage}</Alert> : null}

      {loading ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading companies…
        </p>
      ) : error ? null : companies.length === 0 ? (
        <Empty className="rounded-xl border border-border bg-card py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Building2 className="size-5" />
            </EmptyMedia>
            <EmptyTitle>No companies yet</EmptyTitle>
            <EmptyDescription>
              New companies will appear here after they are created.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead scope="col">Company</TableHead>
                <TableHead scope="col">Plan</TableHead>
                <TableHead scope="col">Seats used</TableHead>
                <TableHead scope="col">Company status</TableHead>
                <TableHead scope="col">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {companies.map((company) => (
                <TableRow key={company.id}>
                  <TableCell>
                    <div className="grid gap-1">
                      <span className="font-medium text-foreground">
                        {company.name}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {company.slug}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="grid gap-1">
                      <span>{company.planName ?? 'No plan'}</span>
                      {company.subscriptionStatus ? (
                        <span className="text-xs capitalize text-muted-foreground">
                          {company.subscriptionStatus.replaceAll('_', ' ')}
                        </span>
                      ) : null}
                      <label className="sr-only" htmlFor={`plan-${company.id}`}>
                        Assign plan for {company.name}
                      </label>
                      <select
                        id={`plan-${company.id}`}
                        className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                        value={company.planCode ?? ''}
                        disabled={busyCompanyId === company.id}
                        onChange={async (event) => {
                          const plan = platformPlans.find(
                            (item) => item.code === event.target.value,
                          )
                          if (!plan) return

                          const planCode: PlatformPlanCode = plan.code
                          setError(null)
                          setActionMessage(null)
                          setBusyCompanyId(company.id)
                          try {
                            await updatePlatformCompanyPlan(company.id, planCode)
                            setCompanies((current) =>
                              current.map((item) =>
                                item.id === company.id
                                  ? {
                                      ...item,
                                      planCode: plan.code,
                                      planName: plan.name,
                                      seatLimit: plan.seatLimit,
                                      subscriptionStatus: 'active',
                                    }
                                  : item,
                              ),
                            )
                            setActionMessage(
                              `${company.name} is now on ${plan.name}.`,
                            )
                          } catch (actionError) {
                            setError(
                              actionError instanceof ApiError
                                ? actionError.message
                                : 'Could not update the company plan.',
                            )
                          } finally {
                            setBusyCompanyId(null)
                          }
                        }}
                      >
                        <option value="" disabled>
                          Select plan
                        </option>
                        {platformPlans.map((plan) => (
                          <option key={plan.code} value={plan.code}>
                            {plan.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </TableCell>
                  <TableCell className="font-medium tabular-nums">
                    {company.seatsUsed} / {company.seatLimit ?? '—'}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        company.status === 'active' ? 'secondary' : 'outline'
                      }
                      className="capitalize"
                    >
                      {company.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyCompanyId === company.id}
                      onClick={async () => {
                        const nextStatus =
                          company.status === 'active' ? 'suspended' : 'active'
                        setError(null)
                        setActionMessage(null)
                        setBusyCompanyId(company.id)
                        try {
                          await updatePlatformCompanyStatus(
                            company.id,
                            nextStatus,
                          )
                          setCompanies((current) =>
                            current.map((item) =>
                              item.id === company.id
                                ? { ...item, status: nextStatus }
                                : item,
                            ),
                          )
                          setActionMessage(
                            `${company.name} ${nextStatus === 'active' ? 'reactivated' : 'suspended'}.`,
                          )
                        } catch (actionError) {
                          setError(
                            actionError instanceof ApiError
                              ? actionError.message
                              : 'Could not update the company status.',
                          )
                        } finally {
                          setBusyCompanyId(null)
                        }
                      }}
                    >
                      {busyCompanyId === company.id
                        ? 'Saving…'
                        : company.status === 'active'
                          ? 'Suspend'
                          : 'Reactivate'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </PageShell>
  )
}
