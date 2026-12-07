import { Router } from "express";
import { closeCycle, previewCycleClose } from "../leave/carryOver.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const cycleCloseRouter = Router();

function parseCycleYear(value: unknown): number | null {
  const year =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
  return year;
}

function parseTypeId(value: unknown): number | null {
  const id =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

cycleCloseRouter.get(
  "/preview",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const typeId = parseTypeId(req.query.typeId);
    const cycle = parseCycleYear(req.query.cycle);
    if (typeId === null) {
      res.status(400).json({ error: "typeId is required" });
      return;
    }
    if (cycle === null) {
      res.status(400).json({ error: "cycle must be a year" });
      return;
    }

    const result = await previewCycleClose(companyId, typeId, cycle);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result.preview);
  },
);

cycleCloseRouter.post(
  "/",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const typeId = parseTypeId(req.body?.typeId);
    const cycle = parseCycleYear(req.body?.cycle);
    if (typeId === null) {
      res.status(400).json({ error: "typeId is required" });
      return;
    }
    if (cycle === null) {
      res.status(400).json({ error: "cycle must be a year" });
      return;
    }

    const result = await closeCycle({
      companyId,
      typeId,
      cycleYear: cycle,
      actorUserId: req.user!.id,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result.preview);
  },
);
