import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { CalendarX } from 'lucide-react'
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../../../components/ui/empty'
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
import { StatusBadge } from '../../../shared/components/StatusBadge'
import { paths } from '../../../shared/constants/paths'
import { ApiError } from '../../../services/api'
import { approveTeamRequest } from '../../leave/leaveApi'
import { getLeaveBalances, type LeaveBalance } from '../balancesApi'
import {
  fetchHomeBriefing,
  type HomeAwayPerson,
  type HomeQueueItem,
  type HomeSummary,
} from '../homeApi'

type TypeColour = 'violet' | 'rose' | 'amber' | 'sky' | 'slate' | 'teal'

// Full class names are written out so Tailwind can see them. The "!" beats the
// default card and progress colours, because `cn` does not merge conflicts.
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

function getErrorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : 'Could not load your leave balances.'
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
  const pending = balance.pending
  const showProgress = !unlimited && balance.entitled > 0
  const committed = balance.taken + pending
  const progress = showProgress
    ? (committed / balance.entitled) * 100
    : 0

  return (
    <Card
      className={`shadow-sm [--card-spacing:--spacing(5)] ${styles.card}`}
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
          <Stat label="Pending" value={formatDays(pending)} />
        </dl>
      </CardContent>
    </Card>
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
      {[0, 1, 2, 3].map((index) => (
        <Card
          key={index}
          aria-hidden="true"
          className="shadow-sm [--card-spacing:--spacing(5)]"
        >
          <CardContent className="grid gap-4">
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

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function canQuickApprove(item: HomeQueueItem): boolean {
  const hasClash = (item.clashCount ?? 0) > 0
  const hasDocument =
    Boolean(item.supportingFileName) || Boolean(item.documentRequired)
  return !hasClash && !hasDocument
}

function AwayPeopleList({
  people,
  emptyText,
}: {
  people: HomeAwayPerson[]
  emptyText: string
}) {
  if (people.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>
  }

  return (
    <ItemGroup className="gap-2">
      {people.map((person) => (
        <Item key={person.id} variant="outline" size="sm">
          <ItemMedia>
            <Avatar className="size-8">
              <AvatarFallback>{initials(person.displayName)}</AvatarFallback>
            </Avatar>
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{person.displayName}</ItemTitle>
            <ItemDescription>
              {person.leaveType} · {person.startDate} – {person.endDate}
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
    if (!session || session.role === 'platform') {
      return
    }
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        setError(null)
        const [data, briefingResult] = await Promise.all([
          getLeaveBalances(),
          fetchHomeBriefing().catch(() => ({
            data: null,
            missingEndpoint: true,
          })),
        ])
        if (cancelled) return
        setBalances(data)
        setBriefing(briefingResult.data)
        setBriefingMissing(briefingResult.missingEndpoint)
      } catch (loadError: unknown) {
        if (!cancelled) setError(getErrorMessage(loadError))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()

    return () => {
      cancelled = true
    }
  }, [session])

  async function handleQuickApprove(itemId: string | number) {
    const idStr = String(itemId)
    if (approvingId) return
    setApprovingId(idStr)
    try {
      await approveTeamRequest(idStr)
      toast.success('Leave request approved')
      setBriefing((prev) =>
        prev
          ? {
              ...prev,
              waitingForYou: (prev.waitingForYou ?? []).filter(
                (row) => String(row.id) !== idStr,
              ),
            }
          : prev,
      )