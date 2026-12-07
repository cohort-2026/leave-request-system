import { Router, type Request, type Response } from "express";
import { pool } from "../db.js";
import { ensureZaHolidaysForCompany } from "../leave/seedZaHolidays.js";
import {
  countWorkingDays,
  type DayHalf,
  type WorkingDayFlags,
} from "../leave/workingDays.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const reportsRouter = Router();

reportsRouter.use(requireAuth, requireRole("company_admin"));

type ExportKind = "summary" | "liability" | "payroll" | "balances";

type ApprovedLeaveRow = {
  id: number;
  employee_id: number;
  employee_number: string | null;
  employee_name: string;
  employee_email: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  start_half: DayHalf | null;
  end_half: DayHalf | null;
  daily_rate_zar: string | null;
};

type MonthlyLeaveRow = {
  requestId: number;
  employeeId: number;
  employeeNumber: string | null;
  employeeName: string;
  employeeEmail: string;
  leaveType: string;
  dailyRateZar: number | null;
  month: string;
  workingDays: number;
};

type LiabilityBalanceRow = {
  employee_id: number;
  available_days: number | string;
  daily_rate_zar: string | null;
};

type BalanceExportRow = {
  employee_number: string | null;
  employee_name: string;
  employee_email: string;
  leave_type: string;
  has_balance: boolean;
  entitled_days: string;
  taken_days: string;
  pending_days: string;
  available_days: string | null;
};

