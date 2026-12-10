import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { CalendarDays, CalendarX, Check, Clock3, Info } from 'lucide-react'
import { toast } from 'sonner'
import { PageShell } from '../../../app/layouts/PageShell'
import { useAuth } from '../../../app/providers/useAuth'
import { useCompanyBrand } from '../../../app/providers/CompanyBrandProvider'
import { Alert, AlertDescription } from '../../../components/ui/alert'
import { Avatar, AvatarFallback } from '../../../components/ui/avatar'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '../../../components/ui/item'
import { Progress } from '../../../components/ui/progress'
import { Skeleton } from '../../../components/ui/skeleton'
import { ApiError } from '../../../services/api'
import {
  leaveBalancePath,
  leavePolicyPath,
  paths,
  teamReviewPath,
} from '../../../shared/constants/paths'
import { StatusBadge } from '../../../shared/components/StatusBadge'
import { approveTeamRequest } from '../leaveApi'
import { getLeaveBalances, type LeaveBalance } from '../balancesApi'
import {
  fetchHomeBriefing,
  type HomeAwayPerson,
  type HomeHoliday,
  type HomeQueueItem,
  type HomeRecentRequest,
  type HomeSummary,
} from '../homeApi'

type TypeColour = 'violet' | 'rose' | 'amber' | 'sky' | 'slate' | 'teal'

const colourStyles: Record<
  TypeColour,
  { card: string; square: string; figure: string; track: string; bar: string }
> = {
  violet: {
    card: 'bg-violet-50! ring-violet-200!',
    square: 'bg-violet-600',
    figure: 'text-violet-800',
    track: 'bg-violet-100!',
    bar: '[&>[data-slot=progress-indicator]]:bg-violet-600!',
  },
  rose: {
    card: 'bg-rose-50! ring-rose-200!',
    square: 'bg-rose-500',
    figure: 'text-rose-800',
    track: 'bg-rose-100!',
    bar: '[&>[data-slot=progress-indicator]]:bg-rose-500!',
  },
  amber: {
    card: 'bg-amber-50! ring-amber-200!',
    square: 'bg-amber-500',
    figure: 'text-amber-800',
    track: 'bg-amber-100!',
    bar: '[&>[data-slot=progress-indicator]]:bg-amber-500!',
  },
  sky: {
    card: 'bg-sky-50! ring-sky-200!',
    square: 'bg-sky-500',
    figure: 'text-sky-800',
    track: 'bg-sky-100!',
    bar: '[&>[data-slot=progress-indicator]]:bg-sky-500!',
  },
  slate: {
    card: 'bg-slate-50! ring-slate-200!',
    square: 'bg-slate-500',
    figure: 'text-slate-800',
    track: 'bg-slate-200!',
    bar: '[&>[data-slot=progress-indicator]]:bg-slate-500!',
  },
  teal: {
    card: 'bg-teal-50! ring-teal-200!',
    square: 'bg-teal-500',
    figure: 'text-teal-800',
    track: 'bg-teal-100!',
    bar: '[&>[data-slot=progress-indicator]]:bg-teal-500!',
  },
}

function colourFor(leaveType: string): TypeColour {
  const name = leaveType.toLowerCase()
  if (name.includes('annual')) return 'violet'
  if (name.includes('sick')) return 'rose'
  if (name.includes('family')) return 'amber'
  if (name.includes('parental')) return 'sky'
  if (name.includes('unpaid')) return 'slate'
  if (name.includes('study')) return 'teal'
  return 'slate'
}

