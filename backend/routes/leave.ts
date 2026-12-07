import { listLeaveRequestEvents, recordEvent } from "../leave/events.js";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer, { type MulterError } from "multer";
import type { Pool, PoolClient } from "pg";
import { pool } from "../db.js";
import { enqueueNotification } from "../notifications.js";
import {
  assertSupportingFile,
  asciiDownloadName,
  documentIsRequired,
  documentThresholdForType,
  isDocumentDeferredFlag,
  MAX_SUPPORTING_FILE_BYTES,
  UnsupportedSupportingFileError,
} from "../leave/supportingFile.js";
import {
  appOrigin,
  leaveBookedForYou,
  leaveCancelled,
  leaveDecision,
  leaveDocumentReminder,
  leaveSubmitted,
  sendMail,
} from "../mail/index.js";
import type { AuthedUser } from "../middleware/auth.js";
import {
  applyApprovedLeaveToBalance,
  getBalance,
  listBalances,
  restoreApprovedLeaveBalance,
} from "../leave/balances.js";
import { buildLeaveReviewEvents } from "../leave/reviewEvents.js";
import {
  canReviewLeaveRequest,
  documentNotifyKind,
} from "../leave/reviewerAccess.js";
import {
  dateInSast,
  leaveHasStartedInSast,
  todayInSast,
} from "../leave/todayInSast.js";
import {
  countWorkingDaysAfter,
  countWorkingDaysPreview,
  type DayHalf,
  type WorkingDayFlags,
} from "../leave/workingDays.js";
import { requiresHrReview } from "../leave/approvalChain.js";
import { hasOverlappingLeaveRequest } from "../leave/overlap.js";
import {
  firstBlockWarning,
  loadLeavePolicyWarnings,
  type LeaveWarning,
} from "../leave/blocks.js";
import { ensureZaHolidaysForCompany } from "../leave/seedZaHolidays.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId, sameCompanyId } from "../tenancy.js";
import { getSickPatternCount, isSickPattern } from "../leave/sickPattern.js";

export const leaveRouter = Router();
export const teamRouter = Router();
export const userBalancesRouter = Router();

const routesDirectory = dirname(fileURLToPath(import.meta.url));
const backendDirectory =
  basename(dirname(routesDirectory)) === "dist"
    ? dirname(dirname(routesDirectory))
    : dirname(routesDirectory);
const uploadsDirectory =
  process.env.VERCEL === "1"
    ? resolve(tmpdir(), "leave-request-system", "uploads", "leave")
    : resolve(backendDirectory, "uploads", "leave");
const AUTO_APPROVE_REASON =
  "Automatically approved because no other eligible reviewer is available";
type Queryable = Pool | PoolClient;

const leaveUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SUPPORTING_FILE_BYTES,
    files: 1,
    fields: 16,
    fieldNameSize: 100,
    fieldSize: 10_000,
  },
  fileFilter: (_req, file, callback) => {
    try {
      file.mimetype = assertSupportingFile(file.originalname, file.mimetype);
      callback(null, true);
    } catch (error) {
      callback(error as Error);
    }
  },
});

type LeaveTypeRow = {
  id: number;
  company_id: number;
  name: string;
  is_active: boolean;
  allow_backdate: boolean;
  requires_document_after_days: number | null;
};

type CalendarRow = WorkingDayFlags;

type ReviewerRow = {
  staff_reviewer: "manager" | "company_admin";
  manager_reviewer: "company_admin";
  manager_id: number | null;
  manager_email: string | null;
  manager_name: string | null;
  admin_id: number | null;
  admin_email: string | null;
  admin_name: string | null;
};

type LeaveRequestRow = {
  id: number;
  status: string;
  start_date: string;
  end_date: string;
  working_days_count: number;
  submitted_at: Date;
};

class LeaveRequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "LeaveRequestError";
  }
}

function refuseBlockedLeave(warnings: LeaveWarning[]): void {
  const blocked = firstBlockWarning(warnings);
  if (blocked) {
    throw new LeaveRequestError(blocked.message, 400, { warnings });
  }
}

function formatBalanceDays(days: number): string {
  return String(Math.round((days + Number.EPSILON) * 10) / 10);
}

