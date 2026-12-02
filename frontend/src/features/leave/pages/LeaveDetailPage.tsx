import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { PageShell } from '../../../app/layouts/PageShell'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../components/ui/alert-dialog'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { Textarea } from '../../../components/ui/textarea'
import { Input } from '../../../components/ui/input'
import { Alert } from '../../../shared/components'
import { StatusBadge } from '../../../shared/components/StatusBadge'
import { leaveEditPath, paths } from '../../../shared/constants/paths'
import { leaveTypeColour, leaveTypeDotClass } from '../../../shared/leaveTypeColour'
import { ApiError } from '../../../services/api'
import {
  cancelMyLeaveRequest,
  downloadSupportingFile,
  fetchMyLeaveRequest,
  updateLeaveRequest,
  type DayPart,
  type LeaveHalf,
  type MyLeaveRequest,
} from '../leaveApi'

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function formatDays(days: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(
    days,
  )
}

function toDayPart(value: LeaveHalf | null | undefined): DayPart {
  if (value === 'morning' || value === 'am') return 'morning'
  if (value === 'afternoon' || value === 'pm') return 'afternoon'
  return 'full'
}

export function LeaveDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [request, setRequest] = useState<MyLeaveRequest | null>(null)
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [uploadFile, setUploadFile] = useState<File | undefined>()
  const [uploading, setUploading] = useState(false)

  useEffect(() => {
    let active = true
    if (!id) return

    fetchMyLeaveRequest(id)
      .then((data) => {
        if (active) {
          setRequest(data)
          setError(null)
          setLoadedId(id)
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(getErrorMessage(err, 'Could not load this leave request.'))
          setLoadedId(id)
        }
      })

    return () => {
      active = false
    }
  }, [id])

  async function handleDownload() {
    if (!id || !request?.supportingFileName || downloading) return
    setDownloading(true)
    setActionError(null)
    try {
      await downloadSupportingFile(id, request.supportingFileName)
    } catch (err) {
      setActionError(
        getErrorMessage(err, 'Could not download the supporting file.'),
      )
    } finally {
      setDownloading(false)
    }
  }

  async function handleUpload() {
      if (!id || !request || !uploadFile || uploading) return
      setUploading(true)
      setActionError(null)
      try {
        const updated = await updateLeaveRequest(id, {
          leaveTypeId: request.leaveTypeId,
          start: request.startDate,
          end: request.endDate,
          startPart: toDayPart(request.startHalf),
          endPart: toDayPart(request.endHalf),
          reason: request.reason ?? '',
          file: uploadFile,
        })
        setRequest(updated)
        setUploadFile(undefined)
        toast.success('Supporting document uploaded')
      } catch (err) {
        setActionError(
          getErrorMessage(err, 'Could not upload the supporting file.'),
        )
      } finally {
        setUploading(false)
      }
  }

  async function handleCancel() {
    if (!id || cancelling) return
    setCancelling(true)
    setActionError(null)
    try {
      const updated = await cancelMyLeaveRequest(id, cancelReason)
      setRequest(updated)
      setCancelOpen(false)
    } catch (err) {
      setActionError(
        getErrorMessage(err, 'Could not cancel this leave request.'),
      )
    } finally {
      setCancelling(false)
    }
  }

  if (!id) {
    return (
      <PageShell title="Leave request">
        <Alert tone="error">A leave request ID is required.</Alert>
        <Button asChild variant="outline">
          <Link to={paths.leave}>Back to my leave</Link>
        </Button>
      </PageShell>
    )
  }

  if (loadedId !== id) {
    return (
      <PageShell title="Leave request">
        <p className="text-muted-foreground">Loading leave request…</p>
      </PageShell>
    )
  }

  if (error || !request) {
    return (
      <PageShell title="Leave request">
        <Alert tone="error">{error ?? 'Leave request not found.'}</Alert>
        <Button asChild variant="outline">
          <Link to={paths.leave}>Back to my leave</Link>
        </Button>
      </PageShell>
    )
  }

  const canChange = request.status === 'pending'
  const canWithdraw = request.canWithdraw === true
  const canCancel = request.canCancel === true
  const isWithdrawal =
    request.status === 'pending' || request.status === 'pending_hr'
  const cancelBalance = request.cancelBalance
  const cancelDescription = isWithdrawal
    ? 'The reviewer will be notified and your reserved days will be released. You cannot undo this.'
    : cancelBalance?.hasBalance &&
        cancelBalance.before !== null &&
        cancelBalance.after !== null
      ? `${formatDays(request.workingDays)} ${request.workingDays === 1 ? 'day' : 'days'} will return to your ${request.leaveType} balance (${formatDays(cancelBalance.before)} → ${formatDays(cancelBalance.after)}). You cannot undo this.`
      : cancelBalance?.hasBalance === false
        ? `This cancels your approved ${request.leaveType} leave. This leave type does not draw from an allocated balance. You cannot undo this.`
        : `${formatDays(request.workingDays)} ${request.workingDays === 1 ? 'day' : 'days'} will be returned to your ${request.leaveType} balance. You cannot undo this.`
  const colour = leaveTypeColour(request.leaveType)

  return (
    <PageShell
      title={request.leaveType}
      action={
        canChange || canCancel || canWithdraw ? (
          <div className="flex flex-wrap gap-2">
            {canChange ? (
              <Button
                variant="outline"
                type="button"
                onClick={() => navigate(leaveEditPath(request.id))}
              >
                Change request
              </Button>
            ) : null}
            {canWithdraw || canCancel ? (
              <Button
                variant="destructive"
                type="button"
                onClick={() => {
                  setCancelReason('')
                  setActionError(null)
                  setCancelOpen(true)
                }}
              >
                {canCancel ? 'Cancel leave' : 'Withdraw'}
              </Button>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {actionError && !cancelOpen ? (
        <Alert tone="error">{actionError}</Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden="true"
          className={`size-3 rounded-[3px] ${leaveTypeDotClass[colour]}`}
        />
        <StatusBadge status={request.status} />
        <p className="text-sm text-muted-foreground">
          {request.startDate} – {request.endDate}
        </p>
      </div>

      {request.isOwner &&
      request.hasStarted &&
      request.status === 'approved' ? (
        <Alert tone="info">This leave has started. Ask HR to shorten this leave.</Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Summary</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <div>
              <p className="text-muted-foreground">Working days</p>
              <p className="font-medium">{request.workingDays}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Reason</p>
              <p className="font-medium">
                {request.reason || 'No reason provided.'}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Submitted</p>
              <p className="font-medium">
                {new Date(request.submittedAt).toLocaleString()}
              </p>
            </div>
            {request.submittedBy ? (
              <div>
                <p className="text-muted-foreground">Booked by</p>
                <p className="font-medium">{request.submittedBy.name}</p>
              </div>
            ) : null}
            {request.approverName || request.reviewerName ? (
              <div>
                <p className="text-muted-foreground">Approver</p>
                <p className="font-medium">
                  {request.approverName ?? request.reviewerName}
                </p>
              </div>
            ) : null}
            {request.decisionReason ? (
              <div>
                <p className="text-muted-foreground">Decision reason</p>
                <p className="font-medium">{request.decisionReason}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Supporting file</CardTitle>
          </CardHeader>
          <CardContent>
            {request.supportingFileName ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm">{request.supportingFileName}</p>
                <Button
                  variant="outline"
                  type="button"
                  disabled={downloading}
                  onClick={() => void handleDownload()}
                >
                  {downloading ? 'Opening…' : 'View file'}
                </Button>
              </div>
            ) : (
              <div className="grid gap-3">
                <p className="text-sm text-muted-foreground">
                  No supporting file was attached.
                  {request.documentRequired ? ' Upload it now to complete the medical-document requirement.' : ''}
                </p>
                {canChange ? (
                  <>
                    <Input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,.heic"
                      onChange={(event) =>
                        setUploadFile(event.target.files?.[0])
                      }
                    />
                    <Button
                      type="button"
                      disabled={!uploadFile || uploading}
                      onClick={() => void handleUpload()}
                    >
                      {uploading ? 'Uploading…' : 'Upload document'}
                    </Button>
                  </>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {request.approvalSteps && request.approvalSteps.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Approval steps</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            {request.approvalSteps.map((step) => (
              <div
                key={step.stepNumber}
                className="flex flex-wrap items-baseline justify-between gap-2 text-sm"
              >
                <span className="font-medium">
                  {step.kind === 'hr' ? 'HR review' : 'Manager review'}
                </span>
                <span className="text-muted-foreground">
                  {step.status === 'approved'
                    ? `Approved by ${step.actedByName ?? step.assigneeName ?? 'reviewer'}`
                    : step.status === 'skipped'
                      ? 'Not completed'
                      : step.status === 'waiting'
                        ? 'Waiting for previous step'
                        : `Assigned to ${step.assigneeName ?? 'reviewer'}`}
                  {step.onBehalfOfName
                    ? ` on behalf of ${step.onBehalfOfName}`
                    : ''}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Button asChild variant="ghost">
        <Link to={paths.leave}>Back to my leave</Link>
      </Button>

      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isWithdrawal ? 'Withdraw this request?' : 'Cancel approved leave?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {cancelDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="grid gap-1.5 text-sm font-medium" htmlFor="cancel-reason">
            Reason (optional)
            <Textarea
              id="cancel-reason"
              maxLength={500}
              value={cancelReason}
              disabled={cancelling}
              onChange={(event) => setCancelReason(event.target.value)}
            />
          </label>
          {actionError ? <Alert tone="error">{actionError}</Alert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Keep request</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={(event) => {
                event.preventDefault()
                void handleCancel()
              }}
            >
              {cancelling
                ? isWithdrawal
                  ? 'Withdrawing…'
                  : 'Cancelling…'
                : isWithdrawal
                  ? 'Withdraw'
                  : 'Cancel leave'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  )
}
