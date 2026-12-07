import { Router } from "express";
import { grantLeaveTypeBalances } from "../leave/balances.js";
import { eligibilityDate, isEligibleOn } from "../leave/cycles.js";
import { todayInSast } from "../leave/todayInSast.js";
import { pool } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const leaveTypesRouter = Router();
export const adminLeaveTypesRouter = Router();

const MAX_NAME_LEN = 80;
const MAX_INT = 2_147_483_647;
export const LEAVE_TYPE_COLOURS = [
  "violet",
  "rose",
  "amber",
  "sky",
  "slate",
  "teal",
] as const;
const DEFAULT_LEAVE_TYPE_COLOUR = "teal";

type LeaveTypeColour = (typeof LEAVE_TYPE_COLOURS)[number];

type LeaveTypeRow = {
  id: number;
  name: string;
  default_days: number;
  has_balance: boolean;
  cycle_months: number | null;
  colour: string | null;
  allowance_period: string;
  is_active: boolean;
  allow_backdate: boolean;
  requires_document_after_days: number | null;
  ignores_blocks: boolean;
  cycle_kind: string;
  accrual: string;
  eligible_after_months: number;
  carry_over_cap: number | string;
  carry_over_expiry_months: number;
};

type LeaveTypeFields = {
  name?: string;
  defaultDays?: number;
  hasBalance?: boolean;
  cycleMonths?: number | null;
  colour?: LeaveTypeColour;
  isActive?: boolean;
  allowBackdate?: boolean;
  requiresDocumentAfterDays?: number | null;
  ignoresBlocks?: boolean;
  carryOverCap?: number;
  carryOverExpiryMonths?: number;
};

function toPublicLeaveType(row: LeaveTypeRow) {
  return {
    id: row.id,
    name: row.name,
    defaultDays: row.default_days,
    hasBalance: row.has_balance,
    cycleMonths: row.cycle_months,
    colour: row.colour,
    allowancePeriod: row.allowance_period,
    isActive: row.is_active,
    allowBackdate: row.allow_backdate,
    requiresDocumentAfterDays: row.requires_document_after_days,
    ignoresBlocks: row.ignores_blocks,
    cycleKind: row.cycle_kind,
    accrual: row.accrual,
    eligibleAfterMonths: row.eligible_after_months,
    carryOverCap: Number(row.carry_over_cap ?? 0),
    carryOverExpiryMonths: row.carry_over_expiry_months ?? 0,
  };
}

const LEAVE_TYPE_SELECT = `id, name, default_days, has_balance, cycle_months,
       colour,
       COALESCE(allowance_period, 'annual') AS allowance_period,
       COALESCE(is_active, true) AS is_active,
       allow_backdate,
       requires_document_after_days,
       COALESCE(ignores_blocks, false) AS ignores_blocks,
       COALESCE(cycle_kind, 'calendar') AS cycle_kind,
       COALESCE(accrual, 'upfront') AS accrual,
       COALESCE(eligible_after_months, 0) AS eligible_after_months,
       COALESCE(carry_over_cap, 0) AS carry_over_cap,
       COALESCE(carry_over_expiry_months, 0) AS carry_over_expiry_months`;

function isLeaveTypeColour(value: unknown): value is LeaveTypeColour {
  return (
    typeof value === "string" &&
    (LEAVE_TYPE_COLOURS as readonly string[]).includes(value)
  );
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_INT
  );
}

function isNonNegativeDayCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_INT &&
    Math.round(value * 10) === value * 10
  );
}

function isPositiveInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_INT
  );
}

