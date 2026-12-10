import { Router } from "express";
import { pool } from "../db.js";
import {
  requireAuth,
  requireRole,
  type AuthedUser,
} from "../middleware/auth.js";
import { listBalances } from "../leave/balances.js";
import { isIsoDate } from "../leave/cycles.js";
import { insertBalanceEntry, syncUserCycleBalances } from "../leave/ledger.js";
import { todayInSast } from "../leave/todayInSast.js";
import { toPublicUser, type UserRow } from "../session.js";
import { requireCompanyId, sameCompanyId } from "../tenancy.js";

export const usersRouter = Router();

const NOT_ALLOWED = "You are not allowed to do that";
const UNKNOWN_ROLE = "Unknown role";
const SELF_ROLE = "You cannot change your own role";
const LAST_ADMIN = "Cannot demote the last company admin";

const ASSIGNABLE_ROLES = ["staff", "manager", "company_admin"] as const;
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

type PublicUserRow = Pick<
  UserRow,
  | "id"
  | "email"
  | "role"
  | "display_name"
  | "status"
  | "company_name"
  | "company_id"
> &
  Partial<
    Pick<
      UserRow,
      | "department_id"
      | "department_name"
      | "employment_start_date"
      | "position"
      | "employee_number"
      | "deactivated_at"
    >
  >;

const USER_PUBLIC_SELECT = `users.id, users.email, users.role, users.display_name,
            users.status, users.company_name, users.company_id,
            users.department_id, departments.name AS department_name,
            users.employment_start_date, users.position, users.employee_number,
            users.deactivated_at`;

function isAssignableRole(value: unknown): value is AssignableRole {
  return (
    typeof value === "string" &&
    (ASSIGNABLE_ROLES as readonly string[]).includes(value)
  );
}

function canReadUser(
  actor: AuthedUser,
  row: Pick<UserRow, "id" | "role" | "company_id">,
): boolean {
  if (actor.id === row.id) {
    return true;
  }
  if (actor.role === "platform") {
    return true;
  }
  if (actor.role === "staff") {
    return false;
  }
  if (
    (actor.role === "manager" || actor.role === "company_admin") &&
    sameCompanyId(actor.company_id, row.company_id)
  ) {
    return true;
  }
  return false;
}

usersRouter.get("/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }

  const result = await pool.query<PublicUserRow>(
    `SELECT ${USER_PUBLIC_SELECT}
     FROM users
     LEFT JOIN departments
       ON departments.id = users.department_id
      AND departments.company_id = users.company_id
     WHERE users.id = $1
     LIMIT 1`,
    [id],
  );
  const row = result.rows[0];

  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }

  if (!canReadUser(req.user!, row)) {
    res.status(403).json({ error: "You are not allowed to do that" });
    return;
  }

  res.json(toPublicUser(row));
});

usersRouter.patch(
  "/:id/role",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actor = req.user!;
    const actorCompanyId = requireCompanyId(actor, res);
    if (actorCompanyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    if (!isAssignableRole(req.body?.role)) {
      res.status(400).json({ error: UNKNOWN_ROLE });
      return;
    }
    const nextRole: AssignableRole = req.body.role;

    const result = await changeCompanyUserRole({
      actorId: actor.id,
      actorCompanyId,
      targetId: id,
      nextRole,
    });

    if (result.ok === false) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json(toPublicUser(result.user));
  },
);

usersRouter.patch(
  "/:id/department",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actorCompanyId = requireCompanyId(req.user, res);
    if (actorCompanyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    const departmentIdValue = req.body?.departmentId;
    if (
      departmentIdValue !== null &&
      !isPositiveInteger(departmentIdValue)
    ) {
      res.status(400).json({ error: "Invalid department id" });
      return;
    }
    const departmentId: number | null = departmentIdValue;

    const user = await pool.query<Pick<UserRow, "id" | "company_id">>(
      `SELECT id, company_id
       FROM users
       WHERE id = $1`,
      [id],
    );
    const target = user.rows[0];
    if (!target) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!sameCompanyId(target.company_id, actorCompanyId)) {
      res.status(403).json({ error: NOT_ALLOWED });
      return;
    }

    if (departmentId !== null) {
      const department = await pool.query(
        `SELECT id
         FROM departments
         WHERE id = $1 AND company_id = $2`,
        [departmentId, actorCompanyId],
      );
      if (department.rowCount === 0) {
        res.status(400).json({ error: "Department must belong to your company" });
        return;
      }
    }

    const updated = await pool.query<PublicUserRow>(
      `UPDATE users
       SET department_id = $1
       WHERE id = $2 AND company_id = $3
       RETURNING id, email, role, display_name, status, company_name,
         company_id, department_id, employment_start_date, position,
         employee_number, deactivated_at,
         (SELECT departments.name
          FROM departments
          WHERE departments.id = users.department_id
            AND departments.company_id = users.company_id) AS department_name`,
      [departmentId, id, actorCompanyId],
    );
    if (updated.rowCount === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    res.json(toPublicUser(updated.rows[0]));
  },
);

