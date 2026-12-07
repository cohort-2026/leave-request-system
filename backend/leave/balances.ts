import type { Pool, PoolClient } from "pg";
import { pool } from "../db.js";
import {
  eligibilityDate,
  isEligibleOn,
  type AccrualKind,
  type CycleKind,
} from "./cycles.js";
import { loadCarryStateForBalances } from "./carryOver.js";
import { insertBalanceEntry, syncUserCycleBalances } from "./ledger.js";
import { todayInSast } from "./todayInSast.js";

type Queryable = Pool | PoolClient;

export type PublicLeaveBalance = {
  leaveTypeId: number;
  leaveType: string;
  entitled: number;
  taken: number;
  pending: number;
  available: number | null;
  hasBalance: boolean;
  cycleLabel: string | null;
  cycle: { start: string; end: string } | null;
  accruedToDate: number;
  availableFrom: string | null;
  carryRemaining: number;
  carryExpiresOn: string | null;
  totalAllowance: number;
  usedDays: number;
  daysRemaining: number;
};

type BalanceRow = {
  balance_id: number | null;
  leave_type_id: number;
  leave_type: string;
  default_days: number;
  entitled_days: number | string;
  days_used: number | string;
  pending_days: number | string | null;
  has_balance: boolean;
  cycle_months: number | null;
  cycle_start: string | Date | null;
  cycle_end: string | Date | null;
  accrued_days: number | string | null;
  eligible_after_months: number | null;
  accrual: AccrualKind | null;
  cycle_kind: CycleKind | null;
  employment_start_date: string | Date | null;
};

const BALANCE_SELECT_SQL = `SELECT
         leave_balances.id AS balance_id,
         leave_types.id AS leave_type_id,
         leave_types.name AS leave_type,
         leave_types.default_days,
         COALESCE(
           leave_balances.entitled_days,
           CASE WHEN leave_types.has_balance THEN leave_types.default_days ELSE 0 END
         ) AS entitled_days,
         COALESCE(leave_balances.days_used, 0) AS days_used,
         COALESCE(pending.pending_days, 0) AS pending_days,
         leave_types.has_balance,
         leave_types.cycle_months,
         leave_balances.cycle_start,
         leave_balances.cycle_end,
         COALESCE(accrued.accrued_days, 0) AS accrued_days,
         leave_types.eligible_after_months,
         leave_types.accrual,
         leave_types.cycle_kind,
         users.employment_start_date
       FROM leave_types
       LEFT JOIN users
         ON users.id = $1
        AND users.company_id = leave_types.company_id
       LEFT JOIN leave_balances
         ON leave_balances.leave_type_id = leave_types.id
        AND leave_balances.company_id = leave_types.company_id
        AND leave_balances.user_id = $1
        AND leave_balances.cycle_start <= $5::date
        AND leave_balances.cycle_end >= $5::date
       LEFT JOIN LATERAL (
         SELECT SUM(request.working_days_count) AS pending_days
         FROM leave_requests AS request
         WHERE request.company_id = leave_types.company_id
           AND request.employee_user_id = $1
           AND request.leave_type_id = leave_types.id
           AND request.status IN ('pending', 'pending_hr')
           AND ($3::INTEGER IS NULL OR request.id <> $3)
       ) AS pending ON true
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(entries.days), 0) AS accrued_days
         FROM leave_balance_entries AS entries
         WHERE entries.balance_id = leave_balances.id
           AND entries.kind IN ('grant', 'accrual')
           AND entries.effective_on <= $5::date
       ) AS accrued ON true
       WHERE leave_types.company_id = $2
         AND COALESCE(leave_types.is_active, true) = true
         AND ($4::INTEGER IS NULL OR leave_types.id = $4)`;

