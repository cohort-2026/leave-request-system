import { Router } from "express";
import { pool } from "../db.js";
import { listBalanceEntries } from "../leave/ledger.js";
import { listBalances } from "../leave/balances.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId, sameCompanyId } from "../tenancy.js";

export const balancesRouter = Router();

function parsePositiveInteger(value: unknown): number | null {
  const id = typeof value === "string" ? Number(value) : Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

async function resolveBalanceUser(
  actorId: number,
  actorRole: string,
  actorCompanyId: number,
  employeeUserIdValue: unknown,
): Promise<{ id: number } | { error: string; status: number }> {
  const requestedId = parsePositiveInteger(employeeUserIdValue);
  if (!requestedId || requestedId === actorId) {
    return { id: actorId };
  }

  const found = await pool.query<{
    id: number;
    company_id: number | null;
  }>(
    `SELECT id, company_id
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [requestedId],
  );
  const target = found.rows[0];
  if (!target) {
    return { error: "Not found", status: 404 };
  }
  const isSameCompanyManager =
    (actorRole === "manager" || actorRole === "company_admin") &&
    sameCompanyId(actorCompanyId, target.company_id);
  if (actorId !== target.id && !isSameCompanyManager) {
    return { error: "You are not allowed to do that", status: 403 };
  }
  return { id: target.id };
}

balancesRouter.get(
  "/",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const resolved = await resolveBalanceUser(
      req.user!.id,
      req.user!.role,
      companyId,
      req.query.employeeUserId,
    );
    if ("error" in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    const balances = await listBalances(resolved.id, companyId);
    res.json({ balances });
  },
);

balancesRouter.get(
  "/:typeId/entries",
  requireAuth,
  requireRole("staff", "manager", "company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const typeId = parsePositiveInteger(req.params.typeId);
    if (typeId === null) {
      res.status(400).json({ error: "Invalid leave type id" });
      return;
    }

    const resolved = await resolveBalanceUser(
      req.user!.id,
      req.user!.role,
      companyId,
      req.query.employeeUserId,
    );
    if ("error" in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    const payload = await listBalanceEntries(
      resolved.id,
      companyId,
      typeId,
    );
    if (!payload) {
      res.status(404).json({ error: "Balance not found" });
      return;
    }
    res.json(payload);
  },
);