usersRouter.patch(
  "/:id",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actorCompanyId = requireCompanyId(req.user, res);
    if (actorCompanyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    const assignments: string[] = [];
    const parameters: Array<string | number | null> = [];
    const startValue = req.body?.employmentStartDate;
    if (startValue !== undefined) {
      if (typeof startValue !== "string" || !isIsoDate(startValue)) {
        res.status(400).json({ error: "employmentStartDate must be YYYY-MM-DD" });
        return;
      }
      parameters.push(startValue);
      assignments.push(`employment_start_date = $${parameters.length}::date`);
    }
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "position")) {
      const position =
        req.body.position === null || req.body.position === ""
          ? null
          : typeof req.body.position === "string"
            ? req.body.position.trim()
            : null;
      if (req.body.position != null && position === null) {
        res.status(400).json({ error: "position must be text" });
        return;
      }
      parameters.push(position);
      assignments.push(`position = $${parameters.length}`);
    }
    if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "employeeNumber")) {
      const employeeNumber =
        req.body.employeeNumber === null || req.body.employeeNumber === ""
          ? null
          : typeof req.body.employeeNumber === "string"
            ? req.body.employeeNumber.trim()
            : null;
      if (req.body.employeeNumber != null && employeeNumber === null) {
        res.status(400).json({ error: "employeeNumber must be text" });
        return;
      }
      parameters.push(employeeNumber);
      assignments.push(`employee_number = $${parameters.length}`);
    }
    if (assignments.length === 0) {
      res.status(400).json({ error: "Provide a field to update" });
      return;
    }

    const user = await pool.query<Pick<UserRow, "id" | "company_id" | "role">>(
      `SELECT id, company_id, role
       FROM users
       WHERE id = $1`,
      [id],
    );
    const target = user.rows[0];
    if (!target) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!sameCompanyId(target.company_id, actorCompanyId)) {
      res.status(403).json({ error: NOT_ALLOWED });
      return;
    }
    if (target.role === "platform") {
      res.status(403).json({ error: NOT_ALLOWED });
      return;
    }

    parameters.push(id, actorCompanyId);
    const updated = await pool.query<PublicUserRow>(
      `UPDATE users
       SET ${assignments.join(", ")}
       WHERE id = $${parameters.length - 1} AND company_id = $${parameters.length}
       RETURNING id, email, role, display_name, status, company_name,
         company_id, department_id, employment_start_date, position,
         employee_number, deactivated_at,
         (SELECT departments.name
          FROM departments
          WHERE departments.id = users.department_id
            AND departments.company_id = users.company_id) AS department_name`,
      parameters,
    );
    if (updated.rowCount === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    res.json(toPublicUser(updated.rows[0]));
  },
);

type ChangeRoleResult =
  | { ok: true; user: PublicUserRow }
  | { ok: false; status: 403 | 404; error: string };