function formatDays(days: number) {
  return String(Number(days.toFixed(2)))
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function formatDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return value
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

function dateRange(startDate: string, endDate: string) {
  return `${formatDate(startDate)} – ${formatDate(endDate)}`
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function canQuickApprove(item: HomeQueueItem): boolean {
  const hasDocument =
    Boolean(item.supportingFileName) || Boolean(item.documentRequired)
  return item.clashCount === 0 && !hasDocument
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold text-foreground">{value}</dd>
    </div>
  )
}

function BalanceCard({ balance }: { balance: LeaveBalance }) {
  const styles = colourStyles[colourFor(balance.leaveType)]
  const unlimited = !balance.hasBalance
  const showProgress = !unlimited && balance.entitled > 0
  const committed = balance.taken + balance.pending
  const progress = showProgress
    ? (committed / balance.entitled) * 100
    : 0
  const href = balance.leaveTypeId
    ? leaveBalancePath(balance.leaveTypeId)
    : null

  const card = (
    <Card
      className={`shadow-sm [--card-spacing:--spacing(5)] ${styles.card} ${
        href ? 'transition-shadow hover:shadow-md' : ''
      }`}
      data-leave-type={balance.leaveType}
    >
      <CardContent className="grid gap-4">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-3 shrink-0 rounded-[3px] ${styles.square}`}
          />
          <h2 className="truncate text-sm font-medium text-foreground">
            {balance.leaveType}
          </h2>
        </div>
        <div className="grid gap-0.5">
          <p
            className={`text-4xl leading-none font-semibold tracking-tight ${styles.figure}`}
          >
            {unlimited ? 'No limit' : formatDays(balance.available ?? 0)}
          </p>
          <p className="text-xs text-muted-foreground">
            {unlimited ? 'Available' : 'Days available'}
          </p>
        </div>
        {showProgress ? (
          <Progress
            value={progress}
            aria-label={`${balance.leaveType} days used or pending`}
            className={`h-1.5 ${styles.track} ${styles.bar}`}
          />
        ) : null}
        <dl
          className={`grid gap-3 ${unlimited ? 'grid-cols-2' : 'grid-cols-3'}`}
        >
          {unlimited ? null : (
            <Stat label="Entitled" value={formatDays(balance.entitled)} />
          )}
          <Stat label="Taken" value={formatDays(balance.taken)} />
          <Stat label="Pending" value={formatDays(balance.pending)} />
        </dl>
        {!unlimited && balance.carryRemaining > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">
            {formatDays(balance.carryRemaining)} carried
            {balance.carryExpiresOn
              ? ` until ${balance.carryExpiresOn}`
              : ''}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )

  if (!href) return card
  return (
    <Link
      to={href}
      className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${balance.leaveType} balance details`}
    >
      {card}
    </Link>
  )
}

