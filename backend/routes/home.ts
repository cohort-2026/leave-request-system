import { Router } from "express";
import { pool } from "../db.js";
import {
  documentIsRequired,
  documentThresholdForType,
} from "../leave/supportingFile.js";
import {
  canReviewLeaveRequest,
  type ReviewableLeaveRequest,
} from "../leave/reviewerAccess.js";
import { listBalances } from "../leave/balances.js";
import { ensureZaHolidaysForCompany } from "../leave/seedZaHolidays.js";
import {
  SICK_PATTERN_THRESHOLD,
  sickPatternWindowStart,
} from "../leave/sickPattern.js";
import { todayInSast } from "../leave/todayInSast.js";
import {
  goodToKnowNotes,
  type LeavePolicyRules,
  type LeavePolicyType,
  type PolicyAccrual,
  type PolicyCycleKind,
} from "../leave/policyPage.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const homeRouter = Router();

type PendingCountRow = {
  pending_count: number | string;
};

type RecentRequestRow = {
  id: string;
  requester_name: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  status: "pending" | "pending_hr" | "approved" | "rejected" | "cancelled";
};

type AwayPersonRow = {
  id: string;
  display_name: string;
  department_name: string | null;
  leave_type: string;
  start_date: string;
  end_date: string;
};

type HolidayRow = {
  id: number;
  date: string;
  name: string;
};

type WaitingRequestRow = ReviewableLeaveRequest & {
  id: number;
  employee_name: string;
  leave_type: string;
  requires_document_after_days: number | null;
  medical_document_after_working_days: number;
  start_date: string;
  end_date: string;
  working_days_count: number | string;
  supporting_file_name: string | null;
  clash_count: number | string;
  delegated_manager_user_ids: number[];
};

type HrWaitingRequestRow = {
  id: number;
  employee_name: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  working_days_count: number | string;
};

type LiabilityRow = {
  employee_count: number | string;
  employees_with_rate: number | string;
  employees_without_rate: number | string;
  total_days_remaining: number | string;
  total_days_used: number | string;
  unpriced_days_remaining: number | string;
  liability_zar: string | null;
};

type SickPatternRow = {
  id: number;
  display_name: string;
  sick_count: number | string;
};

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function currentWeekRange(today: string): {
  startDate: string;
  endDate: string;
} {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new Error("Expected a YYYY-MM-DD date");
  }
  const parsed = new Date(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== today) {
    throw new Error("Expected a valid YYYY-MM-DD date");
  }
  const day = parsed.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  const startDate = addDays(today, -daysSinceMonday);
  return { startDate, endDate: addDays(startDate, 6) };
}

