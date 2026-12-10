import type { Pool, PoolClient } from "pg";
import { pool } from "../db.js";
import {
  accruedMonthCount,
  addYearMonths,
  BCEA_SICK_CYCLE_DAYS,
  cycleAllowance,
  cycleWindow,
  eligibilityDate,
  isEligibleOn,
  isIsoMonth,
  monthlyAccrualAmount,
  monthStart,
  monthsOfService,
  proRataAllowance,
  roundLedgerDays,
  SICK_PROBATION_MONTHS,
  sickDaysFromWorked,
  type AccrualKind,
  type CycleKind,
} from "./cycles.js";
import { todayInSast } from "./todayInSast.js";
import {
  countWorkingDays,
  type WorkingDayFlags,
} from "./workingDays.js";

type Queryable = Pool | PoolClient;

export type BalanceEntryKind =
  | "grant"
  | "accrual"
  | "taken"
  | "booked"
  | "carry_in"
  | "expire"
  | "adjust";

type LeaveTypePolicy = {
  id: number;
  name: string;
  default_days: number;
  has_balance: boolean;
  cycle_kind: CycleKind;
  accrual: AccrualKind;
  eligible_after_months: number;
};

type UserCycle = {
  id: number;
  company_id: number;
  employment_start_date: string | Date | null;
};

const DEFAULT_WEEKDAYS: WorkingDayFlags = {
  mondayIsWorking: true,
  tuesdayIsWorking: true,
  wednesdayIsWorking: true,
  thursdayIsWorking: true,
  fridayIsWorking: true,
  saturdayIsWorking: false,
  sundayIsWorking: false,
};

