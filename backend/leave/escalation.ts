import type { PoolClient } from "pg";
import { pool } from "../db.js";
import { enqueueNotification } from "../notifications.js";
import { applyApprovedLeaveToBalance } from "./balances.js";
import { requiresHrReview } from "./approvalChain.js";
import { recordEvent } from "./events.js";
import { dateInSast, todayInSast } from "./todayInSast.js";
import {
  countWorkingDaysAfter,
  type WorkingDayFlags,
} from "./workingDays.js";

const AUTO_APPROVE_REASON = "Automatically approved after the company timeout";

type DueRequest = {
  id: number;
  company_id: number;
  employee_user_id: number;
  leave_type_id: number;
  working_days_count: number;
  start_date: string;
  end_date: string;
  original_reviewer_id: number | null;
  escalate_after_hours: string;
  auto_approve_after_hours: string;
  escalation_due: boolean;
  auto_approve_due: boolean;
  employee_email: string;
  employee_name: string;
  leave_type: string;
  hr_step_min_days: number;
  hr_step_unpaid: boolean;
  has_supporting_document: boolean;
};

type EscalationReviewer = {
  id: number;
  email: string;
  name: string;
};

export type EscalationRunResult = {
  escalated: number;
  autoApproved: number;
  skipped: number;
  errors: string[];
};

type WorkingDayEscalationRequest = {
  id: number;
  company_id: number;
  employee_user_id: number;
  submitted_at: Date;
  status: "pending" | "pending_hr";
  current_step_kind: "manager" | "hr" | null;
  current_assignee_user_id: number | null;
  escalate_after_days: number;
  employee_email: string;
  employee_name: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  working_days_count: number;
};

type CompanyCalendar = {
  flags: WorkingDayFlags;
  holidays: string[];
};

async function loadCompanyCalendar(
  companyId: number,
  cache: Map<number, CompanyCalendar>,
): Promise<CompanyCalendar> {
  const cached = cache.get(companyId);
  if (cached) return cached;

  const result = await pool.query<WorkingDayFlags>(
    `SELECT monday_is_working AS "mondayIsWorking",
            tuesday_is_working AS "tuesdayIsWorking",
            wednesday_is_working AS "wednesdayIsWorking",
            thursday_is_working AS "thursdayIsWorking",
            friday_is_working AS "fridayIsWorking",
            saturday_is_working AS "saturdayIsWorking",
            sunday_is_working AS "sundayIsWorking"
     FROM companies
     WHERE id = $1`,
    [companyId],
  );
  const flags = result.rows[0];
  if (!flags) throw new Error(`Working calendar not found for company ${companyId}`);

  const holidayResult = await pool.query<{ holiday_date: string }>(
    `SELECT holiday_date::TEXT AS holiday_date
     FROM public_holidays
     WHERE company_id = $1`,
    [companyId],
  );
  const calendar = {
    flags,
    holidays: holidayResult.rows.map((row) => row.holiday_date),
  };
  cache.set(companyId, calendar);
  return calendar;
}