function roundDays(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toAwayPerson(row: AwayPersonRow) {
  return {
    id: row.id,
    displayName: row.display_name,
    departmentName: row.department_name,
    leaveType: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
  };
}

export function toHomeWaitingRequest(row: WaitingRequestRow) {
  const threshold = documentThresholdForType(
    row.leave_type,
    row.requires_document_after_days,
    row.medical_document_after_working_days,
  );
  return {
    id: String(row.id),
    employeeName: row.employee_name,
    leaveType: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
    workingDays: Number(row.working_days_count),
    clashCount: Number(row.clash_count),
    supportingFileName: row.supporting_file_name,
    documentRequired: documentIsRequired(
      threshold,
      Number(row.working_days_count),
    ),
  };
}

export function toHomeHrWaitingRequest(row: HrWaitingRequestRow) {
  return {
    id: String(row.id),
    employeeName: row.employee_name,
    leaveType: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
    workingDays: Number(row.working_days_count),
  };
}

async function loadAwayPeople(
  companyId: number,
  userId: number,
  role: "staff" | "manager" | "company_admin",
  startDate: string,
  endDate: string,
): Promise<AwayPersonRow[]> {
  const result = await pool.query<AwayPersonRow>(
    `SELECT
       employees.id::TEXT AS id,
       COALESCE(
         NULLIF(BTRIM(employees.display_name), ''),
         'Colleague'
       ) AS display_name,
       departments.name AS department_name,
       CASE
         WHEN $5::TEXT = 'staff' AND employees.id <> $2 THEN 'Leave'
         ELSE leave_types.name
       END AS leave_type,
       leave_requests.start_date::TEXT AS start_date,
       leave_requests.end_date::TEXT AS end_date
     FROM leave_requests
     JOIN users AS employees
       ON employees.id = leave_requests.employee_user_id
      AND employees.company_id = leave_requests.company_id
     JOIN leave_types
       ON leave_types.id = leave_requests.leave_type_id
      AND leave_types.company_id = leave_requests.company_id
     LEFT JOIN departments
       ON departments.id = employees.department_id
      AND departments.company_id = employees.company_id
     WHERE leave_requests.company_id = $1
       AND leave_requests.status = 'approved'
       AND leave_requests.start_date <= $4::DATE
       AND leave_requests.end_date >= $3::DATE
       AND (
         $5::TEXT = 'company_admin'
         OR employees.id = $2
         OR employees.department_id = (
           SELECT viewer.department_id
           FROM users AS viewer
           WHERE viewer.id = $2
             AND viewer.company_id = $1
         )
         OR (
           $5::TEXT = 'manager'
           AND employees.department_id IN (
             SELECT departments.id
             FROM departments
             WHERE departments.company_id = $1
               AND departments.manager_id = $2
           )
         )
       )
     ORDER BY leave_requests.start_date, leave_requests.id`,
    [companyId, userId, startDate, endDate, role],
  );
  return result.rows;
}

async function loadComingUp(
  companyId: number,
  userId: number,
  today: string,
): Promise<RecentRequestRow[]> {
  const result = await pool.query<RecentRequestRow>(
    `SELECT
       leave_requests.id::TEXT AS id,
       COALESCE(employee.display_name, employee.email) AS requester_name,
       leave_types.name AS leave_type,
       leave_requests.start_date::TEXT AS start_date,
       leave_requests.end_date::TEXT AS end_date,
       leave_requests.status
     FROM leave_requests
     JOIN users AS employee
       ON employee.id = leave_requests.employee_user_id
      AND employee.company_id = leave_requests.company_id
     JOIN leave_types
       ON leave_types.id = leave_requests.leave_type_id
      AND leave_types.company_id = leave_requests.company_id
     WHERE leave_requests.company_id = $1
       AND leave_requests.employee_user_id = $2
       AND leave_requests.status = 'approved'
       AND leave_requests.start_date >= $3::DATE
     ORDER BY leave_requests.start_date, leave_requests.id
     LIMIT 5`,
    [companyId, userId, today],
  );
  return result.rows;
}

async function loadUpcomingHolidays(
  companyId: number,
  today: string,
): Promise<HolidayRow[]> {
  await ensureZaHolidaysForCompany(companyId);
  const result = await pool.query<HolidayRow>(
    `SELECT id, holiday_date::TEXT AS date, name
     FROM public_holidays
     WHERE company_id = $1
       AND holiday_date >= $2::DATE
       AND holiday_date <= $2::DATE + INTERVAL '90 days'
     ORDER BY holiday_date, id
     LIMIT 5`,
    [companyId, today],
  );
  return result.rows;
}

async function loadWaitingForManager(
  companyId: number,
  userId: number,
  today: string,
): Promise<WaitingRequestRow[]> {
  const result = await pool.query<WaitingRequestRow>(
    `SELECT
       request.id,
       request.employee_user_id,
       employee.role AS employee_role,
       request.status,
       request.reviewer_user_id,
       COALESCE(rules.staff_reviewer, 'manager') AS staff_reviewer,
       COALESCE(rules.manager_reviewer, 'company_admin') AS manager_reviewer,
       department.manager_id AS department_manager_id,
       ARRAY(
         SELECT assignee.user_id
         FROM leave_request_assignees AS assignee
         WHERE assignee.leave_request_id = request.id
           AND assignee.assignment_type = 'escalation'
       ) AS escalation_user_ids,
       current_step.step_kind AS current_approval_step_kind,
       current_step.assignee_user_id
         AS current_approval_step_assignee_user_id,
       ARRAY(
         SELECT delegation.manager_user_id
         FROM approver_delegations AS delegation
         WHERE delegation.company_id = request.company_id
           AND delegation.delegate_user_id = $2
           AND delegation.manager_user_id = current_step.assignee_user_id
           AND $3::DATE BETWEEN delegation.starts_on AND delegation.ends_on
       ) AS delegated_manager_user_ids,
       COALESCE(employee.display_name, employee.email) AS employee_name,
       leave_types.name AS leave_type,
       leave_types.requires_document_after_days,
       COALESCE(rules.medical_document_after_working_days, 2)
         AS medical_document_after_working_days,
       request.start_date::TEXT AS start_date,
       request.end_date::TEXT AS end_date,
       request.working_days_count,
       request.supporting_file_name,
       COALESCE(clashes.clash_count, 0)::INT AS clash_count
     FROM leave_requests AS request
     JOIN users AS employee
       ON employee.id = request.employee_user_id
      AND employee.company_id = request.company_id
     JOIN leave_types
       ON leave_types.id = request.leave_type_id
      AND leave_types.company_id = request.company_id
     LEFT JOIN company_leave_rules AS rules
       ON rules.company_id = request.company_id
     LEFT JOIN departments AS department
       ON department.id = employee.department_id
      AND department.company_id = request.company_id
     LEFT JOIN LATERAL (
       SELECT step.step_kind, step.assignee_user_id
       FROM leave_approval_steps AS step
       WHERE step.leave_request_id = request.id
         AND step.status IN ('pending', 'waiting')
       ORDER BY step.step_number
       LIMIT 1
     ) AS current_step ON TRUE
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::INT AS clash_count
       FROM leave_requests AS other_request
       JOIN users AS other_employee
         ON other_employee.id = other_request.employee_user_id
        AND other_employee.company_id = other_request.company_id
        AND other_employee.department_id = employee.department_id
       WHERE other_request.company_id = request.company_id
         AND other_request.employee_user_id <> request.employee_user_id
         AND other_request.status IN ('pending', 'pending_hr', 'approved')
         AND other_request.start_date <= request.end_date
         AND other_request.end_date >= request.start_date
         AND employee.department_id IS NOT NULL
     ) AS clashes ON TRUE
     WHERE request.company_id = $1
       AND request.status = 'pending'
       AND request.employee_user_id <> $2
     ORDER BY request.submitted_at, request.id
     `,
    [companyId, userId, today],
  );
  return result.rows
    .filter((row) =>
      canReviewLeaveRequest({ id: userId, role: "manager" }, row),
    )
    .slice(0, 5);
}

async function loadCompanyLiability(companyId: number): Promise<{
  totalDaysRemaining: number;
  totalDaysUsed: number;
  employeeCount: number;
  employeesWithRate: number;
  employeesWithoutRate: number;
  liabilityZar: number | null;
}> {
  const result = await pool.query<LiabilityRow>(
    `WITH employees AS (
       SELECT id, daily_rate_zar
       FROM users
       WHERE company_id = $1
         AND status = 'active'
         AND role <> 'platform'
     ),
     balance_rows AS (
       SELECT
         employees.id AS employee_id,
         employees.daily_rate_zar,
         CASE
           WHEN leave_types.has_balance THEN GREATEST(
             COALESCE(balances.entitled_days, leave_types.default_days)::NUMERIC
               - COALESCE(balances.days_used, 0)::NUMERIC
               - COALESCE(pending.pending_days, 0)::NUMERIC,
             0::NUMERIC
           )
           ELSE 0::NUMERIC
         END AS days_remaining,
         CASE
           WHEN leave_types.has_balance
             THEN COALESCE(balances.days_used, 0)::NUMERIC
           ELSE 0::NUMERIC
         END AS days_used
       FROM employees
       JOIN leave_types
         ON leave_types.company_id = $1
        AND COALESCE(leave_types.is_active, TRUE) = TRUE
       LEFT JOIN leave_balances AS balances
         ON balances.company_id = $1
        AND balances.user_id = employees.id
        AND balances.leave_type_id = leave_types.id
        AND balances.cycle_start <= CURRENT_DATE
        AND balances.cycle_end >= CURRENT_DATE
       LEFT JOIN LATERAL (
         SELECT SUM(request.working_days_count) AS pending_days
         FROM leave_requests AS request
         WHERE request.company_id = $1
           AND request.employee_user_id = employees.id
           AND request.leave_type_id = leave_types.id
           AND request.status IN ('pending', 'pending_hr')
       ) AS pending ON TRUE
     ),
     rate_coverage AS (
       SELECT
         COUNT(*) FILTER (WHERE daily_rate_zar IS NOT NULL)::INT
           AS employees_with_rate,
         COUNT(*) FILTER (WHERE daily_rate_zar IS NULL)::INT
           AS employees_without_rate,
         COUNT(*)::INT AS employee_count
       FROM employees
     )
     SELECT
       rate_coverage.employee_count,
       rate_coverage.employees_with_rate,
       rate_coverage.employees_without_rate,
       COALESCE(SUM(balance_rows.days_remaining), 0)::TEXT
         AS total_days_remaining,
       COALESCE(SUM(balance_rows.days_used), 0)::TEXT AS total_days_used,
       COALESCE(
         SUM(balance_rows.days_remaining)
           FILTER (WHERE balance_rows.daily_rate_zar IS NULL),
         0
       )::TEXT AS unpriced_days_remaining,
       CASE
         WHEN COALESCE(
           SUM(balance_rows.days_remaining)
             FILTER (WHERE balance_rows.daily_rate_zar IS NULL),
           0
         ) > 0 THEN NULL
         ELSE COALESCE(
           SUM(balance_rows.days_remaining * balance_rows.daily_rate_zar),
           0
         )::TEXT
       END AS liability_zar
     FROM rate_coverage
     LEFT JOIN balance_rows ON TRUE
     GROUP BY
       rate_coverage.employee_count,
       rate_coverage.employees_with_rate,
       rate_coverage.employees_without_rate`,
    [companyId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error("Company liability query returned no result");
  }

  const employeesWithoutRate = Number(row.employees_without_rate);
  const unpricedDaysRemaining = Number(row.unpriced_days_remaining);
  return {
    totalDaysRemaining: roundDays(Number(row.total_days_remaining)),
    totalDaysUsed: roundDays(Number(row.total_days_used)),
    employeeCount: Number(row.employee_count),
    employeesWithRate: Number(row.employees_with_rate),
    employeesWithoutRate,
    liabilityZar:
      row.liability_zar === null || unpricedDaysRemaining > 0
        ? null
        : roundMoney(Number(row.liability_zar)),
  };
}

async function loadWaitingForHr(
  companyId: number,
): Promise<HrWaitingRequestRow[]> {
  const result = await pool.query<HrWaitingRequestRow>(
    `SELECT
       request.id,
       COALESCE(NULLIF(BTRIM(employee.display_name), ''), employee.email)
         AS employee_name,
       leave_types.name AS leave_type,
       request.start_date::TEXT AS start_date,
       request.end_date::TEXT AS end_date,
       request.working_days_count
     FROM leave_requests AS request
     JOIN users AS employee
       ON employee.id = request.employee_user_id
      AND employee.company_id = request.company_id
     JOIN leave_types
       ON leave_types.id = request.leave_type_id
      AND leave_types.company_id = request.company_id
     WHERE request.company_id = $1
       AND request.status = 'pending_hr'
     ORDER BY request.submitted_at, request.id
     LIMIT 5`,
    [companyId],
  );
  return result.rows;
}

async function loadGoodToKnow(
  companyId: number,
): Promise<Array<{ text: string; leaveTypeId: number }>> {
  const [typeResult, rulesResult] = await Promise.all([
    pool.query<{
      id: number;
      name: string;
      default_days: number;
      has_balance: boolean;
      cycle_kind: string;
      accrual: string;
      eligible_after_months: number;
      allow_backdate: boolean;
      requires_document_after_days: number | null;
      ignores_blocks: boolean;
      carry_over_cap: number | string;
      carry_over_expiry_months: number;
    }>(
      `SELECT id, name, default_days, has_balance,
              COALESCE(cycle_kind, 'calendar') AS cycle_kind,
              COALESCE(accrual, 'upfront') AS accrual,
              COALESCE(eligible_after_months, 0) AS eligible_after_months,
              allow_backdate,
              requires_document_after_days,
              COALESCE(ignores_blocks, false) AS ignores_blocks,
              COALESCE(carry_over_cap, 0) AS carry_over_cap,
              COALESCE(carry_over_expiry_months, 0) AS carry_over_expiry_months
       FROM leave_types
       WHERE company_id = $1
         AND COALESCE(is_active, true) = true
       ORDER BY LOWER(name), id`,
      [companyId],
    ),
    pool.query<{
      min_notice_days: number;
      staff_reviewer: "manager" | "company_admin";
      hr_step_min_days: number;
      hr_step_unpaid: boolean;
      medical_document_after_working_days: number;
    }>(
      `SELECT COALESCE(min_notice_days, 0) AS min_notice_days,
              COALESCE(staff_reviewer, 'manager') AS staff_reviewer,
              COALESCE(hr_step_min_days, 8) AS hr_step_min_days,
              COALESCE(hr_step_unpaid, true) AS hr_step_unpaid,
              COALESCE(medical_document_after_working_days, 2)
                AS medical_document_after_working_days
       FROM company_leave_rules
       WHERE company_id = $1
       LIMIT 1`,
      [companyId],
    ),
  ]);
  const rulesRow = rulesResult.rows[0];
  const rules: LeavePolicyRules = {
    minNoticeDays: Number(rulesRow?.min_notice_days ?? 0),
    staffReviewer:
      rulesRow?.staff_reviewer === "company_admin"
        ? "company_admin"
        : "manager",
    hrStepMinDays: Number(rulesRow?.hr_step_min_days ?? 8),
    hrStepUnpaid: rulesRow?.hr_step_unpaid ?? true,
    medicalDocumentAfterWorkingDays: Number(
      rulesRow?.medical_document_after_working_days ?? 2,
    ),
  };
  const types: Array<LeavePolicyType & { id: number }> = typeResult.rows.map(
    (row) => ({
      id: row.id,
      name: row.name,
      defaultDays: Number(row.default_days),
      hasBalance: row.has_balance,
      cycleKind: (
        row.cycle_kind === "anniversary" || row.cycle_kind === "months_36"
          ? row.cycle_kind
          : "calendar"
      ) as PolicyCycleKind,
      accrual: (row.accrual === "monthly" ? "monthly" : "upfront") as PolicyAccrual,
      eligibleAfterMonths: row.eligible_after_months,
      allowBackdate: row.allow_backdate,
      requiresDocumentAfterDays: row.requires_document_after_days,
      ignoresBlocks: row.ignores_blocks,
      carryOverCap: Number(row.carry_over_cap ?? 0),
      carryOverExpiryMonths: row.carry_over_expiry_months ?? 0,
    }),
  );
  const notes = goodToKnowNotes(types, rules);
  return notes
    .map((note) => {
      const match = types.find(
        (type) =>
          type.name.trim().toLocaleLowerCase() ===
          note.leaveTypeName.trim().toLocaleLowerCase(),
      );
      return match
        ? { text: note.text, leaveTypeId: match.id }
        : null;
    })
    .filter((note): note is { text: string; leaveTypeId: number } => note !== null);
}

async function loadSickPatternAlerts(
  companyId: number,
  today: string,
): Promise<Array<{ id: string; employeeName: string; sickCount: number }>> {
  const windowStartText = sickPatternWindowStart(today);
  const result = await pool.query<SickPatternRow>(
    `SELECT
       employee.id,
       COALESCE(NULLIF(BTRIM(employee.display_name), ''), employee.email)
         AS display_name,
       COUNT(request.id)::INT AS sick_count
     FROM leave_requests AS request
     JOIN users AS employee
       ON employee.id = request.employee_user_id
      AND employee.company_id = request.company_id
     JOIN leave_types AS type
       ON type.id = request.leave_type_id
      AND type.company_id = request.company_id
     WHERE request.company_id = $1
       AND LOWER(BTRIM(type.name)) = 'sick'
       AND request.status IN ('pending', 'pending_hr', 'approved')
       AND request.start_date >= $2::DATE
       AND request.start_date <= $3::DATE
     GROUP BY employee.id, employee.display_name, employee.email
     HAVING COUNT(request.id) > $4
     ORDER BY COUNT(request.id) DESC, display_name, employee.id`,
    [companyId, windowStartText, today, SICK_PATTERN_THRESHOLD],
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    employeeName: row.display_name,
    sickCount: Number(row.sick_count),
  }));
}

