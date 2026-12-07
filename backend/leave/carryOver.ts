import type { Pool, PoolClient } from "pg";
import { pool } from "../db.js";
import { enqueueNotification } from "../notifications.js";
import {
  addCalendarDays,
  addCalendarMonths,
  roundDays,
  roundLedgerDays,
} from "./cycles.js";
import { insertBalanceEntry, syncUserCycleBalances } from "./ledger.js";
import { todayInSast } from "./todayInSast.js";

type Queryable = Pool | PoolClient;

export type CarryLedgerEntry = {
  kind: string;
  days: number;
  effectiveOn: string;
  expiresOn: string | null;
};

export type CarryBucket = {
  effectiveOn: string;
  expiresOn: string | null;
  remaining: number;
};

export type CycleCloseRow = {
  userId: number;
  displayName: string;
  email: string;
  unused: number;
  carried: number;
  forfeited: number;
  expiresOn: string | null;
  balanceId: number;
  cycleStart: string;
  cycleEnd: string;
};

export type CycleClosePreview = {
  typeId: number;
  typeName: string;
  cycle: number;
  cycleStart: string;
  cycleEnd: string;
  cap: number;
  expiryMonths: number;
  closed: boolean;
  rows: CycleCloseRow[];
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

export function splitCarry(
  unused: number,
  cap: number,
): { carried: number; forfeited: number } {
  const remaining = roundDays(Math.max(0, unused));
  const limit = Math.max(0, cap);
  const carried = roundDays(Math.min(remaining, limit));
  return {
    carried,
    forfeited: roundDays(remaining - carried),
  };
}

export function remainingCarryBuckets(
  entries: CarryLedgerEntry[],
  asOf?: string,
): CarryBucket[] {
  const buckets = entries
    .filter((entry) => entry.kind === "carry_in" && entry.days > 0)
    .sort((left, right) => {
      const byDate = left.effectiveOn.localeCompare(right.effectiveOn);
      if (byDate !== 0) return byDate;
      return (left.expiresOn ?? "").localeCompare(right.expiresOn ?? "");
    })
    .map((entry) => ({
      effectiveOn: entry.effectiveOn,
      expiresOn: entry.expiresOn,
      remaining: roundLedgerDays(entry.days),
    }));

  const consumption = entries
    .filter(
      (entry) =>
        (entry.kind === "taken" ||
          entry.kind === "booked" ||
          entry.kind === "expire") &&
        entry.days < 0,
    )
    .sort((left, right) => left.effectiveOn.localeCompare(right.effectiveOn));

  let toConsume = 0;
  for (const entry of consumption) {
    toConsume = roundLedgerDays(toConsume - entry.days);
  }

  for (const bucket of buckets) {
    if (toConsume <= 0) break;
    const used = Math.min(bucket.remaining, toConsume);
    bucket.remaining = roundLedgerDays(bucket.remaining - used);
    toConsume = roundLedgerDays(toConsume - used);
  }

  return buckets.filter((bucket) => {
    if (bucket.remaining <= 0) return false;
    if (!asOf) return true;
    if (!bucket.expiresOn) return true;
    return bucket.expiresOn >= asOf;
  });
}

export function expiredCarryRemaining(
  entries: CarryLedgerEntry[],
  asOf: string,
): number {
  const leftover = remainingCarryBuckets(entries);
  return roundDays(
    leftover
      .filter((bucket) => bucket.expiresOn != null && bucket.expiresOn < asOf)
      .reduce((sum, bucket) => sum + bucket.remaining, 0),
  );
}

export function unexpiredCarryRemaining(
  entries: CarryLedgerEntry[],
  asOf: string,
): { days: number; expiresOn: string | null } {
  const leftover = remainingCarryBuckets(entries, asOf);
  const days = roundDays(
    leftover.reduce((sum, bucket) => sum + bucket.remaining, 0),
  );
  const expiresOn =
    leftover
      .map((bucket) => bucket.expiresOn)
      .filter((value): value is string => Boolean(value))
      .sort()[0] ?? null;
  return { days, expiresOn };
}

async function loadEntries(
  executor: Queryable,
  balanceId: number,
): Promise<CarryLedgerEntry[]> {
  const result = await executor.query<{
    kind: string;
    days: string | number;
    effective_on: string | Date;
    expires_on: string | Date | null;
  }>(
    `SELECT kind, days, effective_on, expires_on
     FROM leave_balance_entries
     WHERE balance_id = $1
     ORDER BY effective_on, id`,
    [balanceId],
  );
  return result.rows.map((row) => ({
    kind: row.kind,
    days: Number(row.days),
    effectiveOn: asIsoDate(row.effective_on) ?? String(row.effective_on).slice(0, 10),
    expiresOn: asIsoDate(row.expires_on),
  }));
}

export async function loadCarryStateForBalances(
  executor: Queryable,
  companyId: number,
  balanceIds: number[],
  asOf: string,
): Promise<
  Map<number, { carryRemaining: number; carryExpiresOn: string | null; expiredUnposted: number }>
> {
  const states = new Map<
    number,
    { carryRemaining: number; carryExpiresOn: string | null; expiredUnposted: number }
  >();
  if (balanceIds.length === 0) return states;

  const result = await executor.query<{
    balance_id: number;
    kind: string;
    days: string | number;
    effective_on: string | Date;
    expires_on: string | Date | null;
  }>(
    `SELECT balance_id, kind, days, effective_on, expires_on
     FROM leave_balance_entries
     WHERE company_id = $1
       AND balance_id = ANY($2::int[])
     ORDER BY balance_id, effective_on, id`,
    [companyId, balanceIds],
  );

  const grouped = new Map<number, CarryLedgerEntry[]>();
  for (const row of result.rows) {
    const list = grouped.get(row.balance_id) ?? [];
    list.push({
      kind: row.kind,
      days: Number(row.days),
      effectiveOn:
        asIsoDate(row.effective_on) ?? String(row.effective_on).slice(0, 10),
      expiresOn: asIsoDate(row.expires_on),
    });
    grouped.set(row.balance_id, list);
  }

  for (const balanceId of balanceIds) {
    const entries = grouped.get(balanceId) ?? [];
    const live = unexpiredCarryRemaining(entries, asOf);
    states.set(balanceId, {
      carryRemaining: live.days,
      carryExpiresOn: live.expiresOn,
      expiredUnposted: expiredCarryRemaining(entries, asOf),
    });
  }
  return states;
}

type CloseableType = {
  id: number;
  name: string;
  has_balance: boolean;
  carry_over_cap: number | string;
  carry_over_expiry_months: number;
  cycle_kind: string;
};

async function loadCloseableType(
  executor: Queryable,
  companyId: number,
  typeId: number,
): Promise<CloseableType | null> {
  const result = await executor.query<CloseableType>(
    `SELECT id, name, has_balance, carry_over_cap, carry_over_expiry_months, cycle_kind
     FROM leave_types
     WHERE id = $1 AND company_id = $2
     LIMIT 1`,
    [typeId, companyId],
  );
  return result.rows[0] ?? null;
}

function cycleWindowForYear(
  type: CloseableType,
  year: number,
): { start: string; end: string } {
  if (type.cycle_kind === "calendar") {
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  return { start: `${year}-01-01`, end: `${year}-12-31` };
}

export async function previewCycleClose(
  companyId: number,
  typeId: number,
  cycleYear: number,
  executor: Queryable = pool,
): Promise<
  | { ok: true; preview: CycleClosePreview }
  | { ok: false; status: 400 | 404; error: string }
> {
  const type = await loadCloseableType(executor, companyId, typeId);
  if (!type) {
    return { ok: false, status: 404, error: "Leave type not found" };
  }
  if (
    !type.has_balance ||
    Number(type.carry_over_cap) <= 0 ||
    type.name.trim().toLocaleLowerCase() === "sick"
  ) {
    return {
      ok: false,
      status: 400,
      error: "This leave type does not carry over",
    };
  }

  const window = cycleWindowForYear(type, cycleYear);
  const cap = Number(type.carry_over_cap);
  const expiryMonths = type.carry_over_expiry_months;
  const expiresOn =
    expiryMonths > 0 ? addCalendarMonths(window.end, expiryMonths) : null;

  const closed = await executor.query(
    `SELECT 1
     FROM cycle_closes
     WHERE company_id = $1
       AND leave_type_id = $2
       AND cycle_start = $3::date
     LIMIT 1`,
    [companyId, typeId, window.start],
  );

  const balances = await executor.query<{
    balance_id: number;
    user_id: number;
    display_name: string | null;
    email: string;
    entitled_days: string | number;
    days_used: string | number;
    pending_days: string | number | null;
    cycle_start: string | Date;
    cycle_end: string | Date;
  }>(
    `SELECT leave_balances.id AS balance_id,
            users.id AS user_id,
            users.display_name,
            users.email,
            leave_balances.entitled_days,
            leave_balances.days_used,
            COALESCE(pending.pending_days, 0) AS pending_days,
            leave_balances.cycle_start,
            leave_balances.cycle_end
     FROM leave_balances
     JOIN users
       ON users.id = leave_balances.user_id
      AND users.company_id = leave_balances.company_id
     LEFT JOIN LATERAL (
       SELECT SUM(request.working_days_count) AS pending_days
       FROM leave_requests AS request
       WHERE request.company_id = leave_balances.company_id
         AND request.employee_user_id = leave_balances.user_id
         AND request.leave_type_id = leave_balances.leave_type_id
         AND request.status IN ('pending', 'pending_hr')
     ) AS pending ON true
     WHERE leave_balances.company_id = $1
       AND leave_balances.leave_type_id = $2
       AND leave_balances.cycle_start = $3::date
       AND users.role <> 'platform'
       AND users.status <> 'inactive'
     ORDER BY users.display_name NULLS LAST, users.email`,
    [companyId, typeId, window.start],
  );

  const rows: CycleCloseRow[] = balances.rows.map((row) => {
    const unused = roundDays(
      Number(row.entitled_days) -
        Number(row.days_used) -
        Number(row.pending_days ?? 0),
    );
    const split = splitCarry(unused, cap);
    return {
      userId: row.user_id,
      displayName: row.display_name?.trim() || row.email,
      email: row.email,
      unused: Math.max(0, unused),
      carried: split.carried,
      forfeited: split.forfeited,
      expiresOn: split.carried > 0 ? expiresOn : null,
      balanceId: row.balance_id,
      cycleStart: asIsoDate(row.cycle_start) ?? window.start,
      cycleEnd: asIsoDate(row.cycle_end) ?? window.end,
    };
  });

  return {
    ok: true,
    preview: {
      typeId: type.id,
      typeName: type.name,
      cycle: cycleYear,
      cycleStart: window.start,
      cycleEnd: window.end,
      cap,
      expiryMonths,
      closed: (closed.rowCount ?? 0) > 0,
      rows,
    },
  };
}

export async function closeCycle(
  input: {
    companyId: number;
    typeId: number;
    cycleYear: number;
    actorUserId: number;
    asOf?: string;
  },
  executor: Queryable = pool,
): Promise<
  | { ok: true; preview: CycleClosePreview }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  const asOf = input.asOf ?? todayInSast();
  const previewed = await previewCycleClose(
    input.companyId,
    input.typeId,
    input.cycleYear,
    executor,
  );
  if (!previewed.ok) return previewed;
  const preview = previewed.preview;
  if (preview.closed) {
    return {
      ok: false,
      status: 409,
      error: "This cycle has already been closed",
    };
  }
  if (asOf <= preview.cycleEnd) {
    return {
      ok: false,
      status: 400,
      error: "This cycle has not ended yet",
    };
  }

  const nextStart = addCalendarDays(preview.cycleEnd, 1);
  const client =
    "query" in executor && "release" in executor
      ? (executor as PoolClient)
      : await pool.connect();
  const ownsClient = client !== executor;

  try {
    if (ownsClient) await client.query("BEGIN");

    try {
      await client.query(
        `INSERT INTO cycle_closes (
           company_id, leave_type_id, cycle_start, closed_by_user_id, summary
         )
         VALUES ($1, $2, $3::date, $4, $5::jsonb)`,
        [
          input.companyId,
          input.typeId,
          preview.cycleStart,
          input.actorUserId,
          JSON.stringify({
            cycle: preview.cycle,
            typeName: preview.typeName,
            cap: preview.cap,
            expiryMonths: preview.expiryMonths,
            rows: preview.rows.map((row) => ({
              userId: row.userId,
              displayName: row.displayName,
              unused: row.unused,
              carried: row.carried,
              forfeited: row.forfeited,
              expiresOn: row.expiresOn,
            })),
          }),
        ],
      );
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        if (ownsClient) await client.query("ROLLBACK");
        return {
          ok: false,
          status: 409,
          error: "This cycle has already been closed",
        };
      }
      throw error;
    }

    for (const row of preview.rows) {
      if (row.forfeited > 0) {
        const wrote = await insertBalanceEntry(client, {
          companyId: input.companyId,
          balanceId: row.balanceId,
          kind: "expire",
          days: -row.forfeited,
          effectiveOn: preview.cycleEnd,
          expiresOn: preview.cycleEnd,
          note: `Forfeited at ${preview.cycle} close`,
          createdByUserId: input.actorUserId,
        });
        if (wrote) {
          await client.query(
            `UPDATE leave_balances
             SET entitled_days = GREATEST(0, entitled_days - $2),
                 days_remaining = GREATEST(0, days_remaining - $2)
             WHERE id = $1`,
            [row.balanceId, row.forfeited],
          );
        }
      }

      if (row.carried > 0) {
        await syncUserCycleBalances(
          row.userId,
          input.companyId,
          client,
          nextStart,
          input.typeId,
        );
        const next = await client.query<{ id: number }>(
          `SELECT id
           FROM leave_balances
           WHERE user_id = $1
             AND company_id = $2
             AND leave_type_id = $3
             AND cycle_start = $4::date
           LIMIT 1`,
          [row.userId, input.companyId, input.typeId, nextStart],
        );
        const nextId = next.rows[0]?.id;
        if (nextId) {
          const wrote = await insertBalanceEntry(client, {
            companyId: input.companyId,
            balanceId: nextId,
            kind: "carry_in",
            days: row.carried,
            effectiveOn: nextStart,
            expiresOn: row.expiresOn,
            note: `Carried from ${preview.cycle}`,
            createdByUserId: input.actorUserId,
          });
          if (wrote) {
            await client.query(
              `UPDATE leave_balances
               SET entitled_days = entitled_days + $2,
                   days_remaining = days_remaining + $2
               WHERE id = $1`,
              [nextId, row.carried],
            );
          }
        }
      }
    }

    if (ownsClient) await client.query("COMMIT");
    return { ok: true, preview: { ...preview, closed: true } };
  } catch (error) {
    if (ownsClient) await client.query("ROLLBACK");
    throw error;
  } finally {
    if (ownsClient) client.release();
  }
}