function insufficientBalanceMessage(available: number, pending: number): string {
  return `You have ${formatBalanceDays(available)} days available (${formatBalanceDays(pending)} pending)`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveInteger(value: unknown): number | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

type LeaveEmployee = {
  id: number;
  email: string;
  role: AuthedUser["role"];
  display_name: string | null;
  department_id: number | null;
};

async function resolveLeaveEmployee(
  actor: AuthedUser,
  companyId: number,
  employeeUserIdValue: unknown,
  executor: Queryable,
): Promise<LeaveEmployee> {
  if (
    employeeUserIdValue !== undefined &&
    employeeUserIdValue !== null &&
    employeeUserIdValue !== "" &&
    parsePositiveInteger(employeeUserIdValue) === null
  ) {
    throw new LeaveRequestError("Invalid employee user id");
  }

  const requestedId = parsePositiveInteger(employeeUserIdValue);
  if (!requestedId || requestedId === actor.id) {
    return {
      id: actor.id,
      email: actor.email,
      role: actor.role,
      display_name: actor.display_name,
      department_id: null,
    };
  }

  const found = await executor.query<{
    id: number;
    email: string;
    role: AuthedUser["role"];
    display_name: string | null;
    company_id: number | null;
    department_id: number | null;
    status: string;
  }>(
    `SELECT id, email, role, display_name, company_id, department_id, status
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [requestedId],
  );
  const target = found.rows[0];
  if (!target || target.company_id !== companyId) {
    throw new LeaveRequestError("Not found", 404);
  }

  if (actor.role === "staff") {
    throw new LeaveRequestError("You are not allowed to do that", 403);
  }

  if (target.status !== "active") {
    throw new LeaveRequestError("You are not allowed to do that", 403);
  }

  if (actor.role === "manager") {
    if (target.role !== "staff") {
      throw new LeaveRequestError("You are not allowed to do that", 403);
    }
    const scope = await executor.query<{ ok: boolean }>(
      `SELECT EXISTS(
         SELECT 1
         FROM users AS actor
         WHERE actor.id = $1
           AND actor.company_id = $2
           AND (
             (
               actor.department_id IS NOT NULL
               AND actor.department_id = $3
             )
             OR $3 IN (
               SELECT departments.id
               FROM departments
               WHERE departments.company_id = $2
                 AND departments.manager_id = actor.id
             )
           )
       ) AS ok`,
      [actor.id, companyId, target.department_id],
    );
    if (!scope.rows[0]?.ok) {
      throw new LeaveRequestError("You are not allowed to do that", 403);
    }
  } else if (actor.role === "company_admin") {
    if (target.role !== "staff" && target.role !== "manager") {
      throw new LeaveRequestError("You are not allowed to do that", 403);
    }
  } else {
    throw new LeaveRequestError("You are not allowed to do that", 403);
  }

  return {
    id: target.id,
    email: target.email,
    role: target.role,
    display_name: target.display_name,
    department_id: target.department_id,
  };
}

function parseDate(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number(value.slice(0, 4)) === 0
  ) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
    ? value
    : null;
}

function getLeaveTypeId(value: unknown): number | null {
  if (!isRecord(value)) return null;
  return parsePositiveInteger(value.leaveTypeId ?? value.typeId ?? value.type);
}

function parseDayHalf(value: unknown): DayHalf | null {
  if (value === undefined || value === null || value === "") return "full";
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (key === "full") return "full";
  if (key === "am" || key === "morning") return "am";
  if (key === "pm" || key === "afternoon") return "pm";
  return null;
}

function dayHalfFromBody(body: unknown, edge: "start" | "end"): DayHalf | null {
  if (!isRecord(body)) return "full";
  const halfKey = edge === "start" ? "startHalf" : "endHalf";
  const partKey = edge === "start" ? "startPart" : "endPart";
  const raw = body[halfKey] ?? body[partKey];
  return parseDayHalf(raw);
}

async function getLeaveType(
  companyId: number,
  leaveTypeId: number,
  executor: Queryable,
): Promise<LeaveTypeRow | null> {
  const result = await executor.query<LeaveTypeRow>(
    `SELECT
       id,
       company_id,
       name,
       COALESCE(is_active, true) AS is_active,
       allow_backdate,
       requires_document_after_days
     FROM leave_types
     WHERE id = $1
     LIMIT 1`,
    [leaveTypeId],
  );
  const leaveType = result.rows[0];
  if (!leaveType) return null;
  if (leaveType.company_id !== companyId) {
    throw new LeaveRequestError("Leave type belongs to another company", 403);
  }
  if (!leaveType.is_active) return null;
  return leaveType;
}

async function getCalendarForRange(
  companyId: number,
  startDate: string,
  endDate: string,
  executor: Queryable,
) {
  const companyResult = await executor.query<CalendarRow>(
    `SELECT
       monday_is_working AS "mondayIsWorking",
       tuesday_is_working AS "tuesdayIsWorking",
       wednesday_is_working AS "wednesdayIsWorking",
       thursday_is_working AS "thursdayIsWorking",
       friday_is_working AS "fridayIsWorking",
       saturday_is_working AS "saturdayIsWorking",
       sunday_is_working AS "sundayIsWorking"
     FROM companies
     WHERE id = $1
     LIMIT 1`,
    [companyId],
  );
  const settings = companyResult.rows[0];
  if (!settings) {
    throw new LeaveRequestError("Company calendar not found", 404);
  }

  await ensureZaHolidaysForCompany(companyId, executor);
  const holidaysResult = await executor.query<{ date: string; name: string }>(
    `SELECT holiday_date::date::TEXT AS date, name
     FROM public_holidays
     WHERE company_id = $1
       AND holiday_date BETWEEN $2::date AND $3::date
     ORDER BY holiday_date`,
    [companyId, startDate, endDate],
  );
  return {
    settings,
    holidays: holidaysResult.rows,
  };
}

async function getCompanyWorkingCalendar(companyId: number) {
  const calendar = await getCalendarForRange(
    companyId,
    "1900-01-01",
    "2100-01-01",
    pool,
  );
  return {
    flags: calendar.settings,
    holidays: calendar.holidays.map((holiday) => holiday.date),
  };
}

function workingDaysBetween(
  startDate: string,
  endDate: string,
  settings: WorkingDayFlags,
  holidays: { date: string; name: string }[],
  startHalf: DayHalf = "full",
  endHalf: DayHalf = "full",
) {
  try {
    return countWorkingDaysPreview(
      settings,
      holidays.map((holiday) => holiday.date),
      startDate,
      endDate,
      startHalf,
      endHalf,
    );
  } catch (error) {
    if (error instanceof RangeError) {
      throw new LeaveRequestError(error.message);
    }
    throw error;
  }
}

function wholeDaysBetween(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  return (end - start) / (24 * 60 * 60 * 1000);
}

async function findReviewer(
  companyId: number,
  employeeId: number,
  employeeRole: string,
  executor: Queryable,
): Promise<{ id: number; email: string; name: string } | null> {
  const result = await executor.query<ReviewerRow>(
    `SELECT
       COALESCE(rules.staff_reviewer, 'manager') AS staff_reviewer,
       COALESCE(rules.manager_reviewer, 'company_admin') AS manager_reviewer,
       CASE
         WHEN requester.role = 'staff'
          AND COALESCE(rules.staff_reviewer, 'manager') = 'manager'
          AND department_manager.id <> requester.id
         THEN department_manager.id
         ELSE NULL
       END AS manager_id,
       CASE
         WHEN requester.role = 'staff'
          AND COALESCE(rules.staff_reviewer, 'manager') = 'manager'
          AND department_manager.id <> requester.id
         THEN department_manager.email
         ELSE NULL
       END AS manager_email,
       CASE
         WHEN requester.role = 'staff'
          AND COALESCE(rules.staff_reviewer, 'manager') = 'manager'
          AND department_manager.id <> requester.id
         THEN COALESCE(department_manager.display_name, department_manager.email)
         ELSE NULL
       END AS manager_name,
       company_admin.id AS admin_id,
       company_admin.email AS admin_email,
       COALESCE(company_admin.display_name, company_admin.email) AS admin_name
     FROM users AS requester
     LEFT JOIN company_leave_rules AS rules
       ON rules.company_id = requester.company_id
     LEFT JOIN departments AS department
       ON department.id = requester.department_id
      AND department.company_id = requester.company_id
     LEFT JOIN users AS department_manager
       ON department_manager.id = department.manager_id
      AND department_manager.company_id = requester.company_id
      AND department_manager.status = 'active'
     LEFT JOIN LATERAL (
       SELECT id, email, display_name
       FROM users
       WHERE company_id = requester.company_id
         AND role = 'company_admin'
         AND status = 'active'
         AND id <> requester.id
       ORDER BY id
       LIMIT 1
     ) AS company_admin ON true
     WHERE requester.id = $1
       AND requester.company_id = $2
       AND requester.role = $3
     LIMIT 1`,
    [employeeId, companyId, employeeRole],
  );
  const row = result.rows[0];
  if (!row) return null;

  if (employeeRole === "staff" && row.staff_reviewer === "manager") {
    if (row.manager_id && row.manager_email && row.manager_name) {
      return {
        id: row.manager_id,
        email: row.manager_email,
        name: row.manager_name,
      };
    }
  }

  if (row.admin_id && row.admin_email && row.admin_name) {
    return {
      id: row.admin_id,
      email: row.admin_email,
      name: row.admin_name,
    };
  }
  return null;
}

async function findHrReviewer(
  companyId: number,
  employeeUserId: number,
  excludeUserId: number,
  actorUserId: number,
  executor: Queryable,
): Promise<{ id: number; email: string; name: string } | null> {
  const excluded = [...new Set([employeeUserId, excludeUserId, actorUserId])];
  const result = await executor.query<{
    id: number;
    email: string;
    name: string;
  }>(
    `SELECT id, email, COALESCE(display_name, email) AS name
     FROM users
     WHERE company_id = $1
       AND role = 'company_admin'
       AND status = 'active'
       AND NOT (id = ANY($2::int[]))
     ORDER BY id
     LIMIT 1`,
    [companyId, excluded],
  );
  return result.rows[0] ?? null;
}

async function loadApprovalSteps(companyId: number, leaveRequestId: number) {
  const result = await pool.query<{
    step_number: number;
    step_kind: "manager" | "hr";
    status: "pending" | "waiting" | "approved" | "skipped";
    assignee_user_id: number | null;
    assignee_name: string | null;
    acted_by_name: string | null;
    on_behalf_of_name: string | null;
    acted_at: Date | null;
  }>(
    `SELECT
       step.step_number,
       step.step_kind,
       step.status,
       step.assignee_user_id,
       COALESCE(assignee.display_name, assignee.email) AS assignee_name,
       COALESCE(actor.display_name, actor.email) AS acted_by_name,
       COALESCE(on_behalf.display_name, on_behalf.email) AS on_behalf_of_name,
       step.acted_at
     FROM leave_approval_steps AS step
     LEFT JOIN users AS assignee
       ON assignee.id = step.assignee_user_id
      AND assignee.company_id = step.company_id
     LEFT JOIN users AS actor
       ON actor.id = step.acted_by_user_id
      AND actor.company_id = step.company_id
     LEFT JOIN users AS on_behalf
       ON on_behalf.id = step.acted_on_behalf_of_user_id
      AND on_behalf.company_id = step.company_id
     WHERE step.company_id = $1
       AND step.leave_request_id = $2
     ORDER BY step.step_number`,
    [companyId, leaveRequestId],
  );
  return result.rows.map((row) => ({
    stepNumber: row.step_number,
    kind: row.step_kind,
    status: row.status,
    assigneeUserId: row.assignee_user_id,
    assigneeName: row.assignee_name,
    actedByName: row.acted_by_name,
    onBehalfOfName: row.on_behalf_of_name,
    actedAt: row.acted_at ? row.acted_at.toISOString() : null,
  }));
}

async function findDocumentNotifyReviewer(
  companyId: number,
  employeeId: number,
  executor: Queryable,
): Promise<{ id: number; email: string; name: string } | null> {
  const result = await executor.query<{
    employee_role: string;
    manager_id: number | null;
    manager_email: string | null;
    manager_name: string | null;
    manager_role: string | null;
    admin_id: number | null;
    admin_email: string | null;
    admin_name: string | null;
  }>(
    `SELECT
       requester.role AS employee_role,
       department_manager.id AS manager_id,
       department_manager.email AS manager_email,
       COALESCE(department_manager.display_name, department_manager.email)
         AS manager_name,
       department_manager.role AS manager_role,
       company_admin.id AS admin_id,
       company_admin.email AS admin_email,
       COALESCE(company_admin.display_name, company_admin.email) AS admin_name
     FROM users AS requester
     LEFT JOIN departments AS department
       ON department.id = requester.department_id
      AND department.company_id = requester.company_id
     LEFT JOIN users AS department_manager
       ON department_manager.id = department.manager_id
      AND department_manager.company_id = requester.company_id
      AND department_manager.status = 'active'
     LEFT JOIN LATERAL (
       SELECT id, email, display_name
       FROM users
       WHERE company_id = requester.company_id
         AND role = 'company_admin'
         AND status = 'active'
         AND id <> requester.id
       ORDER BY id
       LIMIT 1
     ) AS company_admin ON true
     WHERE requester.id = $1
       AND requester.company_id = $2
     LIMIT 1`,
    [employeeId, companyId],
  );
  const row = result.rows[0];
  if (!row) return null;

  const kind = documentNotifyKind({
    employeeUserId: employeeId,
    employeeRole: row.employee_role,
    departmentManager:
      row.manager_id && row.manager_role
        ? { id: row.manager_id, role: row.manager_role }
        : null,
    companyAdminId: row.admin_id,
  });
  if (
    kind === "department_manager" &&
    row.manager_id &&
    row.manager_email &&
    row.manager_name
  ) {
    return {
      id: row.manager_id,
      email: row.manager_email,
      name: row.manager_name,
    };
  }
  if (kind === "company_admin" && row.admin_id && row.admin_email && row.admin_name) {
    return {
      id: row.admin_id,
      email: row.admin_email,
      name: row.admin_name,
    };
  }
  return null;
}

function getUploadErrorMessage(error: MulterError): {
  status: number;
  message: string;
} {
  if (error.code === "LIMIT_FILE_SIZE") {
    return {
      status: 413,
      message: "Supporting file must be 4 MB or smaller",
    };
  }
  return { status: 400, message: "Invalid supporting file upload" };
}

function parseLeaveUpload(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  leaveUpload.single("file")(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }
    if (error instanceof UnsupportedSupportingFileError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof multer.MulterError) {
      const result = getUploadErrorMessage(error);
      res.status(result.status).json({ error: result.message });
      return;
    }
    next(error);
  });
}

async function saveSupportingDocument(
  executor: Queryable,
  leaveRequestId: number,
  file: Express.Multer.File,
): Promise<void> {
  const mime = assertSupportingFile(file.originalname, file.mimetype);
  await executor.query(
    `DELETE FROM leave_documents WHERE leave_request_id = $1`,
    [leaveRequestId],
  );
  await executor.query(
    `INSERT INTO leave_documents (
       leave_request_id, filename, mime, size_bytes, file
     )
     VALUES ($1, $2, $3, $4, $5)`,
    [leaveRequestId, file.originalname, mime, file.size, file.buffer],
  );
}

async function deleteSupportingDocuments(
  executor: Queryable,
  leaveRequestId: number,
): Promise<void> {
  await executor.query(
    `DELETE FROM leave_documents WHERE leave_request_id = $1`,
    [leaveRequestId],
  );
}

async function loadSupportingDocument(
  executor: Queryable,
  leaveRequestId: number,
): Promise<{
  filename: string;
  mime: string;
  file: Buffer;
} | null> {
  const result = await executor.query<{
    filename: string;
    mime: string;
    file: Buffer;
  }>(
    `SELECT filename, mime, file
     FROM leave_documents
     WHERE leave_request_id = $1
     ORDER BY id DESC
     LIMIT 1`,
    [leaveRequestId],
  );
  return result.rows[0] ?? null;
}

async function hasStoredSupportingFile(
  executor: Queryable,
  leaveRequestId: number,
): Promise<boolean> {
  const result = await executor.query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM leave_documents WHERE leave_request_id = $1
     ) AS exists`,
    [leaveRequestId],
  );
  return Boolean(result.rows[0]?.exists);
}

async function canDownloadSupportingFile(
  actor: AuthedUser,
  row: QueueRequestRow,
): Promise<boolean> {
  if (row.employee_user_id === actor.id) return true;
  return canReviewRequest(actor, row);
}

leaveRouter.get(
  "/eligible-employees",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const result = await pool.query<{
      id: number;
      email: string;
      display_name: string | null;
      role: "staff" | "manager";
      department_id: number | null;
      department_name: string | null;
    }>(
      `SELECT users.id, users.email, users.display_name, users.role,
              users.department_id, departments.name AS department_name
       FROM users
       LEFT JOIN departments
         ON departments.id = users.department_id
        AND departments.company_id = users.company_id
       WHERE users.company_id = $1
         AND users.status = 'active'
         AND users.id <> $3
         AND (
           ($2 = 'company_admin' AND users.role IN ('staff', 'manager'))
           OR (
             $2 = 'manager'
             AND users.role = 'staff'
             AND (
               (
                 users.department_id IS NOT NULL
                 AND users.department_id = (
                   SELECT actor.department_id
                   FROM users AS actor
                   WHERE actor.id = $3
                     AND actor.company_id = $1
                 )
               )
               OR users.department_id IN (
                 SELECT departments.id
                 FROM departments
                 WHERE departments.company_id = $1
                   AND departments.manager_id = $3
               )
             )
           )
         )
       ORDER BY LOWER(COALESCE(users.display_name, users.email)), users.id`,
      [companyId, req.user!.role, req.user!.id],
    );
    res.json({
      employees: result.rows.map((employee) => ({
        id: employee.id,
        email: employee.email,
        displayName: employee.display_name ?? employee.email,
        role: employee.role,
        departmentId: employee.department_id,
        departmentName: employee.department_name,
      })),
    });
  },
);