function BalanceSkeletons() {
  return (
    <div
      aria-busy="true"
      className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
    >
      <span className="sr-only" role="status">
        Loading your leave balances
      </span>
      {[0, 1, 2].map((index) => (
        <Card key={index} aria-hidden="true">
          <CardContent className="grid gap-4 pt-4">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-1.5 w-full" />
            <div className="grid grid-cols-3 gap-3">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function EmptyMessage({ children }: { children: string }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

function AwayPeopleList({
  people,
  unavailableText,
  emptyText,
}: {
  people: HomeAwayPerson[] | undefined
  unavailableText: string
  emptyText: string
}) {
  if (people === undefined) return <EmptyMessage>{unavailableText}</EmptyMessage>
  if (people.length === 0) return <EmptyMessage>{emptyText}</EmptyMessage>

  return (
    <ItemGroup>
      {people.map((person) => (
        <Item key={person.id} variant="outline" className="flex-nowrap">
          <ItemMedia>
            <Avatar className="size-8">
              <AvatarFallback>{initials(person.displayName)}</AvatarFallback>
            </Avatar>
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{person.displayName}</ItemTitle>
            <ItemDescription>
              {person.leaveType} · {dateRange(person.startDate, person.endDate)}
            </ItemDescription>
          </ItemContent>
          {person.departmentName ? (
            <ItemActions>
              <Badge variant="secondary">{person.departmentName}</Badge>
            </ItemActions>
          ) : null}
        </Item>
      ))}
    </ItemGroup>
  )
}

function UpcomingList({
  requests,
}: {
  requests: HomeRecentRequest[] | undefined
}) {
  if (requests === undefined) {
    return <EmptyMessage>Upcoming leave details are not available yet.</EmptyMessage>
  }
  if (requests.length === 0) {
    return <EmptyMessage>You have no upcoming leave requests.</EmptyMessage>
  }

  return (
    <ItemGroup>
      {requests.map((request) => (
        <Item key={request.id} variant="outline" className="flex-nowrap">
          <ItemMedia>
            <CalendarDays className="size-4 text-muted-foreground" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{request.leaveType}</ItemTitle>
            <ItemDescription>
              {dateRange(request.startDate, request.endDate)}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <StatusBadge status={request.status} />
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  )
}

function HolidayList({ holidays }: { holidays: HomeHoliday[] | undefined }) {
  if (holidays === undefined) {
    return <EmptyMessage>Holiday dates are not available yet.</EmptyMessage>
  }
  if (holidays.length === 0) {
    return <EmptyMessage>No upcoming holidays are listed.</EmptyMessage>
  }

  return (
    <ItemGroup>
      {holidays.map((holiday, index) => (
        <Item key={holiday.id ?? `${holiday.date}-${index}`} variant="muted">
          <ItemMedia>
            <CalendarDays className="size-4 text-muted-foreground" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{holiday.name}</ItemTitle>
            <ItemDescription>{formatDate(holiday.date)}</ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  )
}

function QuickApproveQueue({
  requests,
  approvingId,
  onApprove,
}: {
  requests: HomeQueueItem[] | undefined
  approvingId: string | null
  onApprove: (id: string | number) => void
}) {
  if (requests === undefined) {
    return <EmptyMessage>Approval details are not available yet.</EmptyMessage>
  }
  if (requests.length === 0) {
    return <EmptyMessage>There are no requests waiting for you.</EmptyMessage>
  }

  return (
    <ItemGroup>
      {requests.map((request) => {
        const requestId = String(request.id)
        const quickApprove = canQuickApprove(request)

        return (
          <Item
            key={requestId}
            variant="outline"
            className="items-start sm:flex-nowrap"
          >
            <ItemMedia>
              <Avatar className="size-9">
                <AvatarFallback>{initials(request.employeeName)}</AvatarFallback>
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{request.employeeName}</ItemTitle>
              <ItemDescription>
                {request.leaveType} · {dateRange(request.startDate, request.endDate)}
              </ItemDescription>
              <div className="mt-1 flex flex-wrap gap-2">
                <Badge variant="outline">
                  {request.workingDays}{' '}
                  {request.workingDays === 1 ? 'working day' : 'working days'}
                </Badge>
                {request.clashCount == null ? (
                  <Badge variant="secondary">Clash check unavailable</Badge>
                ) : request.clashCount > 0 ? (
                  <Badge variant="destructive">
                    {request.clashCount}{' '}
                    {request.clashCount === 1 ? 'clash' : 'clashes'}
                  </Badge>
                ) : (
                  <Badge variant="secondary">No clashes</Badge>
                )}
                {request.documentRequired ? (
                  <Badge variant="destructive">Document required</Badge>
                ) : request.supportingFileName ? (
                  <Badge variant="outline">Document attached</Badge>
                ) : (
                  <Badge variant="secondary">No document</Badge>
                )}
              </div>
            </ItemContent>
            <ItemActions className="ml-auto w-full justify-end sm:w-auto">
              {quickApprove ? (
                <Button
                  type="button"
                  disabled={approvingId !== null}
                  onClick={() => onApprove(request.id)}
                >
                  {approvingId === requestId ? (
                    <>
                      <Clock3 aria-hidden="true" />
                      Approving…
                    </>
                  ) : (
                    <>
                      <Check aria-hidden="true" />
                      Quick approve
                    </>
                  )}
                </Button>
              ) : (
                <Button asChild variant="outline">
                  <Link to={teamReviewPath(requestId)}>Review details</Link>
                </Button>
              )}
            </ItemActions>
          </Item>
        )
      })}
    </ItemGroup>
  )
}

function StaffBriefing({
  briefing,
  policyTypeId,
}: {
  briefing: HomeSummary
  policyTypeId: number | null
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(18rem,0.7fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Coming up</CardTitle>
          <CardDescription>Your upcoming leave</CardDescription>
        </CardHeader>
        <CardContent>
          <UpcomingList requests={briefing.comingUp} />
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Who’s away this week</CardTitle>
          </CardHeader>
          <CardContent>
            <AwayPeopleList
              people={briefing.awayThisWeek}
              unavailableText="Team leave details are not available yet."
              emptyText="No one else is listed as away this week."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Holidays</CardTitle>
          </CardHeader>
          <CardContent>
            <HolidayList holidays={briefing.holidays} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Good to know</CardTitle>
          </CardHeader>
          <CardContent>
            {briefing.goodToKnow === undefined ? (
              <EmptyMessage>Helpful leave information is not available yet.</EmptyMessage>
            ) : briefing.goodToKnow.length === 0 ? (
              <EmptyMessage>There are no updates to share.</EmptyMessage>
            ) : (
              <ItemGroup>
                {briefing.goodToKnow.map((note, index) => {
                  const text = typeof note === 'string' ? note : note.text
                  const typeId =
                    typeof note === 'string' ? undefined : note.leaveTypeId
                  return (
                    <Item key={`${text}-${index}`} variant="muted">
                      <ItemMedia>
                        <Info className="size-4 text-muted-foreground" />
                      </ItemMedia>
                      <ItemContent>
                        {typeId ? (
                          <ItemDescription>
                            <Link
                              to={leavePolicyPath(typeId)}
                              className="text-foreground underline-offset-4 hover:underline"
                            >
                              {text}
                            </Link>
                          </ItemDescription>
                        ) : (
                          <ItemDescription>{text}</ItemDescription>
                        )}
                      </ItemContent>
                    </Item>
                  )
                })}
                {policyTypeId ? (
                  <Item variant="muted">
                    <ItemMedia>
                      <Info className="size-4 text-muted-foreground" />
                    </ItemMedia>
                    <ItemContent>
                      <ItemDescription>
                        <Link
                          to={leavePolicyPath(policyTypeId)}
                          className="font-medium text-primary underline-offset-4 hover:underline"
                        >
                          Read the leave policy
                        </Link>
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ) : null}
              </ItemGroup>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function ManagerBriefing({
  briefing,
  approvingId,
  onApprove,
}: {
  briefing: HomeSummary
  approvingId: string | null
  onApprove: (id: string | number) => void
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(18rem,0.7fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Waiting for you</CardTitle>
          <CardDescription>
            Quick approve is available only when checks are clear and no
            document is required or attached.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QuickApproveQueue
            requests={briefing.waitingForYou}
            approvingId={approvingId}
            onApprove={onApprove}
          />
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Away today</CardTitle>
          </CardHeader>
          <CardContent>
            <AwayPeopleList
              people={briefing.awayToday}
              unavailableText="Team availability for today is not available yet."
              emptyText="No one is listed as away today."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Away this week</CardTitle>
          </CardHeader>
          <CardContent>
            <AwayPeopleList
              people={briefing.awayThisWeek}
              unavailableText="Team availability this week is not available yet."
              emptyText="No one is listed as away this week."
            />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function LiabilityCard({ briefing }: { briefing: HomeSummary }) {
  const liability = briefing.liability
  if (!liability) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Leave liability</CardTitle>
          <CardDescription>Company-wide leave balance summary</CardDescription>
        </CardHeader>
        <CardContent>
          <EmptyMessage>Liability details are not available yet.</EmptyMessage>
        </CardContent>
      </Card>
    )
  }

  const remaining = liability.totalDaysRemaining
  const used = liability.totalDaysUsed
  const total = used == null ? null : remaining + used
  const progress =
    used != null && total != null && total > 0 ? (used / total) * 100 : 0

  return (
    <Card>
      <CardHeader>
        <CardTitle>Leave liability</CardTitle>
        <CardDescription>Company-wide leave balance summary</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div>
          <p className="text-4xl font-semibold tracking-tight text-foreground">
            {formatDays(remaining)}
          </p>
          <p className="text-sm text-muted-foreground">
            days remaining across the company
          </p>
        </div>
        {used == null ? null : (
          <Progress
            value={progress}
            aria-label="Company leave days used"
            className="h-1.5"
          />
        )}
        <dl className="grid grid-cols-2 gap-3">
          {used == null ? null : (
            <Stat label="Days used" value={formatDays(used)} />
          )}
          {liability.employeeCount == null ? null : (
            <Stat
              label="Employees"
              value={String(liability.employeeCount)}
            />
          )}
        </dl>
      </CardContent>
    </Card>
  )
}

function HrBriefing({ briefing }: { briefing: HomeSummary }) {
  const waitingForHr = briefing.waitingForHr
  const sickPatternAlerts = briefing.sickPatternAlerts ?? []
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Company-wide today</CardTitle>
          <CardDescription>People away across the company</CardDescription>
        </CardHeader>
        <CardContent>
          <AwayPeopleList
            people={briefing.companyAwayToday}
            unavailableText="Company-wide availability is not available yet."
            emptyText="No one is listed as away today."
          />
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Approvals waiting</CardTitle>
            <CardDescription>Requests awaiting HR review</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {waitingForHr === undefined ? (
              <EmptyMessage>HR approval details are not available yet.</EmptyMessage>
            ) : waitingForHr.length === 0 ? (
              <EmptyMessage>There are no requests awaiting HR review.</EmptyMessage>
            ) : (
              <ItemGroup>
                {waitingForHr.map((request) => (
                  <Item
                    key={String(request.id)}
                    variant="outline"
                    className="items-start sm:flex-nowrap"
                  >
                    <ItemContent>
                      <ItemTitle>{request.employeeName}</ItemTitle>
                      <ItemDescription>
                        {request.leaveType} ·{' '}
                        {dateRange(request.startDate, request.endDate)}
                      </ItemDescription>
                      <Badge variant="secondary">
                        {request.workingDays}{' '}
                        {request.workingDays === 1 ? 'working day' : 'working days'}
                      </Badge>
                    </ItemContent>
                    <ItemActions>
                      <Button asChild size="sm" variant="outline">
                        <Link to={teamReviewPath(String(request.id))}>
                          Review
                        </Link>
                      </Button>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            )}
            <Link
              to={paths.teamQueue}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              View all approvals
            </Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sick pattern alerts</CardTitle>
            <CardDescription>
              More than two sick leave requests in the last 8 weeks
            </CardDescription>
          </CardHeader>
          <CardContent>
            {sickPatternAlerts.length === 0 ? (
              <EmptyMessage>No sick pattern alerts.</EmptyMessage>
            ) : (
              <ItemGroup>
                {sickPatternAlerts.map((alert) => (
                  <Item key={String(alert.id)} variant="outline">
                    <ItemMedia>
                      <Avatar>
                        <AvatarFallback>
                          {initials(alert.employeeName)}
                        </AvatarFallback>
                      </Avatar>
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{alert.employeeName}</ItemTitle>
                      <ItemDescription>
                        {alert.sickCount} sick leave requests
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Badge variant="destructive">Pattern</Badge>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            )}
          </CardContent>
        </Card>
        <LiabilityCard briefing={briefing} />
      </div>
    </div>
  )
}

export function HomePage() {
  const { session } = useAuth()
  const { branding } = useCompanyBrand()
  const [balances, setBalances] = useState<LeaveBalance[]>([])
  const [briefing, setBriefing] = useState<HomeSummary | null>(null)
  const [briefingMissing, setBriefingMissing] = useState(false)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!session || session.role === 'platform') return
    let cancelled = false

    async function load() {
      try {
        setLoading(true)
        setError(null)
        const briefingResult = await fetchHomeBriefing()
        const balanceData = briefingResult.data
          ? briefingResult.data.balances
          : await getLeaveBalances()
        if (cancelled) return
        setBalances(balanceData)
        setBriefing(briefingResult.data)
        setBriefingMissing(briefingResult.missingEndpoint)
      } catch (loadError: unknown) {
        if (!cancelled) {
          setError(
            getErrorMessage(loadError, 'Could not load your home briefing.'),
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [session])

  async function handleQuickApprove(itemId: string | number) {
    const id = String(itemId)
    if (approvingId) return
    setApprovingId(id)
    try {
      await approveTeamRequest(id)
      toast.success('Leave request approved')
      setBriefing((current) =>
        current
          ? {
              ...current,
              waitingForYou: (current.waitingForYou ?? []).filter(
                (request) => String(request.id) !== id,
              ),
            }
          : current,
      )
      window.dispatchEvent(new Event('team-queue-updated'))
    } catch (approveError: unknown) {
      toast.error(
        getErrorMessage(approveError, 'Could not approve this request.'),
      )
    } finally {
      setApprovingId(null)
    }
  }

  if (!session || session.role === 'platform') {
    return <Navigate to={session?.role === 'platform' ? paths.platform : paths.login} replace />
  }

  const isStaff = session.role === 'staff'
  const isManager = session.role === 'manager'
  const policyTypeId =
    balances.find(
      (row) => row.leaveType.trim().toLowerCase() === 'annual' && row.leaveTypeId,
    )?.leaveTypeId ??
    balances.find((row) => row.leaveTypeId)?.leaveTypeId ??
    null
  const title = isStaff
    ? 'Your leave'
    : isManager
      ? 'Team briefing'
      : 'Company briefing'
  const eyebrow = branding?.name ?? session.companyName ?? undefined

  return (
    <PageShell
      title={title}
      eyebrow={eyebrow}
      action={
        isStaff ? (
          <Button asChild>
            <Link to={paths.leaveNew}>Request leave</Link>
          </Button>
        ) : undefined
      }
    >
      {error ? (
        <Alert variant="destructive">
          <CalendarX aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {briefingMissing ? (
        <Alert>
          <AlertDescription>
            The home briefing is unavailable. Showing your leave balance cards
            only.
          </AlertDescription>
        </Alert>
      ) : null}

      {!briefingMissing && briefing && !loading ? (
        isStaff ? (
          <StaffBriefing briefing={briefing} policyTypeId={policyTypeId} />
        ) : isManager ? (
          <ManagerBriefing
            briefing={briefing}
            approvingId={approvingId}
            onApprove={(id) => void handleQuickApprove(id)}
          />
        ) : (
          <HrBriefing briefing={briefing} />
        )
      ) : null}

      <section aria-labelledby="balance-heading" className="grid gap-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="balance-heading" className="text-lg font-semibold">
              Your leave balances
            </h2>
            <p className="text-sm text-muted-foreground">
              Leave available to you
            </p>
          </div>
          <Link
            to={paths.leave}
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            View leave requests
          </Link>
        </div>
        {loading ? (
          <BalanceSkeletons />
        ) : balances.length > 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {balances.map((balance, index) => (
              <BalanceCard
                key={`${balance.leaveTypeId ?? 'type'}-${balance.leaveType}-${index}`}
                balance={balance}
              />
            ))}
          </div>
        ) : error ? null : (
          <p className="text-sm text-muted-foreground">
            No leave balances are available.
          </p>
        )}
      </section>
    </PageShell>
  )
}