export async function runCarryExpiry(
  asOf: string = todayInSast(),
  executor: Queryable = pool,
): Promise<{ expired: number; reminders: number }> {
  const due = await executor.query<{
    balance_id: number;
    company_id: number;
    user_id: number;
    email: string;
    display_name: string | null;
    expires_on: string | Date;
  }>(
    `SELECT DISTINCT leave_balances.id AS balance_id,
            leave_balances.company_id,
            leave_balances.user_id,
            users.email,
            users.display_name,
            entries.expires_on
     FROM leave_balance_entries AS entries
     JOIN leave_balances
       ON leave_balances.id = entries.balance_id
     JOIN users
       ON users.id = leave_balances.user_id
     WHERE entries.kind = 'carry_in'
       AND entries.expires_on IS NOT NULL
       AND entries.expires_on <= $1::date
       AND users.status = 'active'`,
    [asOf],
  );

  let expired = 0;
  for (const row of due.rows) {
    const expiresOn = asIsoDate(row.expires_on);
    if (!expiresOn) continue;
    const leftover = remainingCarryBuckets(
      await loadEntries(executor, row.balance_id),
    ).filter((bucket) => bucket.expiresOn === expiresOn);
    const amount = roundDays(
      leftover.reduce((sum, bucket) => sum + bucket.remaining, 0),
    );
    if (amount <= 0) continue;
    const wrote = await insertBalanceEntry(executor, {
      companyId: row.company_id,
      balanceId: row.balance_id,
      kind: "expire",
      days: -amount,
      effectiveOn: expiresOn,
      expiresOn,
      note: `Carried leave expired ${expiresOn}`,
    });
    if (!wrote) continue;
    await executor.query(
      `UPDATE leave_balances
       SET entitled_days = GREATEST(0, entitled_days - $2),
           days_remaining = GREATEST(0, days_remaining - $2)
       WHERE id = $1`,
      [row.balance_id, amount],
    );
    expired += 1;
  }

  const reminderDate = addCalendarDays(asOf, 30);
  const upcoming = await executor.query<{
    company_id: number;
    user_id: number;
    email: string;
    display_name: string | null;
    expires_on: string | Date;
    balance_id: number;
  }>(
    `SELECT DISTINCT leave_balances.company_id,
            leave_balances.user_id,
            users.email,
            users.display_name,
            entries.expires_on,
            leave_balances.id AS balance_id
     FROM leave_balance_entries AS entries
     JOIN leave_balances
       ON leave_balances.id = entries.balance_id
     JOIN users
       ON users.id = leave_balances.user_id
     WHERE entries.kind = 'carry_in'
       AND entries.expires_on = $1::date
       AND users.status = 'active'`,
    [reminderDate],
  );

  let reminders = 0;
  const client =
    "release" in executor ? (executor as PoolClient) : await pool.connect();
  const ownsClient = client !== executor;
  try {
    if (ownsClient) await client.query("BEGIN");
    for (const row of upcoming.rows) {
      const leftover = remainingCarryBuckets(
        await loadEntries(client, row.balance_id),
        reminderDate,
      );
      const amount = roundDays(
        leftover.reduce((sum, bucket) => sum + bucket.remaining, 0),
      );
      if (amount <= 0) continue;
      const expiresOn = asIsoDate(row.expires_on) ?? reminderDate;
      const existing = await client.query(
        `SELECT 1
         FROM notifications
         WHERE company_id = $1
           AND user_id = $2
           AND category = 'reminder'
           AND title = 'Carried leave expires soon'
           AND body LIKE $3
         LIMIT 1`,
        [row.company_id, row.user_id, `%${expiresOn}%`],
      );
      if ((existing.rowCount ?? 0) > 0) continue;
      await enqueueNotification(client, {
        companyId: row.company_id,
        userId: row.user_id,
        category: "reminder",
        title: "Carried leave expires soon",
        body: `${amount} carried day${amount === 1 ? "" : "s"} expire on ${expiresOn}.`,
        linkPath: "/",
        email: row.email,
        template: "carry-expiry-reminder",
        payload: {
          text: `${amount} carried day${amount === 1 ? "" : "s"} expire on ${expiresOn}.`,
          html: `<p>${amount} carried day${amount === 1 ? "" : "s"} expire on ${expiresOn}.</p>`,
        },
      });
      reminders += 1;
    }
    if (ownsClient) await client.query("COMMIT");
  } catch (error) {
    if (ownsClient) await client.query("ROLLBACK");
    throw error;
  } finally {
    if (ownsClient) client.release();
  }

  return { expired, reminders };
}