function roundDays(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function nextMonth(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export function splitLeaveByMonth(
  request: Pick<
    ApprovedLeaveRow,
    "start_date" | "end_date" | "start_half" | "end_half"
  >,
  workingDays: WorkingDayFlags,
  holidays: readonly string[],
): Array<{ month: string; workingDays: number }> {
  const [startYear, startMonth] = request.start_date.split("-").map(Number);
  const [endYear, endMonth] = request.end_date.split("-").map(Number);
  const segments: Array<{ month: string; workingDays: number }> = [];
  let year = startYear;
  let month = startMonth;

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const monthStart = isoDate(year, month, 1);
    const monthEnd = new Date(Date.UTC(year, month, 0))
      .toISOString()
      .slice(0, 10);
    const segmentStart = request.start_date > monthStart
      ? request.start_date
      : monthStart;
    const segmentEnd = request.end_date < monthEnd
      ? request.end_date
      : monthEnd;
    segments.push({
      month: `${year}-${String(month).padStart(2, "0")}`,
      workingDays: countWorkingDays(
        workingDays,
        holidays,
        segmentStart,
        segmentEnd,
        segmentStart === request.start_date
          ? request.start_half ?? "full"
          : "full",
        segmentEnd === request.end_date
          ? request.end_half ?? "full"
          : "full",
      ),
    });

    ({ year, month } = nextMonth(year, month));
  }

  return segments;
}

function toMonthlyLeaveRows(
  requests: ApprovedLeaveRow[],
  workingDays: WorkingDayFlags,
  holidays: readonly string[],
): MonthlyLeaveRow[] {
  return requests.flatMap((request) =>
    splitLeaveByMonth(request, workingDays, holidays).map((segment) => ({
      requestId: request.id,
      employeeId: request.employee_id,
      employeeNumber: request.employee_number,
      employeeName: request.employee_name,
      employeeEmail: request.employee_email,
      leaveType: request.leave_type,
      dailyRateZar:
        request.daily_rate_zar === null
          ? null
          : Number(request.daily_rate_zar),
      month: segment.month,
      workingDays: segment.workingDays,
    })),
  );
}

function isUnpaidLeave(leaveType: string): boolean {
  return leaveType.trim().toLowerCase() === "unpaid";
}

export function summarizeMonthlyLeave(rows: MonthlyLeaveRow[]) {
  const monthly = new Map<
    string,
    { month: string; approvedDays: number; unpaidDays: number }
  >();
  const byLeaveType = new Map<string, number>();
  const requestIds = new Set<number>();

  for (const row of rows) {
    const month = monthly.get(row.month) ?? {
      month: row.month,
      approvedDays: 0,
      unpaidDays: 0,
    };
    month.approvedDays += row.workingDays;
    if (isUnpaidLeave(row.leaveType)) {
      month.unpaidDays += row.workingDays;
    }
    monthly.set(row.month, month);
    byLeaveType.set(
      row.leaveType,
      (byLeaveType.get(row.leaveType) ?? 0) + row.workingDays,
    );
    requestIds.add(row.requestId);
  }

  const monthlyRows = [...monthly.values()]
    .sort((left, right) => left.month.localeCompare(right.month))
    .map((row) => ({
      ...row,
      approvedDays: roundDays(row.approvedDays),
      unpaidDays: roundDays(row.unpaidDays),
    }));
  const leaveTypeRows = [...byLeaveType.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([leaveType, days]) => ({
      leaveType,
      approvedDays: roundDays(days),
    }));

  return {
    approvedRequestCount: requestIds.size,
    approvedDays: roundDays(
      monthlyRows.reduce((total, row) => total + row.approvedDays, 0),
    ),
    unpaidDays: roundDays(
      monthlyRows.reduce((total, row) => total + row.unpaidDays, 0),
    ),
    byLeaveType: leaveTypeRows,
    byMonth: monthlyRows,
  };
}

export function buildPayrollRows(rows: MonthlyLeaveRow[]) {
  const monthlyPayroll = new Map<
    string,
    {
      employeeNumber: string | null;
      employeeName: string;
      employeeEmail: string;
      month: string;
      approvedLeaveDays: number;
      unpaidDays: number;
      dailyRateZar: number | null;
    }
  >();

  for (const row of rows) {
    const key = `${row.employeeId}:${row.month}`;
    const payrollRow = monthlyPayroll.get(key) ?? {
      employeeNumber: row.employeeNumber,
      employeeName: row.employeeName,
      employeeEmail: row.employeeEmail,
      month: row.month,
      approvedLeaveDays: 0,
      unpaidDays: 0,
      dailyRateZar: row.dailyRateZar,
    };
    payrollRow.approvedLeaveDays += row.workingDays;
    if (isUnpaidLeave(row.leaveType)) {
      payrollRow.unpaidDays += row.workingDays;
    }
    monthlyPayroll.set(key, payrollRow);
  }

  return [...monthlyPayroll.values()]
    .sort(
      (left, right) =>
        left.month.localeCompare(right.month) ||
        left.employeeName.localeCompare(right.employeeName),
    )
    .map((row) => ({
      ...row,
      approvedLeaveDays: roundDays(row.approvedLeaveDays),
      unpaidDays: roundDays(row.unpaidDays),
      unpaidDeductionZar:
        row.dailyRateZar === null
          ? null
          : roundMoney(row.dailyRateZar * row.unpaidDays),
    }));
}

export function calculateLiability(rows: LiabilityBalanceRow[]) {
  const employees = new Map<
    number,
    { availableDays: number; dailyRateZar: number | null }
  >();

  for (const row of rows) {
    const availableDays = Number(row.available_days);
    const previous = employees.get(row.employee_id);
    employees.set(row.employee_id, {
      availableDays: (previous?.availableDays ?? 0) + availableDays,
      dailyRateZar:
        previous?.dailyRateZar ??
        (row.daily_rate_zar === null ? null : Number(row.daily_rate_zar)),
    });
  }

  let annualLeaveDaysAvailable = 0;
  let totalLiabilityZar = 0;
  let employeesMissingDailyRate = 0;
  let employeesWithDailyRate = 0;

  for (const employee of employees.values()) {
    const availableDays = employee.availableDays;
    annualLeaveDaysAvailable += availableDays;
    if (employee.dailyRateZar === null) {
      if (availableDays > 0) employeesMissingDailyRate += 1;
      continue;
    }
    employeesWithDailyRate += 1;
    totalLiabilityZar += availableDays * employee.dailyRateZar;
  }

  return {
    annualLeaveDaysAvailable: roundDays(annualLeaveDaysAvailable),
    totalLiabilityZar:
      employees.size === 0 || employeesMissingDailyRate > 0
        ? null
        : roundMoney(totalLiabilityZar),
    employeeCount: employees.size,
    employeesWithDailyRate,
    employeesMissingDailyRate,
  };
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function csvDocument(
  headers: string[],
  rows: unknown[][],
): string {
  const content = [headers, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
  return `\uFEFF${content}\r\n`;
}

async function loadCompanyCalendar(companyId: number): Promise<{
  workingDays: WorkingDayFlags;
  holidays: string[];
}> {
  const calendarResult = await pool.query<WorkingDayFlags>(
    `SELECT
       monday_is_working AS "mondayIsWorking",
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
  const workingDays = calendarResult.rows[0];
  if (!workingDays) {
    throw new Error("Company working calendar was not found");
  }

  await ensureZaHolidaysForCompany(companyId);
  const holidaysResult = await pool.query<{ date: string }>(
    `SELECT holiday_date::TEXT AS date
     FROM public_holidays
     WHERE company_id = $1
     ORDER BY holiday_date`,
    [companyId],
  );
  return {
    workingDays,
    holidays: holidaysResult.rows.map((row) => row.date),
  };
}

async function loadApprovedLeaveRows(
  companyId: number,
): Promise<ApprovedLeaveRow[]> {
  const result = await pool.query<ApprovedLeaveRow>(
    `SELECT
       request.id,
       request.employee_user_id AS employee_id,
       employee.employee_number,
       COALESCE(NULLIF(BTRIM(employee.display_name), ''), employee.email)
         AS employee_name,
       employee.email AS employee_email,
       leave_types.name AS leave_type,
       request.start_date::TEXT AS start_date,
       request.end_date::TEXT AS end_date,
       request.start_half,
       request.end_half,
       employee.daily_rate_zar::TEXT AS daily_rate_zar
     FROM leave_requests AS request
     JOIN users AS employee
       ON employee.id = request.employee_user_id
      AND employee.company_id = request.company_id
     JOIN leave_types
       ON leave_types.id = request.leave_type_id
      AND leave_types.company_id = request.company_id
     WHERE request.company_id = $1
       AND request.status = 'approved'
     ORDER BY request.start_date, request.id`,
    [companyId],
  );
  return result.rows;
}

async function loadLiabilityRows(
  companyId: number,
): Promise<LiabilityBalanceRow[]> {
  const result = await pool.query<LiabilityBalanceRow>(
    `SELECT
       employee.id AS employee_id,
       GREATEST(
         COALESCE(balance.entitled_days, leave_types.default_days)::NUMERIC
           - COALESCE(balance.days_used, 0)::NUMERIC
           - COALESCE(pending.pending_days, 0)::NUMERIC,
         0::NUMERIC
       ) AS available_days,
       employee.daily_rate_zar::TEXT AS daily_rate_zar
     FROM users AS employee
     JOIN leave_types
       ON leave_types.company_id = $1
      AND COALESCE(leave_types.is_active, TRUE) = TRUE
      AND leave_types.has_balance = TRUE
      AND LOWER(BTRIM(leave_types.name)) LIKE '%annual%'
     LEFT JOIN leave_balances AS balance
       ON balance.company_id = $1
      AND balance.user_id = employee.id
      AND balance.leave_type_id = leave_types.id
      AND balance.cycle_start <= CURRENT_DATE
      AND balance.cycle_end >= CURRENT_DATE
     LEFT JOIN LATERAL (
       SELECT SUM(request.working_days_count) AS pending_days
       FROM leave_requests AS request
       WHERE request.company_id = $1
         AND request.employee_user_id = employee.id
         AND request.leave_type_id = leave_types.id
         AND request.status IN ('pending', 'pending_hr')
     ) AS pending ON TRUE
     WHERE employee.company_id = $1
       AND employee.status = 'active'
       AND employee.role <> 'platform'
     ORDER BY employee.id, leave_types.id`,
    [companyId],
  );
  return result.rows;
}

async function loadBalanceExportRows(
  companyId: number,
): Promise<BalanceExportRow[]> {
  const result = await pool.query<BalanceExportRow>(
    `SELECT
       employee.employee_number,
       COALESCE(NULLIF(BTRIM(employee.display_name), ''), employee.email)
         AS employee_name,
       employee.email AS employee_email,
       leave_types.name AS leave_type,
       leave_types.has_balance,
       CASE
         WHEN leave_types.has_balance
           THEN COALESCE(balance.entitled_days, leave_types.default_days)
         ELSE 0
       END::TEXT AS entitled_days,
       CASE
         WHEN leave_types.has_balance THEN COALESCE(balance.days_used, 0)
         ELSE 0
       END::TEXT AS taken_days,
       COALESCE(pending.pending_days, 0)::TEXT AS pending_days,
       CASE
         WHEN leave_types.has_balance THEN
           COALESCE(balance.entitled_days, leave_types.default_days)
             - COALESCE(balance.days_used, 0)
             - COALESCE(pending.pending_days, 0)
         ELSE NULL
       END::TEXT AS available_days
     FROM users AS employee
     JOIN leave_types
       ON leave_types.company_id = $1
      AND COALESCE(leave_types.is_active, TRUE) = TRUE
     LEFT JOIN leave_balances AS balance
       ON balance.company_id = $1
      AND balance.user_id = employee.id
      AND balance.leave_type_id = leave_types.id
      AND balance.cycle_start <= CURRENT_DATE
      AND balance.cycle_end >= CURRENT_DATE
     LEFT JOIN LATERAL (
       SELECT SUM(request.working_days_count) AS pending_days
       FROM leave_requests AS request
       WHERE request.company_id = $1
         AND request.employee_user_id = employee.id
         AND request.leave_type_id = leave_types.id
         AND request.status IN ('pending', 'pending_hr')
     ) AS pending ON TRUE
     WHERE employee.company_id = $1
       AND employee.status = 'active'
       AND employee.role <> 'platform'
     ORDER BY employee.employee_number NULLS LAST, employee.email, leave_types.name`,
    [companyId],
  );
  return result.rows;
}

async function logExport(
  companyId: number,
  userId: number,
  kind: ExportKind,
): Promise<void> {
  await pool.query(
    `INSERT INTO report_exports (company_id, exported_by_user_id, kind)
     VALUES ($1, $2, $3)`,
    [companyId, userId, kind],
  );
}

function reportContext(
  req: Request,
  res: Response,
): { companyId: number; userId: number } | null {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return null;
  return { companyId, userId: req.user!.id };
}

function sendCsv(
  res: Response,
  filename: string,
  content: string,
): void {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(content);
}

reportsRouter.get("/summary", async (req, res) => {
  const context = reportContext(req, res);
  if (!context) return;

  const [requests, calendar] = await Promise.all([
    loadApprovedLeaveRows(context.companyId),
    loadCompanyCalendar(context.companyId),
  ]);
  const monthlyRows = toMonthlyLeaveRows(
    requests,
    calendar.workingDays,
    calendar.holidays,
  );
  const summary = summarizeMonthlyLeave(monthlyRows);
  await logExport(context.companyId, context.userId, "summary");
  res.json(summary);
});

reportsRouter.get("/liability", async (req, res) => {
  const context = reportContext(req, res);
  if (!context) return;

  const rows = await loadLiabilityRows(context.companyId);
  const liability = calculateLiability(rows);
  await logExport(context.companyId, context.userId, "liability");
  res.json(liability);
});

reportsRouter.get("/payroll.csv", async (req, res) => {
  const context = reportContext(req, res);
  if (!context) return;

  const [requests, calendar] = await Promise.all([
    loadApprovedLeaveRows(context.companyId),
    loadCompanyCalendar(context.companyId),
  ]);
  const payrollRows = buildPayrollRows(
    toMonthlyLeaveRows(requests, calendar.workingDays, calendar.holidays),
  );
  const csv = csvDocument(
    [
      "employee_number",
      "employee_name",
      "employee_email",
      "month",
      "approved_leave_days",
      "unpaid_days",
      "daily_rate_zar",
      "unpaid_deduction_zar",
    ],
    payrollRows.map((row) => [
      row.employeeNumber,
      row.employeeName,
      row.employeeEmail,
      row.month,
      row.approvedLeaveDays,
      row.unpaidDays,
      row.dailyRateZar,
      row.unpaidDeductionZar,
    ]),
  );
  await logExport(context.companyId, context.userId, "payroll");
  sendCsv(res, "payroll.csv", csv);
});

reportsRouter.get("/balances.csv", async (req, res) => {
  const context = reportContext(req, res);
  if (!context) return;

  const rows = await loadBalanceExportRows(context.companyId);
  const csv = csvDocument(
    [
      "employee_number",
      "employee_name",
      "employee_email",
      "leave_type",
      "has_balance",
      "entitled_days",
      "taken_days",
      "pending_days",
      "available_days",
    ],
    rows.map((row) => [
      row.employee_number,
      row.employee_name,
      row.employee_email,
      row.leave_type,
      row.has_balance,
      row.entitled_days,
      row.taken_days,
      row.pending_days,
      row.available_days,
    ]),
  );
  await logExport(context.companyId, context.userId, "balances");
  sendCsv(res, "balances.csv", csv);
});