homeRouter.get(
  "/",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const actor = req.user!;
    const today = todayInSast();
    const week = currentWeekRange(today);
    const [balances, pendingResult, recentResult] = await Promise.all([
      listBalances(actor.id, companyId),
      pool.query<PendingCountRow>(
        `SELECT COUNT(*)::INT AS pending_count
         FROM leave_requests
         WHERE company_id = $1
           AND employee_user_id = $2
           AND status IN ('pending', 'pending_hr')`,
        [companyId, actor.id],
      ),
      pool.query<RecentRequestRow>(
        `SELECT
           request.id::TEXT AS id,
           COALESCE(employee.display_name, employee.email) AS requester_name,
           leave_types.name AS leave_type,
           request.start_date::TEXT AS start_date,
           request.end_date::TEXT AS end_date,
           request.status
         FROM leave_requests AS request
         JOIN users AS employee
           ON employee.id = request.employee_user_id
          AND employee.company_id = request.company_id
         JOIN leave_types
           ON leave_types.id = request.leave_type_id
          AND leave_types.company_id = request.company_id
         WHERE request.company_id = $1
           AND request.employee_user_id = $2
         ORDER BY request.submitted_at DESC, request.id DESC
         LIMIT 5`,
        [companyId, actor.id],
      ),
    ]);

    const shared = {
      role: actor.role,
      balances,
      pendingCount: Number(pendingResult.rows[0]?.pending_count ?? 0),
      recent: recentResult.rows.map((row) => ({
        id: row.id,
        requesterName: row.requester_name,
        leaveType: row.leave_type,
        startDate: row.start_date,
        endDate: row.end_date,
        status: row.status,
      })),
    };

    if (actor.role === "staff") {
      const [comingUp, awayThisWeek, holidays, goodToKnow] = await Promise.all([
        loadComingUp(companyId, actor.id, today),
        loadAwayPeople(
          companyId,
          actor.id,
          actor.role,
          week.startDate,
          week.endDate,
        ),
        loadUpcomingHolidays(companyId, today),
        loadGoodToKnow(companyId),
      ]);
      res.json({
        ...shared,
        comingUp: comingUp.map((row) => ({
          id: row.id,
          requesterName: row.requester_name,
          leaveType: row.leave_type,
          startDate: row.start_date,
          endDate: row.end_date,
          status: row.status,
        })),
        awayThisWeek: awayThisWeek.map(toAwayPerson),
        holidays,
        goodToKnow,
      });
      return;
    }

    if (actor.role === "manager") {
      const [waitingRows, awayToday, awayThisWeek] = await Promise.all([
        loadWaitingForManager(companyId, actor.id, today),
        loadAwayPeople(companyId, actor.id, actor.role, today, today),
        loadAwayPeople(
          companyId,
          actor.id,
          actor.role,
          week.startDate,
          week.endDate,
        ),
      ]);
      res.json({
        ...shared,
        waitingForYou: waitingRows.map(toHomeWaitingRequest),
        awayToday: awayToday.map(toAwayPerson),
        awayThisWeek: awayThisWeek.map(toAwayPerson),
      });
      return;
    }

    if (actor.role !== "company_admin") {
      res.status(403).json({ error: "You are not allowed to do that" });
      return;
    }

    const [companyAwayToday, liability, waitingForHr, sickPatternAlerts] =
      await Promise.all([
        loadAwayPeople(companyId, actor.id, actor.role, today, today),
        loadCompanyLiability(companyId),
        loadWaitingForHr(companyId),
        loadSickPatternAlerts(companyId, today),
      ]);
    res.json({
      ...shared,
      companyAwayToday: companyAwayToday.map(toAwayPerson),
      liability,
      waitingForHr: waitingForHr.map(toHomeHrWaitingRequest),
      sickPatternAlerts,
    });
  },
);