function hasOwn(values: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

function parseLeaveTypeBody(
  body: unknown,
  mode: "create" | "patch",
): { ok: true; value: LeaveTypeFields } | { ok: false; error: string } {
  const values = asObject(body);
  if (!values) {
    return { ok: false, error: "Invalid leave type" };
  }

  const fields: LeaveTypeFields = {};

  if (hasOwn(values, "name")) {
    const name = asNonEmptyString(values.name);
    if (!name) {
      return { ok: false, error: "Leave type name required" };
    }
    if (name.length > MAX_NAME_LEN) {
      return {
        ok: false,
        error: "Leave type name must be 80 characters or fewer",
      };
    }
    fields.name = name;
  }

  if (hasOwn(values, "defaultDays")) {
    if (!isNonNegativeInteger(values.defaultDays)) {
      return {
        ok: false,
        error: "Default days must be a non-negative integer",
      };
    }
    fields.defaultDays = values.defaultDays;
  }

  if (hasOwn(values, "hasBalance")) {
    if (typeof values.hasBalance !== "boolean") {
      return { ok: false, error: "Balance flag must be a boolean" };
    }
    fields.hasBalance = values.hasBalance;
  }

  if (hasOwn(values, "cycleMonths")) {
    if (values.cycleMonths === null) {
      fields.cycleMonths = null;
    } else if (!isPositiveInteger(values.cycleMonths)) {
      return {
        ok: false,
        error: "Cycle months must be a positive integer or null",
      };
    } else {
      fields.cycleMonths = values.cycleMonths;
    }
  }

  if (hasOwn(values, "colour") || hasOwn(values, "color")) {
    const colour = hasOwn(values, "colour") ? values.colour : values.color;
    if (!isLeaveTypeColour(colour)) {
      return {
        ok: false,
        error: "Colour must be violet, rose, amber, sky, slate, or teal",
      };
    }
    fields.colour = colour;
  }

  if (hasOwn(values, "isActive")) {
    if (typeof values.isActive !== "boolean") {
      return { ok: false, error: "Active flag must be a boolean" };
    }
    fields.isActive = values.isActive;
  }

  if (hasOwn(values, "allowBackdate")) {
    if (typeof values.allowBackdate !== "boolean") {
      return { ok: false, error: "Allow backdate must be a boolean" };
    }
    fields.allowBackdate = values.allowBackdate;
  }

  if (hasOwn(values, "requiresDocumentAfterDays")) {
    if (values.requiresDocumentAfterDays === null) {
      fields.requiresDocumentAfterDays = null;
    } else if (!isNonNegativeInteger(values.requiresDocumentAfterDays)) {
      return {
        ok: false,
        error: "Document-after days must be a non-negative integer or null",
      };
    } else {
      fields.requiresDocumentAfterDays = values.requiresDocumentAfterDays;
    }
  }

  if (hasOwn(values, "ignoresBlocks")) {
    if (typeof values.ignoresBlocks !== "boolean") {
      return { ok: false, error: "Ignore-blocks flag must be a boolean" };
    }
    fields.ignoresBlocks = values.ignoresBlocks;
  }

  if (hasOwn(values, "carryOverCap")) {
    if (!isNonNegativeDayCount(values.carryOverCap)) {
      return {
        ok: false,
        error: "Carry-over cap must be a non-negative number of days",
      };
    }
    fields.carryOverCap = values.carryOverCap;
  }

  if (hasOwn(values, "carryOverExpiryMonths")) {
    if (!isNonNegativeInteger(values.carryOverExpiryMonths)) {
      return {
        ok: false,
        error: "Carry-over expiry months must be a non-negative integer",
      };
    }
    fields.carryOverExpiryMonths = values.carryOverExpiryMonths;
  }

  if (mode === "create") {
    if (fields.name === undefined) {
      return { ok: false, error: "Leave type name required" };
    }
    if (fields.defaultDays === undefined) {
      return { ok: false, error: "Default days required" };
    }
    return { ok: true, value: fields };
  }

  if (
    fields.name === undefined &&
    fields.defaultDays === undefined &&
    fields.hasBalance === undefined &&
    fields.cycleMonths === undefined &&
    fields.colour === undefined &&
    fields.isActive === undefined &&
    fields.allowBackdate === undefined &&
    fields.requiresDocumentAfterDays === undefined &&
    fields.ignoresBlocks === undefined &&
    fields.carryOverCap === undefined &&
    fields.carryOverExpiryMonths === undefined
  ) {
    return { ok: false, error: "Provide at least one leave type field" };
  }
  if (
    fields.cycleMonths === null &&
    fields.hasBalance !== false &&
    fields.name?.toLocaleLowerCase() !== "unpaid"
  ) {
    return { ok: false, error: "Cycle months required for a balanced leave type" };
  }

  return { ok: true, value: fields };
}

function isLeaveTypeNameConflict(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "23505"
  );
}