leaveRouter.get(
  "/preview",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const leaveTypeId = parsePositiveInteger(
      req.query.leaveTypeId ?? req.query.typeId,
    );
    const startDate = parseDate(req.query.start);
    const endDate = parseDate(req.query.end);
    const startHalf = parseDayHalf(req.query.startHalf ?? req.query.startPart);
    const endHalf = parseDayHalf(req.query.endHalf ?? req.query.endPart);
    if (!leaveTypeId || !startDate || !endDate || !startHalf || !endHalf) {
      res.status(400).json({
        error: "Leave type, start date, and end date are required",
      });
      return;
    }

    let employee: LeaveEmployee;
    try {
      employee = await resolveLeaveEmployee(
        req.user!,
        companyId,
        req.query.employeeUserId,
        pool,
      );
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
    if (endDate < startDate) {
      res.status(400).json({ error: "End date must be on or after start date" });
      return;
    }

    let leaveType: LeaveTypeRow | null;
    try {
      leaveType = await getLeaveType(companyId, leaveTypeId, pool);
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
    if (!leaveType) {
      res.status(404).json({ error: "Leave type not found" });
      return;
    }

    let calendar;
    let previewDays;
    try {
      calendar = await getCalendarForRange(
        companyId,
        startDate,
        endDate,
        pool,
      );
      previewDays = workingDaysBetween(
        startDate,
        endDate,
        calendar.settings,
        calendar.holidays,
        startHalf,
        endHalf,
      );
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
    const workingDaysCount = previewDays.workingDays;
    const excluded = calendar.holidays
      .filter((holiday) => previewDays.excluded.includes(holiday.date))
      .map((holiday) => holiday.date);
    const holidays = calendar.holidays.filter((holiday) =>
      previewDays.excluded.includes(holiday.date),
    );

    const today = todayInSast();
    const rulesResult = await pool.query<{
      min_notice_days: number;
      medical_document_after_working_days: number;
    }>(
      `SELECT COALESCE(min_notice_days, 0) AS min_notice_days,
              COALESCE(medical_document_after_working_days, 2)
                AS medical_document_after_working_days
       FROM company_leave_rules
       WHERE company_id = $1
       LIMIT 1`,
      [companyId],
    );
    const minNoticeDays = Number(rulesResult.rows[0]?.min_notice_days ?? 0);
    const noticeWarnings: string[] = [];
    if (!leaveType.allow_backdate && startDate < today) {
      noticeWarnings.push("This leave type does not allow backdated requests");
    }
    if (
      !leaveType.allow_backdate &&
      minNoticeDays > 0 &&
      wholeDaysBetween(today, startDate) < minNoticeDays
    ) {
      noticeWarnings.push(
        `This request must be submitted at least ${minNoticeDays} days in advance`,
      );
    }

    const balance = await getBalance(
      employee.id,
      companyId,
      leaveTypeId,
      pool,
    );
    const remaining =
      balance?.hasBalance && balance.hasBalanceRow
        ? balance.available
        : null;
    const availableAfter =
      remaining === null ? null : remaining - workingDaysCount;
    if (workingDaysCount <= 0) {
      noticeWarnings.push("Your dates contain no working days");
    }
    if (balance?.hasBalance && !balance.hasBalanceRow) {
      noticeWarnings.push("No balance exists for this leave type");
    }
    if (
      balance?.hasBalance &&
      balance.available !== null &&
      workingDaysCount > balance.available
    ) {
      noticeWarnings.push(
        insufficientBalanceMessage(balance.available, balance.pending),
      );
    }

    const warnings = await loadLeavePolicyWarnings(pool, {
      companyId,
      userId: employee.id,
      leaveTypeId,
      startDate,
      endDate,
    });

    const effectiveDocumentThreshold = documentThresholdForType(
      leaveType.name,
      leaveType.requires_document_after_days,
      rulesResult.rows[0]?.medical_document_after_working_days,
    );
    const documentRequired = documentIsRequired(
      effectiveDocumentThreshold,
      workingDaysCount,
    );
    const documentRule =
      effectiveDocumentThreshold === null
        ? "No supporting file is required for this type."
        : effectiveDocumentThreshold === 0
          ? "A supporting file is required."
          : `A supporting file is required after more than ${effectiveDocumentThreshold} working days.`;

    const reviewer = await findReviewer(
      companyId,
      employee.id,
      employee.role,
      pool,
    );
    const autoApprove = !reviewer && employee.role === "company_admin";
    const approverName = reviewer?.name ?? (autoApprove ? "Auto-approved" : null);

    res.json({
      workingDays: workingDaysCount,
      workingDaysCount,
      excluded,
      excludedDates: excluded,
      holidays: holidays.map((holiday) => ({
        date: holiday.date,
        label: holiday.name,
        name: holiday.name,
      })),
      availableAfter,
      documentRequired,
      documentRule,
      approver: approverName,
      approverName,
      reviewerName: reviewer?.name ?? null,
      warnings,
      noticeWarnings,
    });
  },
);

leaveRouter.post(
  "/",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  parseLeaveUpload,
  async (req, res) => {
    const uploadedFile = req.file;

    try {
      const companyId = requireCompanyId(req.user, res);
      if (companyId === null) return;

      const leaveTypeId = getLeaveTypeId(req.body);
      const startDate = parseDate(req.body?.start);
      const endDate = parseDate(req.body?.end);
      const startHalf = dayHalfFromBody(req.body, "start");
      const endHalf = dayHalfFromBody(req.body, "end");
      const reasonValue = req.body?.reason;
      const reason =
        typeof reasonValue === "string" ? reasonValue.trim() : null;

      if (!leaveTypeId || !startDate || !endDate || !startHalf || !endHalf) {
        throw new LeaveRequestError(
          "Leave type, start date, and end date are required",
        );
      }
      if (endDate < startDate) {
        throw new LeaveRequestError(
          "End date must be on or after start date",
        );
      }
      if (
        reasonValue !== undefined &&
        reasonValue !== null &&
        reasonValue !== "" &&
        typeof reasonValue !== "string"
      ) {
        throw new LeaveRequestError("Reason must be text");
      }
      if (reason && reason.length > 5000) {
        throw new LeaveRequestError("Reason must be 5000 characters or fewer");
      }

      const today = todayInSast();
      const client = await pool.connect();
      let request: LeaveRequestRow;
      let leaveTypeName: string;
      let workingDaysCount: number;
      let policyWarnings: LeaveWarning[] = [];
      let reviewer: { id: number; email: string; name: string } | null =
        null;
      let documentDeferred = false;
      let employee: LeaveEmployee = {
        id: req.user!.id,
        email: req.user!.email,
        role: req.user!.role,
        display_name: req.user!.display_name,
        department_id: null,
      };

      try {
        await client.query("BEGIN");
        employee = await resolveLeaveEmployee(
          req.user!,
          companyId,
          req.body?.employeeUserId,
          client,
        );
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
          companyId,
          employee.id,
        ]);

        const leaveType = await getLeaveType(companyId, leaveTypeId, client);
        if (!leaveType) {
          throw new LeaveRequestError("Leave type not found", 404);
        }
        leaveTypeName = leaveType.name;

        if (!leaveType.allow_backdate && startDate < today) {
          throw new LeaveRequestError(
            "This leave type does not allow backdated requests",
          );
        }

        const calendar = await getCalendarForRange(
          companyId,
          startDate,
          endDate,
          client,
        );
        workingDaysCount = workingDaysBetween(
          startDate,
          endDate,
          calendar.settings,
          calendar.holidays,
          startHalf,
          endHalf,
        ).workingDays;
        if (workingDaysCount <= 0) {
          throw new LeaveRequestError("Your dates contain no working days");
        }

        const rulesResult = await client.query<{
          min_notice_days: number;
          medical_document_after_working_days: number;
        }>(
          `SELECT COALESCE(min_notice_days, 0) AS min_notice_days,
                  COALESCE(medical_document_after_working_days, 2)
                    AS medical_document_after_working_days
           FROM company_leave_rules
           WHERE company_id = $1
           LIMIT 1`,
          [companyId],
        );
        const minNoticeDays = Number(
          rulesResult.rows[0]?.min_notice_days ?? 0,
        );
        const needsDocument = documentIsRequired(
          documentThresholdForType(
            leaveType.name,
            leaveType.requires_document_after_days,
            rulesResult.rows[0]?.medical_document_after_working_days,
          ),
          workingDaysCount,
        );
        documentDeferred =
          needsDocument &&
          !uploadedFile &&
          isDocumentDeferredFlag(req.body?.documentDeferred);
        if (needsDocument && !uploadedFile && !documentDeferred) {
          throw new LeaveRequestError(
            "A supporting file is required, or choose Upload later",
          );
        }
        if (
          !leaveType.allow_backdate &&
          minNoticeDays > 0 &&
          wholeDaysBetween(today, startDate) < minNoticeDays
        ) {
          throw new LeaveRequestError(
            `This request must be submitted at least ${minNoticeDays} days in advance`,
          );
        }

        const balance = await getBalance(
          employee.id,
          companyId,
          leaveTypeId,
          client,
        );
        if (!balance) {
          throw new LeaveRequestError(
            "No balance exists for this leave type",
            400,
          );
        }
        if (balance.hasBalance && !balance.hasBalanceRow) {
          throw new LeaveRequestError(
            "No balance exists for this leave type",
            400,
          );
        }
        if (
          balance.hasBalance &&
          balance.available !== null &&
          workingDaysCount > balance.available
        ) {
          throw new LeaveRequestError(
            insufficientBalanceMessage(balance.available, balance.pending),
          );
        }

        if (
          await hasOverlappingLeaveRequest(
            client,
            companyId,
            employee.id,
            startDate,
            endDate,
          )
        ) {
          throw new LeaveRequestError(
            "These dates overlap an existing pending or approved leave request",
          );
        }

        policyWarnings = await loadLeavePolicyWarnings(client, {
          companyId,
          userId: employee.id,
          leaveTypeId,
          startDate,
          endDate,
        });
        refuseBlockedLeave(policyWarnings);

        reviewer = await findReviewer(
          companyId,
          employee.id,
          employee.role,
          client,
        );
        const autoApprove =
          !reviewer &&
          employee.role === "company_admin" &&
          !documentDeferred;
        if (!reviewer && !autoApprove && !documentDeferred) {
          throw new LeaveRequestError(
            "No eligible reviewer is available for this request",
            409,
          );
        }

        const insertResult = await client.query<LeaveRequestRow>(
          `INSERT INTO leave_requests (
             company_id,
             employee_user_id,
             submitted_by_user_id,
             leave_type_id,
             start_date,
             end_date,
             start_half,
             end_half,
             working_days_count,
             reason,
             supporting_file_name,
             supporting_file_key,
             status,
             reviewer_user_id,
             reviewed_at,
             decision_reason,
             document_deferred,
             document_reminder_sent_at
           )
           VALUES (
             $1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
           )
           RETURNING
             id,
             status,
             start_date::TEXT AS start_date,
             end_date::TEXT AS end_date,
             working_days_count,
             submitted_at`,
          [
            companyId,
            employee.id,
            req.user!.id,
            leaveTypeId,
            startDate,
            endDate,
            startHalf,
            endHalf,
            workingDaysCount,
            reason || null,
            uploadedFile?.originalname ?? null,
            uploadedFile ? "db" : null,
            autoApprove ? "approved" : "pending",
            reviewer?.id ?? null,
            autoApprove ? new Date() : null,
            autoApprove ? AUTO_APPROVE_REASON : null,
            documentDeferred,
            documentDeferred ? new Date() : null,
          ],
        );
        request = insertResult.rows[0];
        if (reviewer && !autoApprove) {
          await client.query(
            `INSERT INTO leave_approval_steps (
               company_id,
               leave_request_id,
               step_number,
               step_kind,
               status,
               assignee_user_id
             )
             VALUES ($1, $2, 1, 'manager', 'pending', $3)
             ON CONFLICT (leave_request_id, step_number) DO NOTHING`,
            [companyId, request.id, reviewer.id],
          );
          await client.query(
            `INSERT INTO leave_request_assignees (
               leave_request_id, company_id, user_id, assignment_type
             )
             VALUES ($1, $2, $3, 'original')`,
            [request.id, companyId, reviewer.id],
          );
        }
        if (autoApprove) {
          const applied = await applyApprovedLeaveToBalance(
            employee.id,
            companyId,
            leaveTypeId,
            workingDaysCount,
            client,
            startDate,
          );
          if (!applied) {
            throw new LeaveRequestError(
              insufficientBalanceMessage(
                balance.available ?? 0,
                balance.pending,
              ),
            );
          }
        }
        if (uploadedFile) {
          await saveSupportingDocument(client, request.id, uploadedFile);
        }

        await recordEvent(client, {
          companyId,
          leaveRequestId: request.id,
          actorUserId: req.user!.id,
          type: autoApprove ? "auto_approve" : "submit",
          after: {
            status: request.status,
            startDate: request.start_date,
            endDate: request.end_date,
            workingDays: Number(request.working_days_count),
            ...(employee.id !== req.user!.id
              ? {
                  onBehalfOfName:
                    employee.display_name ?? employee.email,
                }
              : {}),
          },
          balanceDelta: autoApprove ? -Number(request.working_days_count) : null,
        });

        const requesterName = employee.display_name ?? employee.email;
        if (documentDeferred) {
          const mail = leaveDocumentReminder({
            requestId: request.id,
            requesterName,
            leaveTypeName,
            startDate: request.start_date,
            endDate: request.end_date,
            workingDaysCount,
            actionUrl: new URL(`/leave/${request.id}`, appOrigin()).toString(),
          });
          await enqueueNotification(client, {
            companyId,
            userId: employee.id,
            leaveRequestId: request.id,
            category: "reminder",
            title: "Supporting document reminder",
            body: `${leaveTypeName} leave is submitted but supporting documents are still required.`,
            linkPath: `/leave/${request.id}`,
            email: employee.email,
            template: "leave-document-reminder",
            subject: mail.subject,
            payload: { text: mail.text, html: mail.html },
          });
        } else if (reviewer) {
          const mail = leaveSubmitted({
            requestId: request.id,
            reviewerName: reviewer.name,
            requesterName,
            leaveTypeName,
            startDate: request.start_date,
            endDate: request.end_date,
            workingDaysCount,
            actionUrl: new URL(
              `/team/queue/${request.id}`,
              appOrigin(),
            ).toString(),
          });
          await enqueueNotification(client, {
            companyId,
            userId: reviewer.id,
            leaveRequestId: request.id,
            category: "request",
            title: "New leave request",
            body: `${requesterName} submitted ${leaveTypeName} leave.`,
            linkPath: `/team/queue/${request.id}`,
            email: reviewer.email,
            template: "leave-submitted",
            subject: mail.subject,
            payload: { text: mail.text, html: mail.html },
          });
        }
        if (autoApprove) {
          const mail = leaveDecision({
            requestId: request.id,
            requesterName,
            status: "approved",
            leaveTypeName,
            startDate: request.start_date,
            endDate: request.end_date,
            workingDaysCount,
            decisionReason: null,
            actionUrl: new URL(`/leave/${request.id}`, appOrigin()).toString(),
          });
          await enqueueNotification(client, {
            companyId,
            userId: employee.id,
            leaveRequestId: request.id,
            category: "decision",
            title: "Leave automatically approved",
            body: `Your ${leaveTypeName} leave request was approved.`,
            linkPath: `/leave/${request.id}`,
            email: employee.email,
            template: "leave-decision",
            subject: mail.subject,
            payload: { text: mail.text, html: mail.html },
          });
        }

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      const employeeName = employee.display_name ?? employee.email;
      const actorName = req.user!.display_name ?? req.user!.email;
      const bookedOnBehalf = employee.id !== req.user!.id;

      if (bookedOnBehalf) {
        try {
          await sendMail({
            to: employee.email,
            ...leaveBookedForYou({
              requestId: request.id,
              employeeName,
              actorName,
              leaveTypeName,
              startDate: request.start_date,
              endDate: request.end_date,
              workingDaysCount,
              status: request.status,
              actionUrl: new URL(
                `/leave/${request.id}`,
                appOrigin(),
              ).toString(),
            }),
          });
        } catch (error) {
          console.error("On-behalf notification failed for leave request", {
            requestId: request.id,
            message: error instanceof Error ? error.message : "Unknown error",
          });
        }
      }

      res.status(201).json({
        leaveRequest: {
          id: request.id,
          status: request.status,
          startDate: request.start_date,
          endDate: request.end_date,
          workingDaysCount: request.working_days_count,
          submittedAt: request.submitted_at,
        },
        warnings: policyWarnings,
      });
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
  },
);

type MyLeaveRow = {
  id: number;
  company_id: number;
  employee_user_id: number;
  leave_type_id: number;
  start_date: string;
  end_date: string;
  start_half?: string;
  end_half?: string;
  working_days_count: number;
  reason: string | null;
  supporting_file_name: string | null;
  supporting_file_key: string | null;
  document_deferred: boolean;
  submitted_by_user_id: number | null;
  status: string;
  submitted_at: Date;
  reviewed_at: Date | null;
  cancelled_at: Date | null;
  reviewer_user_id: number | null;
  assigned_user_ids: number[];
  decision_reason: string | null;
  employee_email: string;
  employee_name: string;
  submitted_by_name: string | null;
  leave_type: string;
  requires_document_after_days: number | null;
  medical_document_after_working_days: number;
  reviewer_email?: string | null;
  reviewer_name?: string | null;
};

const MY_LEAVE_SQL = `SELECT
       lr.id,
       lr.company_id,
       lr.employee_user_id,
       lr.leave_type_id,
       lr.start_date::TEXT AS start_date,
       lr.end_date::TEXT AS end_date,
       lr.start_half,
       lr.end_half,
       lr.working_days_count,
       lr.reason,
       lr.supporting_file_name,
       lr.supporting_file_key,
       lr.document_deferred,
       lr.submitted_by_user_id,
       lr.status,
       lr.submitted_at,
       lr.reviewed_at,
       lr.cancelled_at,
       lr.reviewer_user_id,
       lr.decision_reason,
       employee.email AS employee_email,
       COALESCE(employee.display_name, employee.email) AS employee_name,
       COALESCE(submitter.display_name, submitter.email) AS submitted_by_name,
       leave_types.name AS leave_type,
       leave_types.requires_document_after_days,
       COALESCE(rules.medical_document_after_working_days, 2) AS medical_document_after_working_days,
       reviewer.email AS reviewer_email,
       COALESCE(reviewer.display_name, reviewer.email) AS reviewer_name
     FROM leave_requests AS lr
     JOIN users AS employee
       ON employee.id = lr.employee_user_id
      AND employee.company_id = lr.company_id
     JOIN leave_types
       ON leave_types.id = lr.leave_type_id
     LEFT JOIN users AS reviewer
       ON reviewer.id = lr.reviewer_user_id
     LEFT JOIN users AS submitter
       ON submitter.id = lr.submitted_by_user_id
     LEFT JOIN company_leave_rules AS rules
       ON rules.company_id = lr.company_id`;

function toMyLeaveItem(row: MyLeaveRow) {
  const threshold = documentThresholdForType(
    row.leave_type,
    row.requires_document_after_days,
    row.medical_document_after_working_days,
  );
  return {
    id: String(row.id),
    employeeName: row.employee_name,
    leaveTypeId: row.leave_type_id,
    leaveType: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
    startHalf: row.start_half ?? 'full',
    endHalf: row.end_half ?? 'full',
    workingDays: Number(row.working_days_count),
    reason: row.reason,
    supportingFileName: row.supporting_file_name,
    documentDeferred: Boolean(row.document_deferred),
    documentRequired: documentIsRequired(
      threshold,
      Number(row.working_days_count),
    ),
    status: row.status,
    submittedAt: row.submitted_at,
    decisionReason: row.decision_reason,
    reviewerName: row.reviewer_name ?? null,
    approverName: row.reviewer_name ?? null,
    ...(row.submitted_by_user_id &&
    row.submitted_by_user_id !== row.employee_user_id &&
    row.submitted_by_name
      ? {
          submittedBy: {
            id: row.submitted_by_user_id,
            name: row.submitted_by_name,
          },
        }
      : {}),
  };
}

leaveRouter.get(
  "/",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const result = await pool.query<MyLeaveRow>(
      `${MY_LEAVE_SQL}
       WHERE lr.company_id = $1
         AND lr.employee_user_id = $2
       ORDER BY lr.submitted_at DESC, lr.id DESC`,
      [companyId, req.user!.id],
    );
    res.json(result.rows.map(toMyLeaveItem));
  },
);

leaveRouter.patch(
  "/:id",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  parseLeaveUpload,
  async (req, res) => {
    const uploadedFile = req.file;
    try {
      const companyId = requireCompanyId(req.user, res);
      if (companyId === null) return;

      const id = parsePositiveInteger(req.params.id);
      const leaveTypeId = getLeaveTypeId(req.body);
      const startDate = parseDate(req.body?.start);
      const endDate = parseDate(req.body?.end);
      const startHalf = dayHalfFromBody(req.body, "start");
      const endHalf = dayHalfFromBody(req.body, "end");
      const reasonValue = req.body?.reason;
      const reason =
        typeof reasonValue === "string" ? reasonValue.trim() : null;
      const removeFileValue = req.body?.removeFile;
      if (!id) {
        throw new LeaveRequestError("Invalid leave request id");
      }
      if (!leaveTypeId || !startDate || !endDate || !startHalf || !endHalf) {
        throw new LeaveRequestError(
          "Leave type, start date, and end date are required",
        );
      }
      if (endDate < startDate) {
        throw new LeaveRequestError(
          "End date must be on or after the start date",
        );
      }
      if (
        reasonValue !== undefined &&
        reasonValue !== null &&
        typeof reasonValue !== "string"
      ) {
        throw new LeaveRequestError("Reason must be text");
      }
      if (reason && reason.length > 5000) {
        throw new LeaveRequestError("Reason must be 5000 characters or fewer");
      }
      if (
        removeFileValue !== undefined &&
        removeFileValue !== "true" &&
        removeFileValue !== "false"
      ) {
        throw new LeaveRequestError("Invalid supporting file removal value");
      }

      const client = await pool.connect();
      let updated: MyLeaveRow;
      let policyWarnings: LeaveWarning[] = [];
      let notifyReviewerAfterUpload = false;
      try {
        await client.query("BEGIN");
        const requestResult = await client.query<MyLeaveRow>(
          `${MY_LEAVE_SQL}
           WHERE lr.id = $1
           LIMIT 1
           FOR UPDATE OF lr`,
          [id],
        );
        const request = requestResult.rows[0];
        if (
          !request ||
          request.company_id !== companyId ||
          request.employee_user_id !== req.user!.id
        ) {
          throw new LeaveRequestError("Leave request not found", 404);
        }
        if (request.status !== "pending") {
          throw new LeaveRequestError("Only pending requests can be changed");
        }

        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
          companyId,
          req.user!.id,
        ]);

        const leaveType = await getLeaveType(companyId, leaveTypeId, client);
        if (!leaveType) {
          throw new LeaveRequestError("Leave type not found", 404);
        }
        const today = todayInSast();
        if (!leaveType.allow_backdate && startDate < today) {
          throw new LeaveRequestError(
            "This leave type does not allow backdated requests",
          );
        }

        const calendar = await getCalendarForRange(
          companyId,
          startDate,
          endDate,
          client,
        );
        const workingDaysCount = workingDaysBetween(
          startDate,
          endDate,
          calendar.settings,
          calendar.holidays,
          startHalf,
          endHalf,
        ).workingDays;
        if (workingDaysCount <= 0) {
          throw new LeaveRequestError("Your dates contain no working days");
        }
        const removeFile = removeFileValue === "true" && !uploadedFile;
        const storedFile =
          !removeFile &&
          (await hasStoredSupportingFile(client, request.id) ||
            Boolean(request.supporting_file_name));
        const hasSupportingFile = Boolean(uploadedFile || storedFile);
        const rulesResult = await client.query<{
          min_notice_days: number;
          medical_document_after_working_days: number;
        }>(
          `SELECT COALESCE(min_notice_days, 0) AS min_notice_days,
                  COALESCE(medical_document_after_working_days, 2)
                    AS medical_document_after_working_days
           FROM company_leave_rules
           WHERE company_id = $1
           LIMIT 1`,
          [companyId],
        );
        const minNoticeDays = Number(rulesResult.rows[0]?.min_notice_days ?? 0);
        const needsDocument = documentIsRequired(
          documentThresholdForType(
            leaveType.name,
            leaveType.requires_document_after_days,
            rulesResult.rows[0]?.medical_document_after_working_days,
          ),
          workingDaysCount,
        );
        const documentDeferred =
          needsDocument &&
          !hasSupportingFile &&
          (isDocumentDeferredFlag(req.body?.documentDeferred) ||
            Boolean(request.document_deferred));
        if (needsDocument && !hasSupportingFile && !documentDeferred) {
          throw new LeaveRequestError(
            "A supporting file is required, or choose Upload later",
          );
        }
        notifyReviewerAfterUpload =
          Boolean(request.document_deferred) && hasSupportingFile;
        if (
          !leaveType.allow_backdate &&
          minNoticeDays > 0 &&
          wholeDaysBetween(today, startDate) < minNoticeDays
        ) {
          throw new LeaveRequestError(
            `This request must be submitted at least ${minNoticeDays} days in advance`,
          );
        }

        const balance = await getBalance(
          req.user!.id,
          companyId,
          leaveTypeId,
          client,
          id,
        );
        if (!balance) {
          throw new LeaveRequestError("No balance exists for this leave type");
        }
        if (balance.hasBalance && !balance.hasBalanceRow) {
          throw new LeaveRequestError("No balance exists for this leave type");
        }
        if (
          balance.hasBalance &&
          balance.available !== null &&
          workingDaysCount > balance.available
        ) {
          throw new LeaveRequestError(
            insufficientBalanceMessage(balance.available, balance.pending),
          );
        }
        if (
          await hasOverlappingLeaveRequest(
            client,
            companyId,
            req.user!.id,
            startDate,
            endDate,
            id,
          )
        ) {
          throw new LeaveRequestError(
            "These dates overlap an existing pending or approved leave request",
          );
        }

        policyWarnings = await loadLeavePolicyWarnings(client, {
          companyId,
          userId: req.user!.id,
          leaveTypeId,
          startDate,
          endDate,
          excludeRequestId: id,
        });
        refuseBlockedLeave(policyWarnings);

        const nextFileName =
          uploadedFile?.originalname ??
          (removeFile ? null : request.supporting_file_name);
        const nextFileKey = uploadedFile
          ? "db"
          : removeFile
            ? null
            : request.supporting_file_key;
        const updateResult = await client.query<MyLeaveRow>(
          `UPDATE leave_requests
           SET leave_type_id = $3,
               start_date = $4::date,
               end_date = $5::date,
               start_half = $6,
               end_half = $7,
               working_days_count = $8,
               reason = $9,
               supporting_file_name = $10,
               supporting_file_key = $11,
               document_deferred = $12
           WHERE id = $1
             AND employee_user_id = $2
             AND status = 'pending'
           RETURNING id`,
          [
            id,
            req.user!.id,
            leaveTypeId,
            startDate,
            endDate,
            startHalf,
            endHalf,
            workingDaysCount,
            reason || null,
            nextFileName,
            nextFileKey,
            documentDeferred,
          ],
        );
        if (updateResult.rowCount !== 1) {
          throw new LeaveRequestError("Only pending requests can be changed");
        }
        if (uploadedFile) {
          await saveSupportingDocument(client, id, uploadedFile);
        } else if (removeFile) {
          await deleteSupportingDocuments(client, id);
        }
        const updatedResult = await client.query<MyLeaveRow>(
          `${MY_LEAVE_SQL}
           WHERE lr.id = $1
           LIMIT 1`,
          [id],
        );
        const result = updatedResult.rows[0];
        if (!result) {
          throw new LeaveRequestError("Leave request not found", 404);
        }
        updated = result;

          await recordEvent(client, {
          companyId,
          leaveRequestId: id,
          actorUserId: req.user!.id,
          type: "edit",
          before: toMyLeaveItem(request),
          after: toMyLeaveItem(updated),
        });

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      if (notifyReviewerAfterUpload) {
        await notifyDocumentReviewer({
          companyId,
          employeeUserId: updated.employee_user_id,
          employeeName: updated.employee_name,
          requestId: updated.id,
          leaveTypeName: updated.leave_type,
          startDate: updated.start_date,
          endDate: updated.end_date,
          workingDaysCount: Number(updated.working_days_count),
        });
      }

      res.json({ ...toMyLeaveItem(updated), warnings: policyWarnings });
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
  },
);

leaveRouter.get(
  "/balances",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    try {
      const employee = await resolveLeaveEmployee(
        req.user!,
        companyId,
        req.query.employeeUserId,
        pool,
      );
      const balances = await listBalances(employee.id, companyId);
      res.json({ balances });
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
  },
);

userBalancesRouter.get(
  "/:id/balances",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    const found = await pool.query<{
      id: number;
      company_id: number | null;
    }>(
      `SELECT id, company_id
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [id],
    );
    const target = found.rows[0];
    if (!target) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const actor = req.user!;
    const isSelf = actor.id === target.id;
    const isSameCompanyManager =
      (actor.role === "manager" || actor.role === "company_admin") &&
      sameCompanyId(companyId, target.company_id);
    if (!isSelf && !isSameCompanyManager) {
      res.status(403).json({ error: "You are not allowed to do that" });
      return;
    }

    const balances = await listBalances(target.id, companyId);
    res.json({ balances });
  },
);

type QueueRequestRow = {
  id: number;
  company_id: number;
  employee_user_id: number;
  leave_type_id: number;
  start_date: string;
  end_date: string;
  working_days_count: number;
  status: string;
  submitted_at: Date;
  supporting_file_name: string | null;
  document_deferred: boolean;
  submitted_by_user_id: number | null;
  reviewer_user_id: number | null;
  staff_reviewer: "manager" | "company_admin";
  manager_reviewer?: "manager" | "company_admin";
  escalation_user_ids: number[];
  employee_email: string;
  employee_name: string;
  employee_role: string;
  leave_type: string;
  requires_document_after_days: number | null;
  medical_document_after_working_days: number;
  department_manager_id: number | null;
  current_approval_step_kind: "manager" | "hr" | null;
  current_approval_step_number: number | null;
  current_approval_step_assignee_user_id: number | null;
  current_approval_step_assignee_name: string | null;
  hr_step_min_days: number;
  hr_step_unpaid: boolean;
  escalate_after_days: number;
};

const QUEUE_REQUEST_SQL = `SELECT
       lr.id,
       lr.company_id,
       lr.employee_user_id,
       lr.leave_type_id,
       lr.start_date::TEXT AS start_date,
       lr.end_date::TEXT AS end_date,
       lr.working_days_count,
       lr.status,
       lr.submitted_at,
       lr.supporting_file_name,
       lr.document_deferred,
       lr.submitted_by_user_id,
       lr.reviewer_user_id,
       COALESCE(rules.staff_reviewer, 'manager') AS staff_reviewer,
       COALESCE(rules.manager_reviewer, 'company_admin') AS manager_reviewer,
       ARRAY(
         SELECT assignee.user_id
         FROM leave_request_assignees AS assignee
         WHERE assignee.leave_request_id = lr.id
           AND assignee.assignment_type = 'escalation'
       ) AS escalation_user_ids,
       employee.email AS employee_email,
       COALESCE(employee.display_name, employee.email) AS employee_name,
       employee.role AS employee_role,
       leave_types.name AS leave_type,
       leave_types.requires_document_after_days,
       COALESCE(rules.medical_document_after_working_days, 2) AS medical_document_after_working_days,
       COALESCE(rules.hr_step_min_days, 8) AS hr_step_min_days,
       COALESCE(rules.hr_step_unpaid, true) AS hr_step_unpaid,
       COALESCE(rules.escalate_after_days, 0) AS escalate_after_days,
       current_step.step_kind AS current_approval_step_kind,
       current_step.step_number AS current_approval_step_number,
       current_step.assignee_user_id AS current_approval_step_assignee_user_id,
       COALESCE(current_assignee.display_name, current_assignee.email)
         AS current_approval_step_assignee_name,
       department.manager_id AS department_manager_id
     FROM leave_requests AS lr
     JOIN users AS employee
       ON employee.id = lr.employee_user_id
     JOIN leave_types
       ON leave_types.id = lr.leave_type_id
      AND leave_types.company_id = lr.company_id
     LEFT JOIN company_leave_rules AS rules
       ON rules.company_id = lr.company_id
     LEFT JOIN departments AS department
       ON department.id = employee.department_id
      AND department.company_id = lr.company_id
     LEFT JOIN LATERAL (
       SELECT step.step_number, step.step_kind, step.assignee_user_id
       FROM leave_approval_steps AS step
       WHERE step.leave_request_id = lr.id
         AND step.status IN ('pending', 'waiting')
       ORDER BY step.step_number
       LIMIT 1
     ) AS current_step ON TRUE
     LEFT JOIN users AS current_assignee
       ON current_assignee.id = current_step.assignee_user_id
      AND current_assignee.company_id = lr.company_id`;

function toQueueItem(row: QueueRequestRow) {
  const threshold = documentThresholdForType(
    row.leave_type,
    row.requires_document_after_days,
    row.medical_document_after_working_days,
  );
  return {
    id: String(row.id),
    employeeName: row.employee_name,
    startDate: row.start_date,
    endDate: row.end_date,
    workingDays: Number(row.working_days_count),
    leaveType: row.leave_type,
    status: row.status,
    submittedAt: row.submitted_at ?? null,
    supportingFileName: row.supporting_file_name ?? null,
    documentDeferred: Boolean(row.document_deferred),
    documentRequired: documentIsRequired(
      threshold,
      Number(row.working_days_count),
    ),
  };
}

async function canReviewRequest(
  actor: AuthedUser,
  row: QueueRequestRow,
  executor: Queryable = pool,
): Promise<boolean> {
  const delegatedManagerIds = await getDelegatedManagerIds(actor, row, executor);
  return canReviewLeaveRequest(actor, {
    ...row,
    delegated_manager_user_ids: delegatedManagerIds,
  });
}

async function getDelegatedManagerIds(
  actor: AuthedUser,
  row: QueueRequestRow,
  executor: Queryable,
): Promise<number[]> {
  return actor.role === "manager" &&
    row.current_approval_step_kind === "manager" &&
    row.current_approval_step_assignee_user_id !== null
    ? (
        await executor.query<{ manager_user_id: number }>(
          `SELECT manager_user_id
           FROM approver_delegations
           WHERE company_id = $1
             AND delegate_user_id = $2
             AND manager_user_id = $3
             AND $4::date BETWEEN starts_on AND ends_on`,
          [
            row.company_id,
            actor.id,
            row.current_approval_step_assignee_user_id,
            todayInSast(),
          ],
        )
      ).rows.map((delegation) => delegation.manager_user_id)
    : [];
}

type ReviewContext = {
  balance: {
    hasBalance: boolean;
    availableBefore: number | null;
    availableAfter: number | null;
  };
  alsoOff: Array<{
    employeeName: string;
    startDate: string;
    endDate: string;
    status: string;
  }>;
};

async function countDepartmentClashes(
  row: QueueRequestRow,
  executor: Queryable = pool,
): Promise<number> {
  const result = await executor.query<{ count: string }>(
    `SELECT COUNT(*)::INT AS count
     FROM leave_requests AS current_request
     JOIN users AS requester
       ON requester.id = current_request.employee_user_id
      AND requester.company_id = current_request.company_id
     JOIN leave_requests AS other_request
       ON other_request.company_id = current_request.company_id
      AND other_request.employee_user_id <> current_request.employee_user_id
      AND other_request.status IN ('pending', 'pending_hr', 'approved')
      AND other_request.start_date <= current_request.end_date
      AND other_request.end_date >= current_request.start_date
     JOIN users AS employee
       ON employee.id = other_request.employee_user_id
      AND employee.company_id = other_request.company_id
      AND employee.department_id = requester.department_id
     WHERE current_request.id = $1
       AND requester.department_id IS NOT NULL`,
    [row.id],
  );

  return Number(result.rows[0]?.count ?? 0);
}

async function loadReviewContext(
  row: QueueRequestRow,
): Promise<ReviewContext> {
  const balance = await getBalance(
    row.employee_user_id,
    row.company_id,
    row.leave_type_id,
    pool,
    row.id,
  );
  if (!balance) {
    throw new Error(`Could not load balance for leave request ${row.id}`);
  }

  const alsoOff = await pool.query<{
    employee_name: string;
    start_date: string;
    end_date: string;
    status: string;
  }>(
    `SELECT
       COALESCE(employee.display_name, employee.email) AS employee_name,
       GREATEST(other_request.start_date, current_request.start_date)::TEXT AS start_date,
       LEAST(other_request.end_date, current_request.end_date)::TEXT AS end_date,
       other_request.status
     FROM leave_requests AS current_request
     JOIN users AS requester
       ON requester.id = current_request.employee_user_id
      AND requester.company_id = current_request.company_id
     JOIN leave_requests AS other_request
       ON other_request.company_id = current_request.company_id
      AND other_request.employee_user_id <> current_request.employee_user_id
      AND other_request.status IN ('pending', 'pending_hr', 'approved')
      AND other_request.start_date <= current_request.end_date
      AND other_request.end_date >= current_request.start_date
     JOIN users AS employee
       ON employee.id = other_request.employee_user_id
      AND employee.company_id = other_request.company_id
      AND employee.department_id = requester.department_id
     WHERE current_request.id = $1
       AND requester.department_id IS NOT NULL
     ORDER BY other_request.start_date, other_request.end_date, employee_name`,
    [row.id],
  );

  const availableBefore = balance.hasBalance ? balance.available : null;
  const availableAfter =
    availableBefore === null
      ? null
      : Number(formatBalanceDays(availableBefore - Number(row.working_days_count)));

  return {
    balance: {
      hasBalance: balance.hasBalance,
      availableBefore,
      availableAfter,
    },
    alsoOff: alsoOff.rows.map((item) => ({
      employeeName: item.employee_name,
      startDate: item.start_date,
      endDate: item.end_date,
      status: item.status,
    })),
  };
}

async function loadQueueRequest(
  id: number,
  executor: Queryable = pool,
  lock = false,
): Promise<QueueRequestRow | null> {
  const result = await executor.query<QueueRequestRow>(
    `${QUEUE_REQUEST_SQL}
     WHERE lr.id = $1
     LIMIT 1${lock ? " FOR UPDATE OF lr" : ""}`,
    [id],
  );
  return result.rows[0] ?? null;
}

async function notifyDocumentReviewer(input: {
  companyId: number;
  employeeUserId: number;
  employeeName: string;
  requestId: number;
  leaveTypeName: string;
  startDate: string;
  endDate: string;
  workingDaysCount: number;
}): Promise<void> {
  const reviewer = await findDocumentNotifyReviewer(
    input.companyId,
    input.employeeUserId,
    pool,
  );
  if (!reviewer) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await enqueueNotification(client, {
      companyId: input.companyId,
      userId: reviewer.id,
      leaveRequestId: input.requestId,
      category: "request",
      title: "Supporting document uploaded",
      body: `${input.employeeName} uploaded a supporting document.`,
      linkPath: `/team/queue/${input.requestId}`,
      email: reviewer.email,
      template: "leave-submitted",
      payload: {
        text: `${input.employeeName} uploaded a supporting document.`,
        html: `<p>${input.employeeName} uploaded a supporting document.</p>`,
      },
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Reviewer document notification failed", {
      requestId: input.requestId,
      message: error instanceof Error ? error.message : "Unknown error",
    });
  } finally {
    client.release();
  }
}

async function notifyRequester(row: QueueRequestRow, status: "approved" | "rejected", decisionReason: string | null) {
  const mail = leaveDecision({
    requestId: row.id,
    requesterName: row.employee_name,
    status,
    leaveTypeName: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
    workingDaysCount: Number(row.working_days_count),
    decisionReason,
    actionUrl: new URL(`/leave/${row.id}`, appOrigin()).toString(),
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await enqueueNotification(client, {
      companyId: row.company_id,
      userId: row.employee_user_id,
      leaveRequestId: row.id,
      category: "decision",
      title: status === "approved" ? "Leave approved" : "Leave rejected",
      body: `Your ${row.leave_type} leave request was ${status}.${decisionReason ? ` ${decisionReason}` : ""}`,
      linkPath: `/leave/${row.id}`,
      email: row.employee_email,
      template: "leave-decision",
      subject: mail.subject,
      payload: { text: mail.text, html: mail.html },
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Requester notification failed for leave request", {
      requestId: row.id,
      status,
      message: error instanceof Error ? error.message : "Unknown error",
    });
  } finally {
    client.release();
  }
}

teamRouter.get(
  "/queue",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const actor = req.user!;
    const requestedTab = req.query.tab;
    if (
      requestedTab !== undefined &&
      requestedTab !== "waiting" &&
      requestedTab !== "awaiting_hr"
    ) {
      res.status(400).json({ error: "Invalid approvals queue tab" });
      return;
    }
    const tab = requestedTab === "awaiting_hr" ? "awaiting_hr" : "waiting";
    const today = todayInSast();
    const result = await pool.query<QueueRequestRow>(
      `${QUEUE_REQUEST_SQL}
       WHERE lr.company_id = $1
         AND lr.status = CASE
           WHEN $4 = 'awaiting_hr' THEN 'pending_hr'
           ELSE 'pending'
         END
         AND lr.employee_user_id <> $2
         AND (
           ($3 = 'company_admin' AND $4 IN ('waiting', 'awaiting_hr'))
           OR (
             $3 = 'manager'
             AND $4 = 'waiting'
             AND lr.status = 'pending'
             AND (
               (current_step.step_kind = 'manager'
                 AND (
                   current_step.assignee_user_id = $2
                   OR EXISTS (
                     SELECT 1
                     FROM approver_delegations AS delegation
                     WHERE delegation.company_id = lr.company_id
                       AND delegation.manager_user_id =
                           current_step.assignee_user_id
                       AND delegation.delegate_user_id = $2
                       AND $5::date BETWEEN delegation.starts_on
                                        AND delegation.ends_on
                   )
                 )
               )
               OR (current_step.step_kind IS NULL
                 AND employee.role = 'staff'
                 AND COALESCE(rules.staff_reviewer, 'manager') = 'manager'
                 AND (lr.reviewer_user_id = $2 OR department.manager_id = $2))
               OR (current_step.step_kind IS NULL
                 AND employee.role = 'manager'
                 AND COALESCE(rules.manager_reviewer, 'company_admin') = 'manager'
                 AND lr.reviewer_user_id = $2)
               OR EXISTS (
                 SELECT 1
                 FROM leave_request_assignees AS assignee
                 WHERE assignee.leave_request_id = lr.id
                   AND assignee.user_id = $2
                   AND assignee.assignment_type = 'escalation'
                   AND (current_step.step_kind IS NULL
                        OR current_step.step_kind = 'manager')
               )
             )
           )
         )
       ORDER BY lr.submitted_at, lr.id`,
      [companyId, actor.id, actor.role, tab, today],
    );

    const calendar = await getCompanyWorkingCalendar(companyId);
    const queue = await Promise.all(
      result.rows.map(async (row) => {
        const balance = await getBalance(
          row.employee_user_id,
          row.company_id,
          row.leave_type_id,
          pool,
          row.id,
        );
        const balanceAfter = balance?.hasBalance && balance.available !== null
          ? Number(formatBalanceDays(balance.available - Number(row.working_days_count)))
          : null;
        const clashCount = await countDepartmentClashes(row, pool);
        const warnings = await loadLeavePolicyWarnings(pool, {
          companyId: row.company_id,
          userId: row.employee_user_id,
          leaveTypeId: row.leave_type_id,
          startDate: row.start_date,
          endDate: row.end_date,
          excludeRequestId: row.id,
        });
        const waitingWorkingDays = countWorkingDaysAfter(
          calendar.flags,
          calendar.holidays,
          dateInSast(row.submitted_at),
          today,
        );
        const sickPatternCount =
          row.leave_type.toLocaleLowerCase() === "sick"
            ? await getSickPatternCount(
                pool,
                row.company_id,
                row.employee_user_id,
                today,
              )
            : 0;

        return {
          ...toQueueItem(row),
          balanceAfter,
          clashCount,
          warnings,
          sickPatternCount,
          sickPatternAlert: isSickPattern(sickPatternCount),
          waitingWorkingDays,
          escalationDue:
            row.escalate_after_days > 0 &&
            row.escalation_user_ids.length === 0 &&
            waitingWorkingDays >= row.escalate_after_days,
        };
      }),
    );

    res.json(queue);
  },
);

leaveRouter.get(
  "/:id",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const request = await loadQueueRequest(id);
    if (!request || request.company_id !== companyId) {
      res.status(404).json({ error: "Leave request not found" });
      return;
    }
    const isOwner = request.employee_user_id === req.user!.id;
    const canReview = await canReviewRequest(req.user!, request);
    if (!isOwner && !canReview) {
      res.status(403).json({ error: "You are not allowed to do that" });
      return;
    }

    const detailResult = await pool.query<MyLeaveRow>(
      `${MY_LEAVE_SQL}
       WHERE lr.id = $1
       LIMIT 1`,
      [id],
    );
    const detail = detailResult.rows[0];
    if (!detail) {
      res.status(404).json({ error: "Leave request not found" });
      return;
    }
    const storedEvents = await listLeaveRequestEvents(pool, companyId, id);
    const reviewContext =
      !isOwner && canReview ? await loadReviewContext(request) : null;
    const fallbackEvents = reviewContext
      ? buildLeaveReviewEvents({
          ...detail,
          reviewer_name: detail.reviewer_name ?? null,
        }).map((event) => ({
          type: event.type,
          before: null,
          after: null,
          balanceDelta: null,
          createdAt: event.at,
          at: event.at,
          actorUserId: null,
          actorName: event.actorName,
          reason: event.reason,
        }))
      : [];
    const events = (storedEvents.length > 0 ? storedEvents : fallbackEvents).map(
      (event) => {
        const onBehalfOf = event.after?.onBehalfOfName;
        return typeof onBehalfOf === "string"
          ? {
              ...event,
              actorName: `${event.actorName} on behalf of ${onBehalfOf}`,
            }
          : event;
      },
    );
    const approvalSteps = await loadApprovalSteps(companyId, id);
    const hasStarted = leaveHasStartedInSast(request.start_date);
    const canWithdraw =
      isOwner &&
      (request.status === "pending" || request.status === "pending_hr") &&
      !hasStarted;
    const canCancel =
      isOwner && request.status === "approved" && !hasStarted;
    const cancellationBalance = canCancel
      ? await getBalance(
          request.employee_user_id,
          request.company_id,
          request.leave_type_id,
          pool,
        )
      : null;
    const warnings = await loadLeavePolicyWarnings(pool, {
      companyId,
      userId: request.employee_user_id,
      leaveTypeId: request.leave_type_id,
      startDate: request.start_date,
      endDate: request.end_date,
      excludeRequestId: request.id,
    });
    const sickPatternCount =
      request.leave_type.toLocaleLowerCase() === "sick"
        ? await getSickPatternCount(
            pool,
            companyId,
            request.employee_user_id,
            todayInSast(),
          )
        : 0;
    res.json({
      ...toQueueItem(request),
      ...toMyLeaveItem(detail),
      events,
      approvalSteps,
      warnings,
      sickPatternCount,
      sickPatternAlert: isSickPattern(sickPatternCount),
      isOwner,
      hasStarted,
      canWithdraw,
      canCancel,
      cancelBalance: cancellationBalance
        ? {
            hasBalance: cancellationBalance.hasBalance,
            before: cancellationBalance.available,
            after:
              cancellationBalance.available === null
                ? null
                : Number(
                    formatBalanceDays(
                      cancellationBalance.available +
                        Number(request.working_days_count),
                    ),
                  ),
          }
        : null,
      ...(reviewContext
        ? {
            reviewContext,
            balance: {
              available: reviewContext.balance.availableBefore,
              afterApproval: reviewContext.balance.availableAfter,
            },
            teamOverlaps: reviewContext.alsoOff,
            teamOverlap: reviewContext.alsoOff,
          }
        : {}),
    });
  },
);


leaveRouter.post(
  "/:id/file",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  parseLeaveUpload,
  async (req, res) => {
    const uploadedFile = req.file;
    try {
      const companyId = requireCompanyId(req.user, res);
      if (companyId === null) return;

      const id = parsePositiveInteger(req.params.id);
      if (!id) {
        throw new LeaveRequestError("Invalid leave request id");
      }
      if (!uploadedFile) {
        throw new LeaveRequestError("A supporting file is required");
      }

      const client = await pool.connect();
      let updated: MyLeaveRow;
      let wasDeferred = false;
      try {
        await client.query("BEGIN");
        const result = await client.query<MyLeaveRow>(
          `${MY_LEAVE_SQL}
           WHERE lr.id = $1
           LIMIT 1
           FOR UPDATE OF lr`,
          [id],
        );
        const request = result.rows[0];
        if (!request || request.company_id !== companyId) {
          throw new LeaveRequestError("Leave request not found", 404);
        }
        const isOwner = request.employee_user_id === req.user!.id;
        const isSubmitter = request.submitted_by_user_id === req.user!.id;
        if (!isOwner && !isSubmitter) {
          throw new LeaveRequestError("You are not allowed to do that", 403);
        }
        if (request.status !== "pending") {
          throw new LeaveRequestError(
            "Only pending requests can receive a supporting file",
          );
        }

        wasDeferred = Boolean(request.document_deferred);
        await saveSupportingDocument(client, request.id, uploadedFile);
        await client.query(
          `UPDATE leave_requests
           SET supporting_file_name = $2,
               supporting_file_key = 'db',
               document_deferred = false
           WHERE id = $1
             AND status = 'pending'`,
          [request.id, uploadedFile.originalname],
        );

        const updatedResult = await client.query<MyLeaveRow>(
          `${MY_LEAVE_SQL}
           WHERE lr.id = $1
           LIMIT 1`,
          [id],
        );
        const row = updatedResult.rows[0];
        if (!row) {
          throw new LeaveRequestError("Leave request not found", 404);
        }
        updated = row;

        await recordEvent(client, {
          companyId,
          leaveRequestId: id,
          actorUserId: req.user!.id,
          type: "edit",
          before: { documentDeferred: wasDeferred },
          after: { supportingFileName: uploadedFile.originalname },
        });

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      if (wasDeferred) {
        await notifyDocumentReviewer({
          companyId,
          employeeUserId: updated.employee_user_id,
          employeeName: updated.employee_name,
          requestId: updated.id,
          leaveTypeName: updated.leave_type,
          startDate: updated.start_date,
          endDate: updated.end_date,
          workingDaysCount: Number(updated.working_days_count),
        });
      }

      res.json(toMyLeaveItem(updated));
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    }
  },
);

leaveRouter.get(
  "/:id/file",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const request = await loadQueueRequest(id);
    if (!request || request.company_id !== companyId) {
      res.status(404).json({ error: "Leave request not found" });
      return;
    }
    if (!(await canDownloadSupportingFile(req.user!, request))) {
      res.status(403).json({ error: "You are not allowed to do that" });
      return;
    }

    const stored = await loadSupportingDocument(pool, id);
    let filename = stored?.filename;
    let mime = stored?.mime ?? "application/octet-stream";
    let body: Buffer | null = stored?.file ?? null;

    if (!body) {
      const detail = await pool.query<MyLeaveRow>(
        `${MY_LEAVE_SQL}
         WHERE lr.id = $1
         LIMIT 1`,
        [id],
      );
      const row = detail.rows[0];
      if (row?.supporting_file_key && row.supporting_file_key !== "db") {
        try {
          body = await readFile(
            resolve(uploadsDirectory, basename(row.supporting_file_key)),
          );
          filename = row.supporting_file_name ?? "supporting-file";
        } catch {
          body = null;
        }
      } else {
        filename = row?.supporting_file_name ?? filename;
      }
    }

    if (!body || !filename) {
      res.status(404).json({ error: "No supporting file on this request" });
      return;
    }

    await pool.query(
      `INSERT INTO leave_document_access (
         company_id, leave_request_id, user_id
       )
       VALUES ($1, $2, $3)`,
      [companyId, id, req.user!.id],
    );

    await recordEvent(pool, {
      companyId,
      leaveRequestId: id,
      actorUserId: req.user!.id,
      type: "document_view",
    });

    res.setHeader("Content-Type", mime);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiDownloadName(filename)}"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.send(body);
  },
);

leaveRouter.get(
  "/:id/file/access",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const request = await loadQueueRequest(id);
    if (!request || request.company_id !== companyId) {
      res.status(404).json({ error: "Leave request not found" });
      return;
    }

    const result = await pool.query<{
      user_id: number;
      accessed_at: Date;
    }>(
      `SELECT user_id, accessed_at
       FROM leave_document_access
       WHERE company_id = $1
         AND leave_request_id = $2
       ORDER BY accessed_at DESC, id DESC`,
      [companyId, id],
    );
    res.json({
      access: result.rows.map((row) => ({
        userId: row.user_id,
        accessedAt: row.accessed_at,
      })),
    });
  },
);

leaveRouter.post(
  "/:id/cancel",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const body: unknown = req.body;
    if (
      body !== undefined &&
      (typeof body !== "object" || body === null || Array.isArray(body))
    ) {
      res.status(400).json({ error: "Invalid cancellation reason" });
      return;
    }
    const reasonValue =
      typeof body === "object" && body !== null && "reason" in body
        ? body.reason
        : undefined;
    if (reasonValue !== undefined && typeof reasonValue !== "string") {
      res.status(400).json({ error: "Cancellation reason must be text" });
      return;
    }
    const cancelReason =
      typeof reasonValue === "string" ? reasonValue.trim() || null : null;
    if (cancelReason && cancelReason.length > 500) {
      res.status(400).json({
        error: "Cancellation reason must be 500 characters or fewer",
      });
      return;
    }

    const client = await pool.connect();
    let cancelled: MyLeaveRow;
    let cancelledWasApproved = false;
    let balanceDelta: number | null = null;
    try {
      await client.query("BEGIN");
      const result = await client.query<MyLeaveRow>(
        `${MY_LEAVE_SQL}
         WHERE lr.id = $1
         LIMIT 1
         FOR UPDATE OF lr`,
        [id],
      );
      const request = result.rows[0];
      if (
        !request ||
        request.company_id !== companyId ||
        request.employee_user_id !== req.user!.id
      ) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      if (leaveHasStartedInSast(request.start_date)) {
        throw new LeaveRequestError("Leave has already started");
      }
      if (
        request.status !== "pending" &&
        request.status !== "pending_hr" &&
        request.status !== "approved"
      ) {
        throw new LeaveRequestError(
          "Only pending or approved future leave can be cancelled",
        );
      }

      const workingDaysCount = Number(request.working_days_count);
      cancelledWasApproved = request.status === "approved";
      if (request.status === "approved") {
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
          companyId,
          request.employee_user_id,
        ]);
        const restored = await restoreApprovedLeaveBalance(
          request.employee_user_id,
          companyId,
          request.leave_type_id,
          workingDaysCount,
          client,
          request.start_date,
        );
        if (!restored) {
          throw new LeaveRequestError(
            "Could not restore the leave balance for this request",
          );
        }
        if (restored === "restored") balanceDelta = workingDaysCount;
      }

      const update = await client.query(
        `UPDATE leave_requests
         SET status = 'cancelled',
             cancelled_at = NOW(),
             cancelled_by_user_id = $2,
             cancel_reason = $3
         WHERE id = $1
           AND employee_user_id = $2
           AND status = $4`,
        [id, req.user!.id, cancelReason, request.status],
      );
      if (update.rowCount !== 1) {
        throw new LeaveRequestError(
          "This leave request can no longer be cancelled",
        );
      }
      await client.query(
        `UPDATE leave_approval_steps
         SET status = 'skipped'
         WHERE company_id = $1
           AND leave_request_id = $2
           AND status IN ('pending', 'waiting')`,
        [companyId, id],
      );

      const cancelledResult = await client.query<MyLeaveRow>(
        `${MY_LEAVE_SQL}
         WHERE lr.id = $1
         LIMIT 1`,
        [id],
      );
      const cancelledRow = cancelledResult.rows[0];
      if (!cancelledRow) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      cancelled = cancelledRow;

      await recordEvent(client, {
        companyId,
        leaveRequestId: id,
        actorUserId: req.user!.id,
        type:
          request.status === "approved" ? "cancel" : "withdraw",
        before: { status: request.status },
        after: { status: "cancelled", reason: cancelReason },
        balanceDelta,
      });

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    } finally {
      client.release();
    }

    if (cancelled.reviewer_email && cancelled.reviewer_name) {
      if (cancelled.reviewer_user_id) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await enqueueNotification(client, {
            companyId: cancelled.company_id,
            userId: cancelled.reviewer_user_id,
            leaveRequestId: cancelled.id,
            category: "request",
            title: "Leave request cancelled",
            body: `${cancelled.employee_name} cancelled ${cancelled.leave_type} leave.`,
            linkPath: `/team/queue/${cancelled.id}`,
            email: cancelled.reviewer_email,
            template: "leave-cancelled",
            payload: {
              text: `${cancelled.employee_name} cancelled ${cancelled.leave_type} leave.`,
              html: `<p>${cancelled.employee_name} cancelled ${cancelled.leave_type} leave.</p>`,
            },
          });
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          console.error("Reviewer cancellation notification failed", {
            requestId: cancelled.id,
            message: error instanceof Error ? error.message : "Unknown error",
          });
        } finally {
          client.release();
        }
      }
    }

    res.json(toMyLeaveItem(cancelled));
  },
);

leaveRouter.post(
  "/:id/approve",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const client = await pool.connect();
    let decided: QueueRequestRow;
    let nextReviewer: { id: number; email: string; name: string } | null = null;
    let sentToHr = false;
    let onBehalfOfName: string | null = null;
    try {
      await client.query("BEGIN");
      const request = await loadQueueRequest(id, client, true);
      if (!request) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      if (request.company_id !== companyId || request.employee_user_id === req.user!.id) {
        throw new LeaveRequestError("You are not allowed to do that", 403);
      }
      if (!(await canReviewRequest(req.user!, request, client))) {
        throw new LeaveRequestError("You are not allowed to do that", 403);
      }
      if (request.status !== "pending" && request.status !== "pending_hr") {
        throw new LeaveRequestError("Only requests awaiting review can be approved");
      }
      const threshold = documentThresholdForType(
        request.leave_type,
        request.requires_document_after_days,
        request.medical_document_after_working_days,
      );
      const hasSupportingFile =
        Boolean(request.supporting_file_name) ||
        (await hasStoredSupportingFile(client, request.id));
      if (
        request.document_deferred ||
        (documentIsRequired(threshold, Number(request.working_days_count)) &&
          !hasSupportingFile)
      ) {
        throw new LeaveRequestError(
          "A supporting medical document is required before this request can be approved",
        );
      }

      const needsHrReview =
        request.status === "pending" &&
        request.current_approval_step_kind === "manager" &&
        requiresHrReview({
          leaveType: request.leave_type,
          workingDays: Number(request.working_days_count),
          hrStepMinDays: Number(request.hr_step_min_days),
          hrStepUnpaid: request.hr_step_unpaid,
          hasSupportingDocument: hasSupportingFile,
        });
      if (needsHrReview) {
        nextReviewer = await findHrReviewer(
          companyId,
          request.employee_user_id,
          request.current_approval_step_assignee_user_id ?? req.user!.id,
          req.user!.id,
          client,
        );
        if (!nextReviewer) {
          throw new LeaveRequestError(
            "A second active HR reviewer is required for this request",
            409,
          );
        }
      }

      const delegatedManagerIds = await getDelegatedManagerIds(
        req.user!,
        request,
        client,
      );
      if (
        req.user!.role === "manager" &&
        request.current_approval_step_assignee_user_id !== null &&
        delegatedManagerIds.includes(
          request.current_approval_step_assignee_user_id,
        )
      ) {
        onBehalfOfName = request.current_approval_step_assignee_name;
      }

      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
        companyId,
        request.employee_user_id,
      ]);

      if (request.current_approval_step_number !== null) {
        const stepUpdate = await client.query(
          `UPDATE leave_approval_steps
           SET status = 'approved',
               acted_by_user_id = $4,
               acted_on_behalf_of_user_id = $5,
               acted_at = NOW()
           WHERE company_id = $1
             AND leave_request_id = $2
             AND step_number = $3
             AND status IN ('pending', 'waiting')`,
          [
            companyId,
            request.id,
            request.current_approval_step_number,
            req.user!.id,
            onBehalfOfName ? request.current_approval_step_assignee_user_id : null,
          ],
        );
        if (stepUpdate.rowCount !== 1) {
          throw new LeaveRequestError("This approval step has already been decided");
        }
      }

      if (needsHrReview && nextReviewer) {
        await client.query(
          `INSERT INTO leave_approval_steps (
             company_id,
             leave_request_id,
             step_number,
             step_kind,
             status,
             assignee_user_id
           )
           VALUES ($1, $2, 2, 'hr', 'pending', $3)`,
          [companyId, request.id, nextReviewer.id],
        );
        const update = await client.query(
          `UPDATE leave_requests
           SET status = 'pending_hr',
               reviewer_user_id = $2,
               reviewed_at = NULL,
               decision_reason = NULL
           WHERE id = $1
             AND company_id = $3
             AND status = 'pending'`,
          [request.id, nextReviewer.id, companyId],
        );
        if (update.rowCount !== 1) {
          throw new LeaveRequestError("This request is no longer awaiting review");
        }
        sentToHr = true;
      } else {
        const applied = await applyApprovedLeaveToBalance(
          request.employee_user_id,
          companyId,
          request.leave_type_id,
          Number(request.working_days_count),
          client,
          request.start_date,
        );
        if (!applied) {
          throw new LeaveRequestError(
            "Remaining balance is no longer enough for this request",
          );
        }
        const update = await client.query(
          `UPDATE leave_requests
           SET status = 'approved',
               reviewer_user_id = $2,
               reviewed_at = NOW(),
               decision_reason = NULL
           WHERE id = $1
             AND company_id = $3
             AND status IN ('pending', 'pending_hr')`,
          [request.id, req.user!.id, companyId],
        );
        if (update.rowCount !== 1) {
          throw new LeaveRequestError("This request is no longer awaiting review");
        }
      }

      const updated = await loadQueueRequest(request.id, client);
      if (!updated) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      decided = updated;

      await recordEvent(client, {
        companyId,
        leaveRequestId: request.id,
        actorUserId: req.user!.id,
        type: "approve",
        before: { status: request.status },
        after: {
          status: sentToHr ? "pending_hr" : "approved",
          ...(onBehalfOfName ? { onBehalfOfName } : {}),
        },
        balanceDelta: sentToHr ? null : -Number(request.working_days_count),
      });

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    } finally {
      client.release();
    }

    if (sentToHr && nextReviewer) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await enqueueNotification(client, {
          companyId: decided.company_id,
          userId: nextReviewer.id,
          leaveRequestId: decided.id,
          category: "request",
          title: "Leave request needs HR review",
          body: `${decided.employee_name} submitted ${decided.leave_type} leave for HR review.`,
          linkPath: `/team/queue/${decided.id}`,
          email: nextReviewer.email,
          template: "leave-submitted",
          payload: {
            text: `${decided.employee_name} submitted ${decided.leave_type} leave for HR review.`,
            html: `<p>${decided.employee_name} submitted ${decided.leave_type} leave for HR review.</p>`,
          },
        });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        console.error("HR reviewer notification failed for leave request", {
          requestId: decided.id,
          message: error instanceof Error ? error.message : "Unknown error",
        });
      } finally {
        client.release();
      }
    } else {
      await notifyRequester(decided, "approved", null);
    }

    res.json(toQueueItem(decided));
  },
);

leaveRouter.post(
  "/:id/reject",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const id = parsePositiveInteger(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid leave request id" });
      return;
    }

    const reasonValue = isRecord(req.body) ? req.body.decisionReason : undefined;
    const decisionReason =
      typeof reasonValue === "string" ? reasonValue.trim() : "";
    if (!decisionReason) {
      res.status(400).json({ error: "A rejection reason is required" });
      return;
    }

    const client = await pool.connect();
    let decided: QueueRequestRow;
    try {
      await client.query("BEGIN");
      const request = await loadQueueRequest(id, client, true);
      if (!request) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      if (request.company_id !== companyId || request.employee_user_id === req.user!.id) {
        throw new LeaveRequestError("You are not allowed to do that", 403);
      }
      if (!(await canReviewRequest(req.user!, request, client))) {
        throw new LeaveRequestError("You are not allowed to do that", 403);
      }
      if (request.status !== "pending" && request.status !== "pending_hr") {
        throw new LeaveRequestError("Only requests awaiting review can be rejected");
      }

      const delegatedManagerIds = await getDelegatedManagerIds(
        req.user!,
        request,
        client,
      );
      const onBehalfOfName =
        req.user!.role === "manager" &&
        request.current_approval_step_assignee_user_id !== null &&
        delegatedManagerIds.includes(
          request.current_approval_step_assignee_user_id,
        )
          ? request.current_approval_step_assignee_name
          : null;
      if (request.current_approval_step_number !== null) {
        await client.query(
          `UPDATE leave_approval_steps
           SET status = 'skipped',
               acted_by_user_id = $4,
               acted_on_behalf_of_user_id = $5,
               acted_at = NOW()
           WHERE company_id = $1
             AND leave_request_id = $2
             AND step_number = $3
             AND status IN ('pending', 'waiting')`,
          [
            companyId,
            request.id,
            request.current_approval_step_number,
            req.user!.id,
            onBehalfOfName ? request.current_approval_step_assignee_user_id : null,
          ],
        );
      }
      const update = await client.query(
        `UPDATE leave_requests
         SET status = 'rejected',
             reviewer_user_id = $2,
             reviewed_at = NOW(),
             decision_reason = $3
         WHERE id = $1
           AND company_id = $4
           AND status IN ('pending', 'pending_hr')`,
        [request.id, req.user!.id, decisionReason, companyId],
      );
      if (update.rowCount !== 1) {
        throw new LeaveRequestError("This request is no longer awaiting review");
      }

      const updated = await loadQueueRequest(request.id, client);
      if (!updated) {
        throw new LeaveRequestError("Leave request not found", 404);
      }
      decided = updated;

     await recordEvent(client, {
        companyId,
        leaveRequestId: request.id,
        actorUserId: req.user!.id,
        type: "decline",
        before: { status: request.status },
        after: {
          status: "rejected",
          decisionReason,
          ...(onBehalfOfName ? { onBehalfOfName } : {}),
        },
      });

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({ error: error.message, ...error.body });
        return;
      }
      throw error;
    } finally {
      client.release();
    }

    try {
      await notifyRequester(decided, "rejected", decisionReason);
    } catch (error) {
      if (error instanceof LeaveRequestError) {
        res.status(error.status).json({
          error: error.message,
          leaveRequestId: decided.id,
        });
        return;
      }
      throw error;
    }

    res.json(toQueueItem(decided));
  },
);