function roundDays(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function cycleLabel(cycleMonths: number | null): string | null {
  if (cycleMonths === null) return null;
  return `${cycleMonths} ${cycleMonths === 1 ? "month" : "months"}`;
}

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

export function toPublicBalance(
  row: BalanceRow,
  carry?: {
    carryRemaining: number;
    carryExpiresOn: string | null;
    expiredUnposted: number;
  },
): PublicLeaveBalance {
  const entitled = Number(row.entitled_days);
  const taken = Number(row.days_used);
  const pending = Number(row.pending_days ?? 0);
  const hasBalance = row.has_balance;
  const asOf = todayInSast();
  const employmentStart = asIsoDate(row.employment_start_date);
  const availableFrom =
    employmentStart && (row.eligible_after_months ?? 0) > 0
      ? eligibilityDate(employmentStart, row.eligible_after_months ?? 0)
      : null;
  const eligible =
    !employmentStart ||
    isEligibleOn(employmentStart, row.eligible_after_months ?? 0, asOf);
  const accruedToDate = Number(row.accrued_days ?? 0);
  const expiredUnposted = carry?.expiredUnposted ?? 0;
  const available = !hasBalance
    ? null
    : !eligible
      ? 0
      : roundDays(entitled - taken - pending - expiredUnposted);
  const cycleStart = asIsoDate(row.cycle_start);
  const cycleEnd = asIsoDate(row.cycle_end);

  return {
    leaveTypeId: row.leave_type_id,
    leaveType: row.leave_type,
    entitled: eligible ? entitled : 0,
    taken,
    pending,
    available,
    hasBalance,
    cycleLabel: cycleLabel(row.cycle_months),
    cycle:
      cycleStart && cycleEnd ? { start: cycleStart, end: cycleEnd } : null,
    accruedToDate: eligible
      ? row.accrual === "monthly"
        ? accruedToDate
        : accruedToDate || entitled
      : 0,
    availableFrom,
    carryRemaining: carry?.carryRemaining ?? 0,
    carryExpiresOn: carry?.carryExpiresOn ?? null,
    totalAllowance: eligible ? entitled : 0,
    usedDays: taken,
    daysRemaining: available ?? 0,
  };
}

export async function listBalances(
  userId: number,
  companyId: number,
  executor: Queryable = pool,
): Promise<PublicLeaveBalance[]> {
  const asOf = todayInSast();
  await syncUserCycleBalances(userId, companyId, executor, asOf);
  const result = await executor.query<BalanceRow>(
    `${BALANCE_SELECT_SQL}
     ORDER BY leave_types.name`,
    [userId, companyId, null, null, asOf],
  );
  const carry = await loadCarryStateForBalances(
    executor,
    companyId,
    result.rows
      .map((row) => row.balance_id)
      .filter((id): id is number => id != null),
    asOf,
  );
  return result.rows.map((row) =>
    toPublicBalance(
      row,
      row.balance_id ? carry.get(row.balance_id) : undefined,
    ),
  );
}

export async function getBalance(
  userId: number,
  companyId: number,
  leaveTypeId: number,
  executor: Queryable,
  excludePendingRequestId?: number,
): Promise<(PublicLeaveBalance & { hasBalanceRow: boolean }) | null> {
  const asOf = todayInSast();
  await syncUserCycleBalances(
    userId,
    companyId,
    executor,
    asOf,
    leaveTypeId,
  );
  const result = await executor.query<BalanceRow>(
    `${BALANCE_SELECT_SQL}
     AND leave_types.id = $4
     LIMIT 1`,
    [userId, companyId, excludePendingRequestId ?? null, leaveTypeId, asOf],
  );
  const row = result.rows[0];
  if (!row) return null;
  const carry = row.balance_id
    ? (
        await loadCarryStateForBalances(
          executor,
          companyId,
          [row.balance_id],
          asOf,
        )
      ).get(row.balance_id)
    : undefined;

  return {
    ...toPublicBalance(row, carry),
    hasBalanceRow: row.balance_id !== null,
  };
}

export async function applyApprovedLeaveToBalance(
  userId: number,
  companyId: number,
  leaveTypeId: number,
  workingDaysCount: number,
  executor: Queryable,
  asOf: string = todayInSast(),
): Promise<boolean> {
  const leaveType = await executor.query<{ has_balance: boolean }>(
    `SELECT has_balance
     FROM leave_types
     WHERE id = $1
       AND company_id = $2`,
    [leaveTypeId, companyId],
  );
  if (!leaveType.rows[0]) return false;
  if (!leaveType.rows[0].has_balance) return true;

  await syncUserCycleBalances(
    userId,
    companyId,
    executor,
    asOf,
    leaveTypeId,
  );
  const result = await executor.query<{ id: number }>(
    `UPDATE leave_balances
     SET days_used = days_used + $4,
         days_remaining = days_remaining - $4
     WHERE company_id = $1
       AND user_id = $2
       AND leave_type_id = $3
       AND cycle_start <= $5::date
       AND cycle_end >= $5::date
       AND days_remaining >= $4
     RETURNING id`,
    [companyId, userId, leaveTypeId, workingDaysCount, asOf],
  );
  const balanceId = result.rows[0]?.id;
  if (!balanceId) return false;
  await insertBalanceEntry(executor, {
    companyId,
    balanceId,
    kind: "taken",
    days: -workingDaysCount,
    effectiveOn: asOf,
    note: "Leave taken",
  });
  return true;
}

export async function restoreApprovedLeaveBalance(
  userId: number,
  companyId: number,
  leaveTypeId: number,
  workingDaysCount: number,
  executor: Queryable,
  asOf: string = todayInSast(),
): Promise<"restored" | "unlimited" | false> {
  const leaveType = await executor.query<{ has_balance: boolean }>(
    `SELECT has_balance
     FROM leave_types
     WHERE id = $1
       AND company_id = $2`,
    [leaveTypeId, companyId],
  );
  if (!leaveType.rows[0]) return false;
  if (!leaveType.rows[0].has_balance) return "unlimited";

  const result = await executor.query<{ id: number }>(
    `UPDATE leave_balances
     SET days_used = days_used - $4,
         days_remaining = days_remaining + $4
     WHERE company_id = $1
       AND user_id = $2
       AND leave_type_id = $3
       AND cycle_start <= $5::date
       AND cycle_end >= $5::date
       AND days_used >= $4
     RETURNING id`,
    [companyId, userId, leaveTypeId, workingDaysCount, asOf],
  );
  const balanceId = result.rows[0]?.id;
  if (!balanceId) return false;
  await insertBalanceEntry(executor, {
    companyId,
    balanceId,
    kind: "taken",
    days: workingDaysCount,
    effectiveOn: asOf,
    note: "Leave restored",
  });
  return "restored";
}

export {
  grantDefaultBalances,
  grantLeaveTypeBalances,
} from "./ledger.js";
