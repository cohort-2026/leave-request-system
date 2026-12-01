import { Router } from "express";
import { pool } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);
notificationsRouter.use(requireRole("staff", "manager", "company_admin"));

notificationsRouter.get("/", async (req, res) => {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return;
  const result = await pool.query(
    `SELECT id, category, title, body,
            leave_request_id AS "leaveRequestId",
            link_path AS "linkPath",
            read_at AS "readAt",
            created_at AS "createdAt"
     FROM notifications
     WHERE company_id = $1 AND user_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 50`,
    [companyId, req.user!.id],
  );
  const unread = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM notifications
     WHERE company_id = $1 AND user_id = $2 AND read_at IS NULL`,
    [companyId, req.user!.id],
  );
  res.json({ notifications: result.rows, unreadCount: Number(unread.rows[0].count) });
});

notificationsRouter.get("/prefs", async (req, res) => {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return;
  const result = await pool.query(
    `SELECT category, email_enabled AS "emailEnabled"
     FROM notification_prefs
     WHERE company_id = $1 AND user_id = $2
     ORDER BY category`,
    [companyId, req.user!.id],
  );
  res.json({ prefs: result.rows });
});

notificationsRouter.patch("/prefs", async (req, res) => {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return;
  const category = req.body?.category;
  const emailEnabled = req.body?.emailEnabled;
  const allowed = ["request", "decision", "reminder", "digest", "escalation"];
  if (!allowed.includes(category) || typeof emailEnabled !== "boolean") {
    res.status(400).json({ error: "Invalid notification preference" });
    return;
  }
  await pool.query(
    `INSERT INTO notification_prefs (
       company_id, user_id, category, email_enabled
     )
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, category)
     DO UPDATE SET email_enabled = EXCLUDED.email_enabled`,
    [companyId, req.user!.id, category, emailEnabled],
  );
  res.json({ category, emailEnabled });
});

notificationsRouter.post("/read-all", async (req, res) => {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return;
  await pool.query(
    `UPDATE notifications
     SET read_at = COALESCE(read_at, NOW())
     WHERE company_id = $1 AND user_id = $2 AND read_at IS NULL`,
    [companyId, req.user!.id],
  );
  res.json({ ok: true });
});

notificationsRouter.post("/:id/read", async (req, res) => {
  const companyId = requireCompanyId(req.user, res);
  if (companyId === null) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: "Invalid notification id" });
    return;
  }
  const result = await pool.query(
    `UPDATE notifications
     SET read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND company_id = $2 AND user_id = $3
     RETURNING id`,
    [id, companyId, req.user!.id],
  );
  if (result.rowCount !== 1) {
    res.status(404).json({ error: "Notification not found" });
    return;
  }
  res.json({ ok: true });
});