async function changeCompanyUserRole(input: {
  actorId: number;
  actorCompanyId: number;
  targetId: number;
  nextRole: AssignableRole;
}): Promise<ChangeRoleResult> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Lock this company's admins in id order first so two demotes cannot
    // remove the last admin or deadlock on row locks.
    await client.query(
      `SELECT id
       FROM users
       WHERE company_id = $1 AND role = 'company_admin'
       ORDER BY id
       FOR UPDATE`,
      [input.actorCompanyId],
    );

    const found = await client.query<PublicUserRow>(
      `SELECT ${USER_PUBLIC_SELECT}
       FROM users
       LEFT JOIN departments
         ON departments.id = users.department_id
        AND departments.company_id = users.company_id
       WHERE users.id = $1
       LIMIT 1
       FOR UPDATE OF users`,
      [input.targetId],
    );
    const target = found.rows[0];

    if (!target) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "Not found" };
    }

    if (target.id === input.actorId) {
      await client.query("ROLLBACK");
      return { ok: false, status: 403, error: SELF_ROLE };
    }

    if (target.role === "platform") {
      await client.query("ROLLBACK");
      return { ok: false, status: 403, error: NOT_ALLOWED };
    }

    if (!sameCompanyId(target.company_id, input.actorCompanyId)) {
      await client.query("ROLLBACK");
      return { ok: false, status: 403, error: NOT_ALLOWED };
    }

    if (
      target.role === "company_admin" &&
      input.nextRole !== "company_admin"
    ) {
      const admins = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM users
         WHERE company_id = $1 AND role = 'company_admin'`,
        [input.actorCompanyId],
      );
      if (Number(admins.rows[0]?.count) <= 1) {
        await client.query("ROLLBACK");
        return { ok: false, status: 403, error: LAST_ADMIN };
      }
    }

    if (target.role === input.nextRole) {
      await client.query("COMMIT");
      return { ok: true, user: target };
    }

    await client.query(
      `UPDATE users
       SET role = $1
       WHERE id = $2
       RETURNING id, email, role, display_name, status, company_name, company_id`,
      [input.nextRole, input.targetId],
    );
    if (target.role === "manager" && input.nextRole !== "manager") {
      await client.query(
        `UPDATE departments
         SET manager_id = NULL
         WHERE company_id = $1 AND manager_id = $2`,
        [input.actorCompanyId, input.targetId],
      );
    }

    await client.query("COMMIT");
    return { ok: true, user: { ...target, role: input.nextRole } };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

usersRouter.post(
  "/:id/balance-adjustments",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actorCompanyId = requireCompanyId(req.user, res);
    if (actorCompanyId === null) return;

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    const typeId = Number(req.body?.typeId);
    const days = Number(req.body?.days);
    const reason =
      typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!isPositiveInteger(typeId)) {
      res.status(400).json({ error: "Invalid leave type id" });
      return;
    }
    if (!Number.isFinite(days) || days === 0) {
      res.status(400).json({ error: "Days must be a non-zero number" });
      return;
    }
    if (!reason) {
      res.status(400).json({ error: "Reason is required" });
      return;
    }
    if (reason.length > 500) {
      res.status(400).json({ error: "Reason is too long" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<{ id: number; company_id: number | null }>(
        `SELECT id, company_id
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [id],
      );
      const target = found.rows[0];
      if (!target || !sameCompanyId(target.company_id, actorCompanyId)) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Person not found" });
        return;
      }

      const asOf = todayInSast();
      await syncUserCycleBalances(id, actorCompanyId, client, asOf, typeId);
      const balance = await client.query<{
        balance_id: number;
        has_balance: boolean;
      }>(
        `SELECT leave_balances.id AS balance_id,
                leave_types.has_balance
         FROM leave_balances
         JOIN leave_types
           ON leave_types.id = leave_balances.leave_type_id
          AND leave_types.company_id = leave_balances.company_id
         WHERE leave_balances.user_id = $1
           AND leave_balances.company_id = $2
           AND leave_balances.leave_type_id = $3
           AND leave_balances.cycle_start <= $4::date
           AND leave_balances.cycle_end >= $4::date
         LIMIT 1`,
        [id, actorCompanyId, typeId, asOf],
      );
      const row = balance.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Leave type not found" });
        return;
      }
      if (!row.has_balance) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "This leave type does not track a balance" });
        return;
      }

      await insertBalanceEntry(client, {
        companyId: actorCompanyId,
        balanceId: row.balance_id,
        kind: "adjust",
        days,
        effectiveOn: asOf,
        note: reason,
        createdByUserId: req.user!.id,
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const balances = await listBalances(id, actorCompanyId);
    const updated = balances.find((balance) => balance.leaveTypeId === typeId);
    res.json({ balance: updated ?? null });
  },
);

usersRouter.get(
  "/:id/offboarding",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actorCompanyId = requireCompanyId(req.user, res);
    if (actorCompanyId === null) return;

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    const found = await pool.query<
      PublicUserRow & { daily_rate_zar: string | number | null }
    >(
      `SELECT ${USER_PUBLIC_SELECT}, users.daily_rate_zar
       FROM users
       LEFT JOIN departments
         ON departments.id = users.department_id
        AND departments.company_id = users.company_id
       WHERE users.id = $1
       LIMIT 1`,
      [id],
    );
    const row = found.rows[0];
    if (!row || !sameCompanyId(row.company_id, actorCompanyId)) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const balances = await listBalances(id, actorCompanyId);
    const payoutDays = balances
      .filter((balance) => balance.hasBalance)
      .reduce((sum, balance) => sum + (balance.available ?? 0), 0);
    const dailyRate =
      row.daily_rate_zar == null ? null : Number(row.daily_rate_zar);

    res.json({
      user: toPublicUser(row),
      balances,
      payoutDays,
      dailyRateZar: dailyRate,
      estimatedPayoutZar:
        dailyRate == null ? null : Math.round(dailyRate * payoutDays * 100) / 100,
    });
  },
);

