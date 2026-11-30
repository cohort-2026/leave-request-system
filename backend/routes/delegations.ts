import { Router } from "express";
import { pool } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const delegationsRouter = Router();

type DelegationRow = {
  id: number;
  delegate_user_id: number;
  delegate_name: string;
  delegate_role?: string;
  starts_on: string;
  ends_on: string;
};

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function toPublicDelegation(row: DelegationRow) {
  return {
    id: row.id,
    delegateUserId: row.delegate_user_id,
    delegateName: row.delegate_name,
    ...(row.delegate_role ? { delegateRole: row.delegate_role } : {}),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
  };
}

delegationsRouter.get(
  "/delegations",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const [delegations, eligibleDelegates] = await Promise.all([
      pool.query<DelegationRow>(
        `SELECT d.id,
                d.delegate_user_id,
                COALESCE(u.display_name, u.email) AS delegate_name,
                d.starts_on::TEXT AS starts_on,
                d.ends_on::TEXT AS ends_on
         FROM approver_delegations AS d
         JOIN users AS u
           ON u.id = d.delegate_user_id
          AND u.company_id = d.company_id
         WHERE d.company_id = $1
           AND d.manager_user_id = $2
         ORDER BY d.starts_on, d.id`,
        [companyId, req.user!.id],
      ),
      pool.query<{ id: number; name: string; role: string }>(
        `SELECT id, COALESCE(display_name, email) AS name, role
         FROM users
         WHERE company_id = $1
           AND status = 'active'
           AND role IN ('manager', 'company_admin')
           AND id <> $2
         ORDER BY name`,
        [companyId, req.user!.id],
      ),
    ]);

    res.json({
      delegations: delegations.rows.map(toPublicDelegation),
      eligibleDelegates: eligibleDelegates.rows.map((user) => ({
        id: user.id,
        name: user.name,
        role: user.role,
      })),
    });
  },
);

delegationsRouter.post(
  "/delegations",
  requireAuth,
  requireRole("manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const body: unknown = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      res.status(400).json({ error: "Invalid delegation" });
      return;
    }

    const values = body as Record<string, unknown>;
    const delegateUserId = values.delegateUserId;
    const startsOn = values.startsOn;
    const endsOn = values.endsOn;
    if (
      typeof delegateUserId !== "number" ||
      !Number.isSafeInteger(delegateUserId) ||
      delegateUserId <= 0 ||
      !isCalendarDate(startsOn) ||
      !isCalendarDate(endsOn) ||
      startsOn > endsOn
    ) {
      res.status(400).json({ error: "Provide a delegate and a valid date range" });
      return;
    }
    if (delegateUserId === req.user!.id) {
      res.status(400).json({ error: "You cannot delegate to yourself" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const eligible = await client.query<{ id: number; name: string }>(
        `SELECT id, COALESCE(display_name, email) AS name
         FROM users
         WHERE id = $1
           AND company_id = $2
           AND status = 'active'
           AND role IN ('manager', 'company_admin')
         FOR UPDATE`,
        [delegateUserId, companyId],
      );
      if (!eligible.rows[0]) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "Choose an active manager or HR reviewer" });
        return;
      }

      const delegateUnavailable = await client.query(
        `SELECT 1
         WHERE EXISTS (
           SELECT 1
           FROM approver_delegations AS away
           WHERE away.company_id = $1
             AND away.manager_user_id = $2
             AND daterange(away.starts_on, away.ends_on, '[]')
                 && daterange($3::date, $4::date, '[]')
         )
         OR EXISTS (
           SELECT 1
           FROM leave_requests AS lr
           WHERE lr.company_id = $1
             AND lr.employee_user_id = $2
             AND lr.status IN ('pending', 'pending_hr', 'approved')
             AND lr.start_date <= $4::date
             AND lr.end_date >= $3::date
         )`,
        [companyId, delegateUserId, startsOn, endsOn],
      );
      if (delegateUnavailable.rows[0]) {
        await client.query("ROLLBACK");
        res.status(409).json({
          error: "This delegate is already away during part of that date range",
        });
        return;
      }

      const inserted = await client.query<
        Pick<DelegationRow, "id" | "delegate_user_id" | "starts_on" | "ends_on">
      >(
        `INSERT INTO approver_delegations (
           company_id, manager_user_id, delegate_user_id, starts_on, ends_on
         )
         VALUES ($1, $2, $3, $4::date, $5::date)
         RETURNING id,
                   delegate_user_id,
                   starts_on::TEXT AS starts_on,
                   ends_on::TEXT AS ends_on`,
        [companyId, req.user!.id, delegateUserId, startsOn, endsOn],
      );
      await client.query("COMMIT");
      res.status(201).json(
        toPublicDelegation({
          ...inserted.rows[0],
          delegate_name: eligible.rows[0].name,
        }),
      );
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23P01"
      ) {
        res.status(409).json({
          error: "You already have a delegation that overlaps those dates",
        });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  },
);