export async function runDueWorkingDayEscalations(
  companyId?: number,
): Promise<EscalationRunResult> {
  const result: EscalationRunResult = {
    escalated: 0,
    autoApproved: 0,
    skipped: 0,
    errors: [],
  };
  const candidates = await pool.query<WorkingDayEscalationRequest>(
    `SELECT lr.id,
            lr.company_id,
            lr.employee_user_id,
            lr.submitted_at,
            lr.status,
            current_step.step_kind AS current_step_kind,
            current_step.assignee_user_id AS current_assignee_user_id,
            rules.escalate_after_days,
            employee.email AS employee_email,
            COALESCE(employee.display_name, employee.email) AS employee_name,
            leave_types.name AS leave_type,
            lr.start_date::TEXT AS start_date,
            lr.end_date::TEXT AS end_date,
            lr.working_days_count
     FROM leave_requests AS lr
     JOIN company_leave_rules AS rules
       ON rules.company_id = lr.company_id
     JOIN users AS employee
       ON employee.id = lr.employee_user_id
      AND employee.company_id = lr.company_id
     JOIN leave_types
       ON leave_types.id = lr.leave_type_id
      AND leave_types.company_id = lr.company_id
     LEFT JOIN LATERAL (
       SELECT step.step_kind, step.assignee_user_id
       FROM leave_approval_steps AS step
       WHERE step.leave_request_id = lr.id
         AND step.status IN ('pending', 'waiting')
       ORDER BY step.step_number
       LIMIT 1
     ) AS current_step ON TRUE
     WHERE lr.status IN ('pending', 'pending_hr')
       AND ($1::INTEGER IS NULL OR lr.company_id = $1)
       AND rules.escalate_after_days > 0
       AND NOT EXISTS (
         SELECT 1
         FROM leave_request_assignees AS assignment
         WHERE assignment.leave_request_id = lr.id
           AND assignment.assignment_type = 'escalation'
       )
     ORDER BY lr.submitted_at, lr.id`,
    [companyId ?? null],
  );
  const calendars = new Map<number, CompanyCalendar>();
  const today = todayInSast();

  for (const request of candidates.rows) {
    try {
      const calendar = await loadCompanyCalendar(request.company_id, calendars);
      const waitingWorkingDays = countWorkingDaysAfter(
        calendar.flags,
        calendar.holidays,
        dateInSast(request.submitted_at),
        today,
      );
      if (waitingWorkingDays < request.escalate_after_days) continue;

      const reviewerRole =
        request.status === "pending_hr" ? "company_admin" : "manager";
      const reviewerResult = await pool.query<EscalationReviewer>(
        `SELECT id, email, COALESCE(display_name, email) AS name
         FROM users
         WHERE company_id = $1
           AND role = $2
           AND status = 'active'
           AND id <> $3
           AND ($4::INTEGER IS NULL OR id <> $4)
           AND NOT EXISTS (
             SELECT 1
             FROM leave_request_assignees AS existing
             WHERE existing.leave_request_id = $5
               AND existing.user_id = users.id
           )
         ORDER BY id
         LIMIT 1`,
        [
          request.company_id,
          reviewerRole,
          request.employee_user_id,
          request.current_assignee_user_id,
          request.id,
        ],
      );
      const reviewer = reviewerResult.rows[0];
      if (!reviewer) {
        throw new Error(
          `No eligible ${reviewerRole} is available for leave request ${request.id}`,
        );
      }

      const assignment = await pool.query(
        `INSERT INTO leave_request_assignees (
           leave_request_id, company_id, user_id, assignment_type
         )
         VALUES ($1, $2, $3, 'escalation')
         ON CONFLICT DO NOTHING`,
        [request.id, request.company_id, reviewer.id],
      );
      if (assignment.rowCount !== 1) continue;

      result.escalated += 1;
      const notificationClient = await pool.connect();
      try {
        await notificationClient.query("BEGIN");
        await enqueueNotification(notificationClient, {
          companyId: request.company_id,
          userId: reviewer.id,
          leaveRequestId: request.id,
          category: "escalation",
          title: "Leave request escalated",
          body: `${request.employee_name}'s ${request.leave_type} request is ready for HR escalation.`,
          linkPath: `/team/queue/${request.id}`,
          email: reviewer.email,
          template: "leave-escalated",
          payload: {
            text: `${request.employee_name}'s ${request.leave_type} request is ready for HR escalation.`,
            html: `<p>${request.employee_name}'s ${request.leave_type} request is ready for HR escalation.</p>`,
          },
        });
        await notificationClient.query("COMMIT");
      } catch (error) {
        await notificationClient.query("ROLLBACK");
        console.error("Working-day escalation notification failed", {
          requestId: request.id,
          message: error instanceof Error ? error.message : "Unknown error",
        });
      } finally {
        notificationClient.release();
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown escalation error";
      result.errors.push(`Leave request ${request.id}: ${message}`);
      console.error("Working-day leave escalation failed", {
        requestId: request.id,
        message,
      });
    }
  }
  return result;
}

async function findEscalationReviewer(
  request: DueRequest,
  executor: PoolClient,
): Promise<EscalationReviewer | null> {
  const excludedIds = [request.employee_user_id, request.original_reviewer_id]
    .filter((id): id is number => id !== null);
  const managers = await executor.query<EscalationReviewer>(
    `SELECT id, email, COALESCE(display_name, email) AS name
     FROM users
     WHERE company_id = $1
       AND role = 'manager'
       AND status = 'active'
       AND id <> ALL($2::INTEGER[])
       AND NOT EXISTS (
         SELECT 1
         FROM leave_request_assignees
         WHERE leave_request_id = $3
           AND user_id = users.id
       )
     ORDER BY id
     LIMIT 1`,
    [request.company_id, excludedIds, request.id],
  );
  if (managers.rows[0]) return managers.rows[0];

  const admins = await executor.query<EscalationReviewer>(
    `SELECT id, email, COALESCE(display_name, email) AS name
     FROM users
     WHERE company_id = $1
       AND role = 'company_admin'
       AND status = 'active'
       AND id <> ALL($2::INTEGER[])
       AND NOT EXISTS (
         SELECT 1
         FROM leave_request_assignees
         WHERE leave_request_id = $3
           AND user_id = users.id
       )
     ORDER BY id
     LIMIT 1`,
    [request.company_id, excludedIds, request.id],
  );
  return admins.rows[0] ?? null;
}

async function processRequest(
  id: number,
  companyId?: number,
): Promise<"escalated" | "approved" | "skipped"> {
  const client = await pool.connect();
  let due: DueRequest | null = null;
  let outcome: "escalated" | "approved" | "skipped" = "skipped";
  let reviewer: EscalationReviewer | null = null;

  try {
    await client.query("BEGIN");
    const result = await client.query<DueRequest>(
      `SELECT
         lr.id,
         lr.company_id,
         lr.employee_user_id,
         lr.leave_type_id,
         lr.working_days_count,
         lr.start_date::TEXT AS start_date,
         lr.end_date::TEXT AS end_date,
         lr.reviewer_user_id AS original_reviewer_id,
         rules.escalate_after_hours::TEXT AS escalate_after_hours,
         rules.auto_approve_after_hours::TEXT AS auto_approve_after_hours,
         rules.hr_step_min_days,
         rules.hr_step_unpaid,
         (
           lr.supporting_file_name IS NOT NULL
           OR EXISTS (
             SELECT 1
             FROM leave_documents AS document
             WHERE document.leave_request_id = lr.id
           )
         ) AS has_supporting_document,
         (
           rules.escalate_after_hours > 0
           AND NOW() >= lr.submitted_at
             + rules.escalate_after_hours::DOUBLE PRECISION * INTERVAL '1 hour'
         ) AS escalation_due,
         (
           rules.auto_approve_after_hours > 0
           AND NOW() >= lr.submitted_at
             + rules.auto_approve_after_hours::DOUBLE PRECISION * INTERVAL '1 hour'
         ) AS auto_approve_due,
         employee.email AS employee_email,
         COALESCE(employee.display_name, employee.email) AS employee_name,
         leave_types.name AS leave_type
       FROM leave_requests AS lr
       JOIN company_leave_rules AS rules
         ON rules.company_id = lr.company_id
       JOIN users AS employee
         ON employee.id = lr.employee_user_id
        AND employee.company_id = lr.company_id
       JOIN leave_types
         ON leave_types.id = lr.leave_type_id
        AND leave_types.company_id = lr.company_id
       WHERE lr.id = $1
         AND lr.status = 'pending'
         AND ($2::INTEGER IS NULL OR lr.company_id = $2)
       FOR UPDATE OF lr`,
      [id, companyId ?? null],
    );
    due = result.rows[0] ?? null;
    if (!due) {
      await client.query("COMMIT");
      return "skipped";
    }

    const escalatedAlready = await client.query(
      `SELECT 1
       FROM leave_request_assignees
       WHERE leave_request_id = $1
         AND assignment_type = 'escalation'`,
      [id],
    );
    const hrReviewRequired = requiresHrReview({
      leaveType: due.leave_type,
      workingDays: Number(due.working_days_count),
      hrStepMinDays: Number(due.hr_step_min_days),
      hrStepUnpaid: due.hr_step_unpaid,
      hasSupportingDocument: due.has_supporting_document,
    });
    if (due.auto_approve_due && !hrReviewRequired) {
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
        due.company_id,
        due.employee_user_id,
      ]);
      const applied = await applyApprovedLeaveToBalance(
        due.employee_user_id,
        due.company_id,
        due.leave_type_id,
        Number(due.working_days_count),
        client,
        due.start_date,
      );
      if (!applied) {
        throw new Error(
          `Remaining balance is insufficient for auto-approval of leave request ${id}`,
        );
      }
      const update = await client.query(
        `UPDATE leave_requests
         SET status = 'approved',
             reviewer_user_id = NULL,
             reviewed_at = NOW(),
             decision_reason = $2
         WHERE id = $1
           AND company_id = $3
           AND status = 'pending'`,
        [id, AUTO_APPROVE_REASON, due.company_id],
      );
      if (update.rowCount !== 1) {
        throw new Error(`Pending leave request ${id} could not be auto-approved`);
      }
      await client.query(
        `UPDATE leave_approval_steps
         SET status = 'skipped'
         WHERE company_id = $1
           AND leave_request_id = $2
           AND status IN ('pending', 'waiting')`,
        [due.company_id, id],
      );
      await recordEvent(client, {
        companyId: due.company_id,
        leaveRequestId: id,
        actorUserId: due.employee_user_id,
        type: "auto_approve",
        before: { status: "pending" },
        after: { status: "approved", decisionReason: AUTO_APPROVE_REASON },
        balanceDelta: -Number(due.working_days_count),
      });
      outcome = "approved";
    } else if (
      due.escalation_due &&
      escalatedAlready.rows.length === 0
    ) {
      reviewer = await findEscalationReviewer(due, client);
      if (!reviewer) {
        throw new Error(
          `No eligible same-company manager or company admin is available for leave request ${id}`,
        );
      }
      const assignment = await client.query(
        `INSERT INTO leave_request_assignees (
           leave_request_id, company_id, user_id, assignment_type
         )
         VALUES ($1, $2, $3, 'escalation')
         ON CONFLICT DO NOTHING`,
        [id, due.company_id, reviewer.id],
      );
      if (assignment.rowCount === 1) outcome = "escalated";
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (!due) return "skipped";
  if (outcome === "approved") {
    const notificationClient = await pool.connect();
    try {
      await notificationClient.query("BEGIN");
      await enqueueNotification(notificationClient, {
        companyId: due.company_id,
        userId: due.employee_user_id,
        leaveRequestId: due.id,
        category: "decision",
        title: "Leave automatically approved",
        body: `Your ${due.leave_type} leave request was approved.`,
        linkPath: `/leave/${due.id}`,
        email: due.employee_email,
        template: "leave-decision",
        payload: {
          text: `Your ${due.leave_type} leave request was approved.`,
          html: "<p>Your leave request was approved.</p>",
        },
      });
      await notificationClient.query("COMMIT");
    } catch (error) {
      await notificationClient.query("ROLLBACK");
      throw error;
    } finally {
      notificationClient.release();
    }
  } else if (outcome === "escalated" && reviewer) {
    const notificationClient = await pool.connect();
    try {
      await notificationClient.query("BEGIN");
      await enqueueNotification(notificationClient, {
        companyId: due.company_id,
        userId: reviewer.id,
        leaveRequestId: due.id,
        category: "escalation",
        title: "Leave request escalated",
        body: `${due.employee_name}'s ${due.leave_type} request was escalated to you.`,
        linkPath: `/team/queue/${due.id}`,
        email: reviewer.email,
        template: "leave-escalated",
        payload: {
          text: `${due.employee_name}'s ${due.leave_type} request was escalated to you.`,
          html: `<p>${due.employee_name}'s ${due.leave_type} request was escalated to you.</p>`,
        },
      });
      await notificationClient.query("COMMIT");
    } catch (error) {
      await notificationClient.query("ROLLBACK");
      throw error;
    } finally {
      notificationClient.release();
    }
  }
  return outcome;
}

export async function runDueLeaveEscalations(
  companyId?: number,
): Promise<EscalationRunResult> {
  const candidates = await pool.query<{ id: number }>(
    `SELECT lr.id
     FROM leave_requests AS lr
     JOIN company_leave_rules AS rules
       ON rules.company_id = lr.company_id
     WHERE lr.status = 'pending'
       AND ($1::INTEGER IS NULL OR lr.company_id = $1)
       AND (
         (
           rules.auto_approve_after_hours > 0
           AND NOW() >= lr.submitted_at
             + rules.auto_approve_after_hours::DOUBLE PRECISION * INTERVAL '1 hour'
         )
         OR (
           rules.escalate_after_hours > 0
           AND NOW() >= lr.submitted_at
             + rules.escalate_after_hours::DOUBLE PRECISION * INTERVAL '1 hour'
           AND NOT EXISTS (
             SELECT 1
             FROM leave_request_assignees
             WHERE leave_request_id = lr.id
               AND assignment_type = 'escalation'
           )
         )
       )
     ORDER BY lr.submitted_at, lr.id`,
    [companyId ?? null],
  );
  const result: EscalationRunResult = {
    escalated: 0,
    autoApproved: 0,
    skipped: 0,
    errors: [],
  };

  for (const candidate of candidates.rows) {
    try {
      const outcome = await processRequest(candidate.id, companyId);
      if (outcome === "escalated") result.escalated += 1;
      else if (outcome === "approved") result.autoApproved += 1;
      else result.skipped += 1;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown escalation error";
      result.errors.push(`Leave request ${candidate.id}: ${message}`);
      console.error("Leave escalation failed", {
        requestId: candidate.id,
        message,
      });
    }
  }
  return result;
}