usersRouter.post(
  "/:id/deactivate",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actor = req.user!;
    const actorCompanyId = requireCompanyId(actor, res);
    if (actorCompanyId === null) return;

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }
    if (id === actor.id) {
      res.status(403).json({ error: "You cannot deactivate your own account" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT id
         FROM users
         WHERE company_id = $1 AND role = 'company_admin' AND status <> 'inactive'
         ORDER BY id
         FOR UPDATE`,
        [actorCompanyId],
      );
      const found = await client.query<PublicUserRow>(
        `SELECT ${USER_PUBLIC_SELECT}
         FROM users
         LEFT JOIN departments
           ON departments.id = users.department_id
          AND departments.company_id = users.company_id
         WHERE users.id = $1
         LIMIT 1
         FOR UPDATE OF users`,
        [id],
      );
      const target = found.rows[0];
      if (!target) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Not found" });
        return;
      }
      if (
        target.role === "platform" ||
        !sameCompanyId(target.company_id, actorCompanyId)
      ) {
        await client.query("ROLLBACK");
        res.status(403).json({ error: NOT_ALLOWED });
        return;
      }
      if (target.role === "company_admin") {
        const admins = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM users
           WHERE company_id = $1
             AND role = 'company_admin'
             AND status <> 'inactive'`,
          [actorCompanyId],
        );
        if (Number(admins.rows[0]?.count) <= 1) {
          await client.query("ROLLBACK");
          res.status(403).json({ error: LAST_ADMIN });
          return;
        }
      }
      if (target.status === "inactive") {
        await client.query("COMMIT");
        res.json(toPublicUser(target));
        return;
      }

      const updated = await client.query<PublicUserRow>(
        `UPDATE users
         SET status = 'inactive', deactivated_at = NOW()
         WHERE id = $1 AND company_id = $2
         RETURNING id, email, role, display_name, status, company_name,
           company_id, department_id, employment_start_date, position,
           employee_number, deactivated_at,
           (SELECT departments.name
            FROM departments
            WHERE departments.id = users.department_id
              AND departments.company_id = users.company_id) AS department_name`,
        [id, actorCompanyId],
      );
      await client.query("COMMIT");
      res.json(toPublicUser(updated.rows[0]));
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },
);

usersRouter.delete(
  "/:id",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const actor = req.user!;
    const actorCompanyId = requireCompanyId(actor, res);
    if (actorCompanyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid user id" });
      return;
    }

    if (id === actor.id) {
      res.status(403).json({ error: "You cannot delete your own account" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      await client.query(
        `SELECT id
         FROM users
         WHERE company_id = $1 AND role = 'company_admin'
         ORDER BY id
         FOR UPDATE`,
        [actorCompanyId],
      );

      const found = await client.query<Pick<UserRow, "id" | "role" | "company_id">>(
        `SELECT id, role, company_id
         FROM users
         WHERE id = $1
         LIMIT 1
         FOR UPDATE`,
        [id],
      );
      const target = found.rows[0];

      if (!target) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Not found" });
        return;
      }

      if (target.role === "platform" || !sameCompanyId(target.company_id, actorCompanyId)) {
        await client.query("ROLLBACK");
        res.status(403).json({ error: NOT_ALLOWED });
        return;
      }

      if (target.role === "company_admin") {
        const admins = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM users
           WHERE company_id = $1 AND role = 'company_admin'`,
          [actorCompanyId],
        );
        if (Number(admins.rows[0]?.count) <= 1) {
          await client.query("ROLLBACK");
          res.status(403).json({ error: "Cannot delete the last company admin" });
          return;
        }
      }

      await client.query(
        `DELETE FROM users
         WHERE id = $1 AND company_id = $2`,
        [id, actorCompanyId],
      );

      await client.query("COMMIT");
      res.status(204).send();
    } catch (err: unknown) {
      await client.query("ROLLBACK");
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code: string }).code === "23503"
      ) {
        res.status(409).json({
          error: "Cannot delete a user who has leave requests or audit history. Deactivate the user instead.",
        });
        return;
      }
      throw err;
    } finally {
      client.release();
    }
  },
);