leaveTypesRouter.get(
  "/",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    const result = await pool.query<LeaveTypeRow>(
      `SELECT ${LEAVE_TYPE_SELECT}
       FROM leave_types
       WHERE company_id = $1
         AND COALESCE(is_active, true) = true
       ORDER BY LOWER(name), id`,
      [companyId],
    );

    const employeeUserIdValue = req.query.employeeUserId;
    const employeeUserId =
      employeeUserIdValue === undefined || employeeUserIdValue === ""
        ? req.user!.id
        : Number(employeeUserIdValue);
    const asOf = todayInSast();
    const startResult = await pool.query<{
      employment_start_date: string | Date | null;
      company_id: number | null;
    }>(
      `SELECT employment_start_date, company_id
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [Number.isInteger(employeeUserId) && employeeUserId > 0
        ? employeeUserId
        : req.user!.id],
    );
    const employee = startResult.rows[0];
    const employmentStart =
      employee && employee.company_id === companyId
        ? typeof employee.employment_start_date === "string"
          ? employee.employment_start_date.slice(0, 10)
          : employee.employment_start_date instanceof Date
            ? employee.employment_start_date.toISOString().slice(0, 10)
            : asOf
        : asOf;

    const leaveTypes = [];
    const unavailableTypes = [];
    for (const row of result.rows) {
      const availableFrom = eligibilityDate(
        employmentStart,
        row.eligible_after_months,
      );
      if (!isEligibleOn(employmentStart, row.eligible_after_months, asOf)) {
        unavailableTypes.push({
          id: row.id,
          name: row.name,
          colour: row.colour,
          availableFrom,
        });
        continue;
      }
      leaveTypes.push(toPublicLeaveType(row));
    }

    res.json({ leaveTypes, unavailableTypes });
  },
);

adminLeaveTypesRouter.get(
  "/",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    const result = await pool.query<LeaveTypeRow>(
      `SELECT ${LEAVE_TYPE_SELECT}
       FROM leave_types
       WHERE company_id = $1
       ORDER BY LOWER(name), id`,
      [companyId],
    );

    res.json({ leaveTypes: result.rows.map(toPublicLeaveType) });
  },
);

adminLeaveTypesRouter.post(
  "/",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    const parsed = parseLeaveTypeBody(req.body, "create");
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const name = parsed.value.name!;
    const isUnpaid = name.toLocaleLowerCase() === "unpaid";
    const hasBalance = isUnpaid ? false : (parsed.value.hasBalance ?? true);
    const defaultDays = hasBalance ? parsed.value.defaultDays! : 0;
    const cycleMonths = hasBalance
      ? (parsed.value.cycleMonths ?? 12)
      : null;
    const colour = parsed.value.colour ?? DEFAULT_LEAVE_TYPE_COLOUR;
    const isActive = parsed.value.isActive ?? true;
    const allowBackdate = parsed.value.allowBackdate ?? false;
    const requiresDocumentAfterDays =
      parsed.value.requiresDocumentAfterDays ?? null;
    const lowerName = name.toLocaleLowerCase();
    const ignoresBlocks =
      parsed.value.ignoresBlocks ??
      (lowerName === "sick" || lowerName === "family responsibility");

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<LeaveTypeRow>(
        `INSERT INTO leave_types (
           company_id, name, default_days, has_balance, cycle_months,
           colour, allowance_period, is_active, allow_backdate,
           requires_document_after_days, ignores_blocks,
           cycle_kind, accrual, eligible_after_months,
           carry_over_cap, carry_over_expiry_months
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'annual', $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING ${LEAVE_TYPE_SELECT}`,
        [
          companyId,
          name,
          defaultDays,
          hasBalance,
          cycleMonths,
          colour,
          isActive,
          allowBackdate,
          requiresDocumentAfterDays,
          ignoresBlocks,
          lowerName === "sick" ? "months_36" : "calendar",
          "upfront",
          lowerName === "family responsibility" ? 4 : 0,
          parsed.value.carryOverCap ?? (lowerName === "annual" ? 5 : 0),
          parsed.value.carryOverExpiryMonths ?? (lowerName === "annual" ? 6 : 0),
        ],
      );
      const row = result.rows[0];
      await grantLeaveTypeBalances(companyId, row.id, client);
      await client.query("COMMIT");
      res.status(201).json({ leaveType: toPublicLeaveType(row) });
    } catch (err) {
      await client.query("ROLLBACK");
      if (isLeaveTypeNameConflict(err)) {
        res.status(409).json({
          error: "A leave type with this name already exists",
        });
        return;
      }
      throw err;
    } finally {
      client.release();
    }
  },
);

adminLeaveTypesRouter.patch(
  "/:id",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) {
      return;
    }

    const id = Number(req.params.id);
    if (!isPositiveInteger(id)) {
      res.status(400).json({ error: "Invalid leave type id" });
      return;
    }

    const parsed = parseLeaveTypeBody(req.body, "patch");
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const assignments: string[] = [];
    const parameters: Array<string | number | boolean | null> = [id, companyId];
    const fields = parsed.value;
    const isUnpaid = fields.name?.toLocaleLowerCase() === "unpaid";

    let nameParameter: string | null = null;
    if (fields.name !== undefined) {
      parameters.push(fields.name);
      nameParameter = `$${parameters.length}`;
      assignments.push(`name = $${parameters.length}`);
    }
    if (isUnpaid) {
      assignments.push("default_days = 0");
    } else if (fields.defaultDays !== undefined) {
      parameters.push(fields.defaultDays);
      assignments.push(`default_days = $${parameters.length}`);
    }
    const nameExpression = nameParameter ?? "name";
    const hasBalance = isUnpaid ? false : fields.hasBalance;
    if (hasBalance !== undefined) {
      parameters.push(hasBalance);
      assignments.push(
        `has_balance = CASE WHEN LOWER(${nameExpression}) = 'unpaid' THEN false ELSE $${parameters.length} END`,
      );
      if (fields.cycleMonths === undefined) {
        assignments.push(
          hasBalance
            ? `cycle_months = CASE WHEN LOWER(${nameExpression}) = 'unpaid' THEN NULL ELSE COALESCE(cycle_months, 12) END`
            : "cycle_months = NULL",
        );
      }
    } else if (isUnpaid) {
      assignments.push("has_balance = false");
      assignments.push("cycle_months = NULL");
    }
    if (fields.cycleMonths !== undefined) {
      parameters.push(isUnpaid ? null : fields.cycleMonths);
      assignments.push(
        `cycle_months = CASE WHEN LOWER(${nameExpression}) = 'unpaid' THEN NULL ELSE $${parameters.length} END`,
      );
    }
    if (fields.colour !== undefined) {
      parameters.push(fields.colour);
      assignments.push(`colour = $${parameters.length}`);
    }
    if (fields.isActive !== undefined) {
      parameters.push(fields.isActive);
      assignments.push(`is_active = $${parameters.length}`);
    }
    if (fields.allowBackdate !== undefined) {
      parameters.push(fields.allowBackdate);
      assignments.push(`allow_backdate = $${parameters.length}`);
    }
    if (fields.requiresDocumentAfterDays !== undefined) {
      parameters.push(fields.requiresDocumentAfterDays);
      assignments.push(
        `requires_document_after_days = $${parameters.length}`,
      );
    }
    if (fields.ignoresBlocks !== undefined) {
      parameters.push(fields.ignoresBlocks);
      assignments.push(`ignores_blocks = $${parameters.length}`);
    }
    if (fields.carryOverCap !== undefined) {
      parameters.push(fields.carryOverCap);
      assignments.push(`carry_over_cap = $${parameters.length}`);
    }
    if (fields.carryOverExpiryMonths !== undefined) {
      parameters.push(fields.carryOverExpiryMonths);
      assignments.push(`carry_over_expiry_months = $${parameters.length}`);
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query<LeaveTypeRow>(
        `UPDATE leave_types
         SET ${assignments.join(", ")}
         WHERE id = $1 AND company_id = $2
         RETURNING ${LEAVE_TYPE_SELECT}`,
        parameters,
      );
      const row = updated.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Leave type not found" });
        return;
      }
      if (row.is_active) {
        await grantLeaveTypeBalances(companyId, row.id, client);
      }
      await client.query("COMMIT");
      res.json({ leaveType: toPublicLeaveType(row) });
    } catch (err) {
      await client.query("ROLLBACK");
      if (isLeaveTypeNameConflict(err)) {
        res.status(409).json({
          error: "A leave type with this name already exists",
        });
        return;
      }
      throw err;
    } finally {
      client.release();
    }
  },
);