function asIsoDate(value: string | Date | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return null;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function isSickType(name: string): boolean {
  return name.trim().toLocaleLowerCase() === "sick";
}

export async function insertBalanceEntry(
  executor: Queryable,
  input: {
    companyId: number;
    balanceId: number;
    kind: BalanceEntryKind;
    days: number;
    effectiveOn: string;
    expiresOn?: string | null;
    note?: string | null;
    createdByUserId?: number | null;
  },
): Promise<boolean> {
  const days = roundLedgerDays(input.days);
  if (days === 0) return false;
  try {
    const result = await executor.query(
      `INSERT INTO leave_balance_entries (
         company_id,
         balance_id,
         kind,
         days,
         effective_on,
         expires_on,
         note,
         created_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.companyId,
        input.balanceId,
        input.kind,
        days,
        input.effectiveOn,
        input.expiresOn ?? null,
        input.note ?? null,
        input.createdByUserId ?? null,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  } catch (error) {
    if (
      isUniqueViolation(error) &&
      (input.kind === "accrual" || input.kind === "expire")
    ) {
      return false;
    }
    throw error;
  }
}

async function loadLeaveTypes(
  companyId: number,
  executor: Queryable,
  leaveTypeId?: number,
): Promise<LeaveTypePolicy[]> {
  const result = await executor.query<LeaveTypePolicy>(
    `SELECT id,
            name,
            default_days,
            has_balance,
            cycle_kind,
            accrual,
            eligible_after_months
     FROM leave_types
     WHERE company_id = $1
       AND COALESCE(is_active, true) = true
       AND ($2::INTEGER IS NULL OR id = $2)
     ORDER BY id`,
    [companyId, leaveTypeId ?? null],
  );
  return result.rows;
}

async function loadUser(
  userId: number,
  companyId: number,
  executor: Queryable,
): Promise<UserCycle | null> {
  const result = await executor.query<UserCycle>(
    `SELECT id, company_id, employment_start_date
     FROM users
     WHERE id = $1
       AND company_id = $2
       AND role <> 'platform'
     LIMIT 1`,
    [userId, companyId],
  );
  return result.rows[0] ?? null;
}

async function loadCompanyCalendar(
  companyId: number,
  executor: Queryable,
  cache: Map<number, { flags: WorkingDayFlags; holidays: string[] }>,
): Promise<{ flags: WorkingDayFlags; holidays: string[] }> {
  const cached = cache.get(companyId);
  if (cached) return cached;

  const flagsResult = await executor.query<{
    mondayIsWorking: boolean;
    tuesdayIsWorking: boolean;
    wednesdayIsWorking: boolean;
    thursdayIsWorking: boolean;
    fridayIsWorking: boolean;
    saturdayIsWorking: boolean;
    sundayIsWorking: boolean;
  }>(
    `SELECT monday_is_working AS "mondayIsWorking",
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
  const flags = flagsResult.rows[0] ?? DEFAULT_WEEKDAYS;
  const holidays = await executor.query<{ holiday_date: string }>(
    `SELECT holiday_date::text AS holiday_date
     FROM public_holidays
     WHERE company_id = $1`,
    [companyId],
  );
  const loaded = {
    flags,
    holidays: holidays.rows.map((row) => row.holiday_date),
  };
  cache.set(companyId, loaded);
  return loaded;
}

function openingEntitled(
  type: LeaveTypePolicy,
  employmentStart: string,
  cycleStart: string,
  asOf: string,
): number {
  if (!type.has_balance) return 0;
  if (!isEligibleOn(employmentStart, type.eligible_after_months, asOf)) {
    return 0;
  }
  const allowance = cycleAllowance({
    name: type.name,
    defaultDays: Number(type.default_days),
    cycleKind: type.cycle_kind,
  });
  if (isSickType(type.name) && type.cycle_kind === "months_36") {
    if (monthsOfService(employmentStart, asOf) < SICK_PROBATION_MONTHS) {
      return 0;
    }
    return allowance;
  }
  return proRataAllowance(
    allowance,
    employmentStart,
    cycleStart,
    type.cycle_kind,
  );
}

export async function ensureCycleBalance(
  input: {
    userId: number;
    companyId: number;
    employmentStart: string;
    type: LeaveTypePolicy;
    asOf: string;
  },
  executor: Queryable,
): Promise<{ id: number; entitledDays: number; inserted: boolean }> {
  const window = cycleWindow(
    input.type.cycle_kind,
    input.employmentStart,
    input.asOf,
  );
  const entitled = openingEntitled(
    input.type,
    input.employmentStart,
    window.start,
    input.asOf,
  );
  const inserted = await executor.query<{
    id: number;
    entitled_days: string | number;
  }>(
    `INSERT INTO leave_balances (
       company_id,
       user_id,
       leave_type_id,
       entitled_days,
       days_remaining,
       days_used,
       cycle_start,
       cycle_end
     )
     VALUES ($1, $2, $3, $4, $4, 0, $5, $6)
     ON CONFLICT (user_id, leave_type_id, cycle_start) DO UPDATE
       SET cycle_end = EXCLUDED.cycle_end
     RETURNING id, entitled_days`,
    [
      input.companyId,
      input.userId,
      input.type.id,
      entitled,
      window.start,
      window.end,
    ],
  );
  const row = inserted.rows[0];
  const existingEntitled = Number(row.entitled_days);
  const isNewGrant =
    existingEntitled === entitled &&
    input.type.has_balance &&
    entitled > 0 &&
    input.type.accrual === "upfront";

  if (isNewGrant) {
    const grantExists = await executor.query(
      `SELECT 1
       FROM leave_balance_entries
       WHERE balance_id = $1
         AND kind = 'grant'
       LIMIT 1`,
      [row.id],
    );
    if ((grantExists.rowCount ?? 0) === 0) {
      const note =
        input.type.cycle_kind === "calendar" &&
        input.employmentStart > window.start
          ? `Pro-rata grant ${input.type.default_days} × ${Math.round((entitled / Number(input.type.default_days)) * 12)}/12`
          : "Opening entitlement";
      await insertBalanceEntry(executor, {
        companyId: input.companyId,
        balanceId: row.id,
        kind: "grant",
        days: entitled,
        effectiveOn:
          input.employmentStart > window.start
            ? input.employmentStart
            : window.start,
        note,
      });
    }
  }

  return {
    id: row.id,
    entitledDays: existingEntitled,
    inserted: true,
  };
}

async function backfillMonthlyAccrual(
  input: {
    companyId: number;
    balanceId: number;
    type: LeaveTypePolicy;
    employmentStart: string;
    asOf: string;
    cycleStart: string;
    cycleEnd: string;
  },
  executor: Queryable,
): Promise<number> {
  if (!input.type.has_balance || input.type.accrual !== "monthly") return 0;
  if (
    !isEligibleOn(
      input.employmentStart,
      input.type.eligible_after_months,
      input.asOf,
    )
  ) {
    return 0;
  }
  const amount = monthlyAccrualAmount(
    cycleAllowance({
      name: input.type.name,
      defaultDays: Number(input.type.default_days),
      cycleKind: input.type.cycle_kind,
    }),
  );
  if (amount === 0) return 0;

  const months = accruedMonthCount(
    input.employmentStart,
    input.asOf,
    input.cycleStart,
    input.cycleEnd,
  );
  let posted = 0;
  let month = yearMonthMax(
    input.employmentStart.slice(0, 7),
    input.cycleStart.slice(0, 7),
  );
  const last = yearMonthMin(input.asOf.slice(0, 7), input.cycleEnd.slice(0, 7));
  for (let i = 0; i < months; i += 1) {
    if (month > last) break;
    const wrote = await insertBalanceEntry(executor, {
      companyId: input.companyId,
      balanceId: input.balanceId,
      kind: "accrual",
      days: amount,
      effectiveOn: monthStart(month),
      note: `Accrual ${month}`,
    });
    if (wrote) posted += 1;
    month = addYearMonths(month, 1);
  }
  return posted;
}

function yearMonthMax(left: string, right: string): string {
  return left >= right ? left : right;
}

function yearMonthMin(left: string, right: string): string {
  return left <= right ? left : right;
}

async function catchUpSick(
  input: {
    companyId: number;
    balanceId: number;
    type: LeaveTypePolicy;
    employmentStart: string;
    asOf: string;
    entitledDays: number;
  },
  executor: Queryable,
  calendar: { flags: WorkingDayFlags; holidays: string[] },
): Promise<{ posted: number; entitledDays: number }> {
  if (!isSickType(input.type.name) || input.type.cycle_kind !== "months_36") {
    return { posted: 0, entitledDays: input.entitledDays };
  }
  if (input.asOf < input.employmentStart) {
    return { posted: 0, entitledDays: input.entitledDays };
  }

  const allowance = cycleAllowance({
    name: input.type.name,
    defaultDays: Number(input.type.default_days),
    cycleKind: input.type.cycle_kind,
  });
  const serviceMonths = monthsOfService(input.employmentStart, input.asOf);
  let target = input.entitledDays;
  let note = "";
  let kind: BalanceEntryKind = "accrual";

  if (serviceMonths < SICK_PROBATION_MONTHS) {
    const worked = countWorkingDays(
      calendar.flags,
      calendar.holidays,
      input.employmentStart,
      input.asOf,
    );
    target = Math.max(input.entitledDays, sickDaysFromWorked(worked));
    note = `1 day per ${26} days worked`;
    kind = "accrual";
  } else if (input.entitledDays < allowance) {
    target = allowance;
    note = `Full ${BCEA_SICK_CYCLE_DAYS}-day sick cycle`;
    kind = "grant";
  }

  const delta = roundLedgerDays(target - input.entitledDays);
  if (delta === 0) {
    return { posted: 0, entitledDays: input.entitledDays };
  }

  const wrote = await insertBalanceEntry(executor, {
    companyId: input.companyId,
    balanceId: input.balanceId,
    kind,
    days: delta,
    effectiveOn: input.asOf,
    note,
  });
  if (!wrote) {
    return { posted: 0, entitledDays: input.entitledDays };
  }
  await executor.query(
    `UPDATE leave_balances
     SET entitled_days = $2,
         days_remaining = $2 - days_used
     WHERE id = $1`,
    [input.balanceId, target],
  );
  return { posted: 1, entitledDays: target };
}

async function grantWhenEligible(
  input: {
    companyId: number;
    balanceId: number;
    type: LeaveTypePolicy;
    employmentStart: string;
    asOf: string;
    entitledDays: number;
    cycleStart: string;
  },
  executor: Queryable,
): Promise<number> {
  if (!input.type.has_balance || isSickType(input.type.name)) return 0;
  if (
    !isEligibleOn(
      input.employmentStart,
      input.type.eligible_after_months,
      input.asOf,
    )
  ) {
    return 0;
  }
  const entitled = openingEntitled(
    input.type,
    input.employmentStart,
    input.cycleStart,
    input.asOf,
  );
  if (entitled <= 0 || input.entitledDays >= entitled) return 0;

  const delta = roundLedgerDays(entitled - input.entitledDays);
  if (delta === 0) return 0;
  const wrote = await insertBalanceEntry(executor, {
    companyId: input.companyId,
    balanceId: input.balanceId,
    kind: "grant",
    days: delta,
    effectiveOn: eligibilityDate(
      input.employmentStart,
      input.type.eligible_after_months,
    ),
    note: "Became eligible",
  });
  if (!wrote) return 0;
  await executor.query(
    `UPDATE leave_balances
     SET entitled_days = $2,
         days_remaining = $2 - days_used
     WHERE id = $1`,
    [input.balanceId, entitled],
  );
  return 1;
}

export async function syncUserCycleBalances(
  userId: number,
  companyId: number,
  executor: Queryable = pool,
  asOf: string = todayInSast(),
  leaveTypeId?: number,
): Promise<number> {
  const user = await loadUser(userId, companyId, executor);
  if (!user) return 0;
  const employmentStart =
    asIsoDate(user.employment_start_date) ?? asOf;
  const types = await loadLeaveTypes(companyId, executor, leaveTypeId);
  const calendarCache = new Map<
    number,
    { flags: WorkingDayFlags; holidays: string[] }
  >();
  let posted = 0;
  for (const type of types) {
    const window = cycleWindow(type.cycle_kind, employmentStart, asOf);
    const balance = await ensureCycleBalance(
      { userId, companyId, employmentStart, type, asOf },
      executor,
    );
    posted += await backfillMonthlyAccrual(
      {
        companyId,
        balanceId: balance.id,
        type,
        employmentStart,
        asOf,
        cycleStart: window.start,
        cycleEnd: window.end,
      },
      executor,
    );
    posted += await grantWhenEligible(
      {
        companyId,
        balanceId: balance.id,
        type,
        employmentStart,
        asOf,
        entitledDays: balance.entitledDays,
        cycleStart: window.start,
      },
      executor,
    );
    const calendar = await loadCompanyCalendar(
      companyId,
      executor,
      calendarCache,
    );
    const sick = await catchUpSick(
      {
        companyId,
        balanceId: balance.id,
        type,
        employmentStart,
        asOf,
        entitledDays: balance.entitledDays,
      },
      executor,
      calendar,
    );
    posted += sick.posted;
  }
  return posted;
}

export async function grantDefaultBalances(
  userId: number,
  companyId: number,
  executor: Queryable = pool,
): Promise<void> {
  await syncUserCycleBalances(userId, companyId, executor);
}

export async function grantLeaveTypeBalances(
  companyId: number,
  leaveTypeId: number,
  executor: Queryable,
): Promise<void> {
  const users = await executor.query<{ id: number }>(
    `SELECT id
     FROM users
     WHERE company_id = $1
       AND status = 'active'
       AND role <> 'platform'`,
    [companyId],
  );
  for (const user of users.rows) {
    await syncUserCycleBalances(
      user.id,
      companyId,
      executor,
      todayInSast(),
      leaveTypeId,
    );
  }
}

export async function runMonthlyAccrual(
  month: string,
  executor: Queryable = pool,
): Promise<{ posted: number; skipped: number }> {
  if (!isIsoMonth(month)) {
    throw new RangeError("month must be YYYY-MM");
  }
  const asOf = monthEndInclusive(month, todayInSast());
  const users = await executor.query<{
    id: number;
    company_id: number;
  }>(
    `SELECT id, company_id
     FROM users
     WHERE company_id IS NOT NULL
       AND role <> 'platform'
       AND status = 'active'`,
  );
  let posted = 0;
  for (const user of users.rows) {
    posted += await syncUserCycleBalances(
      user.id,
      user.company_id,
      executor,
      asOf,
    );
  }
  return { posted, skipped: 0 };
}

function monthEndInclusive(month: string, today: string): string {
  const end = addYearMonths(month, 1);
  const lastDay = monthStart(end);
  const monthLast = addCalendarDaySafe(lastDay, -1);
  return today < monthLast && today.slice(0, 7) === month ? today : monthLast;
}

function addCalendarDaySafe(isoDate: string, days: number): string {
  const timestamp = Date.parse(`${isoDate}T00:00:00.000Z`);
  return new Date(timestamp + days * 86_400_000).toISOString().slice(0, 10);
}

export async function listBalanceEntries(
  userId: number,
  companyId: number,
  leaveTypeId: number,
  executor: Queryable = pool,
  asOf: string = todayInSast(),
): Promise<{
  leaveTypeId: number;
  leaveType: string;
  employee: {
    id: number;
    displayName: string;
    employmentStartDate: string | null;
  };
  cycle: { start: string; end: string } | null;
  entries: Array<{
    id: number;
    kind: BalanceEntryKind;
    days: number;
    effectiveOn: string;
    note: string | null;
    createdAt: string;
  }>;
} | null> {
  await syncUserCycleBalances(
    userId,
    companyId,
    executor,
    asOf,
    leaveTypeId,
  );
  const type = await executor.query<{
    id: number;
    name: string;
    display_name: string | null;
    email: string;
    employment_start_date: string | Date | null;
  }>(
    `SELECT leave_types.id,
            leave_types.name,
            users.display_name,
            users.email,
            users.employment_start_date
     FROM leave_types
     JOIN users
       ON users.id = $1
      AND users.company_id = leave_types.company_id
     WHERE leave_types.id = $3
       AND leave_types.company_id = $2
     LIMIT 1`,
    [userId, companyId, leaveTypeId],
  );
  const typeRow = type.rows[0];
  if (!typeRow) return null;

  const employee = {
    id: userId,
    displayName: typeRow.display_name?.trim() || typeRow.email,
    employmentStartDate: asIsoDate(typeRow.employment_start_date),
  };

  const balance = await executor.query<{
    id: number;
    cycle_start: string | Date;
    cycle_end: string | Date;
  }>(
    `SELECT leave_balances.id,
            leave_balances.cycle_start,
            leave_balances.cycle_end
     FROM leave_balances
     WHERE leave_balances.user_id = $1
       AND leave_balances.company_id = $2
       AND leave_balances.leave_type_id = $3
       AND leave_balances.cycle_start <= $4::date
       AND leave_balances.cycle_end >= $4::date
     LIMIT 1`,
    [userId, companyId, leaveTypeId, asOf],
  );
  const row = balance.rows[0];
  if (!row) {
    return {
      leaveTypeId: typeRow.id,
      leaveType: typeRow.name,
      employee,
      cycle: null,
      entries: [],
    };
  }

  const entries = await executor.query<{
    id: number;
    kind: BalanceEntryKind;
    days: string | number;
    effective_on: string | Date;
    note: string | null;
    created_at: Date;
  }>(
    `SELECT id, kind, days, effective_on, note, created_at
     FROM leave_balance_entries
     WHERE balance_id = $1
       AND company_id = $2
     ORDER BY effective_on DESC, id DESC`,
    [row.id, companyId],
  );

  return {
    leaveTypeId: typeRow.id,
    leaveType: typeRow.name,
    employee,
    cycle: {
      start: asIsoDate(row.cycle_start) ?? String(row.cycle_start).slice(0, 10),
      end: asIsoDate(row.cycle_end) ?? String(row.cycle_end).slice(0, 10),
    },
    entries: entries.rows.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      days: Number(entry.days),
      effectiveOn:
        asIsoDate(entry.effective_on) ??
        String(entry.effective_on).slice(0, 10),
      note: entry.note,
      createdAt: entry.created_at.toISOString(),
    })),
  };
}
