import { Router, type Request } from "express";
import { pool } from "../db.js";
import { sendMail } from "../mail/index.js";
import { runDueLeaveEscalations, runDueWorkingDayEscalations } from "../leave/escalation.js";
import { runCarryExpiry } from "../leave/carryOver.js";
import { runMonthlyAccrual } from "../leave/ledger.js";
import { enqueueNotification } from "../notifications.js";
import { countWorkingDaysAfter } from "../leave/workingDays.js";
import { dateInSast, todayInSast } from "../leave/todayInSast.js";
import { isIsoMonth } from "../leave/cycles.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const jobsRouter = Router();
export const accrualRouter = Router();
export const expiryRouter = Router();

function authorized(req: Request): boolean {
  const secret = process.env.INTERNAL_JOBS_SECRET ?? process.env.JOBS_SECRET ?? process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production";
  const bearer = req.headers.authorization?.startsWith("Bearer ")
    ? req.headers.authorization.slice(7)
    : null;
  return req.headers["x-internal-job-secret"] === secret ||
    req.headers["x-cron-secret"] === secret ||
    bearer === secret;
}

async function retryOutbox() {
  const client = await pool.connect();
  let sent = 0;
  let failed = 0;
  try {
    await client.query("BEGIN");
    const result = await client.query<{
      id: number;
      to_address: string;
      subject: string;
      payload: Record<string, unknown>;
      attempts: number;
    }>(
      `SELECT id, to_address, subject, payload, attempts
       FROM outbox
       WHERE channel = 'email'
         AND status IN ('queued', 'failed')
         AND attempts < 3
         AND scheduled_at <= NOW()
       ORDER BY scheduled_at, id
       LIMIT 100
       FOR UPDATE SKIP LOCKED`,
    );

    for (const row of result.rows) {
      try {
        await sendMail({
          to: row.to_address,
          subject: row.subject,
          text: typeof row.payload.text === "string"
            ? row.payload.text
            : String(row.payload.body ?? row.subject),
          html: typeof row.payload.html === "string"
            ? row.payload.html
            : `<p>${String(row.payload.body ?? row.subject)}</p>`,
        });
        await client.query(
          `UPDATE outbox
           SET status = 'sent', sent_at = NOW(), attempts = attempts + 1, last_error = NULL
           WHERE id = $1`,
          [row.id],
        );
        sent++;
      } catch (error) {
        const attempts = row.attempts + 1;
        const message = error instanceof Error ? error.message : "Unknown mail error";
        await client.query(
          `UPDATE outbox
           SET status = $2, attempts = $3, last_error = $4
           WHERE id = $1`,
          [row.id, attempts >= 3 ? "failed" : "queued", attempts, message],
        );
        failed++;
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { sent, failed };
}

async function createReminders() {
  const waiting = await pool.query<{
    id: number;
    company_id: number;
    employee_user_id: number;
    employee_name: string;
    employee_email: string;
    leave_type: string;
    submitted_at: Date;
  }>(
    `SELECT lr.id, lr.company_id, lr.employee_user_id,
            COALESCE(u.display_name, u.email) AS employee_name,
            u.email AS employee_email, lt.name AS leave_type,
            lr.submitted_at
     FROM leave_requests lr
     JOIN users u ON u.id = lr.employee_user_id AND u.company_id = lr.company_id
     JOIN leave_types lt ON lt.id = lr.leave_type_id AND lt.company_id = lr.company_id
     WHERE lr.status IN ('pending', 'pending_hr')`,
  );

  const startingTomorrow = await pool.query<{
    id: number;
    company_id: number;
    employee_user_id: number;
    employee_name: string;
    employee_email: string;
    leave_type: string;
  }>(
    `SELECT lr.id, lr.company_id, lr.employee_user_id,
            u.display_name AS employee_name, u.email AS employee_email,
            lt.name AS leave_type
     FROM leave_requests lr
     JOIN users u ON u.id = lr.employee_user_id AND u.company_id = lr.company_id
     JOIN leave_types lt ON lt.id = lr.leave_type_id AND lt.company_id = lr.company_id
     WHERE lr.status IN ('approved', 'pending', 'pending_hr')
       AND lr.start_date = (CURRENT_DATE + 1)`,
  );

  let created = 0;
  for (const request of waiting.rows) {
    const flagsResult = await pool.query<{
      monday_is_working: boolean;
      tuesday_is_working: boolean;
      wednesday_is_working: boolean;
      thursday_is_working: boolean;
      friday_is_working: boolean;
      saturday_is_working: boolean;
      sunday_is_working: boolean;
    }>(
      `SELECT monday_is_working,
              tuesday_is_working,
              wednesday_is_working,
              thursday_is_working,
              friday_is_working,
              saturday_is_working,
              sunday_is_working
       FROM companies
       WHERE id = $1
       LIMIT 1`,
      [request.company_id],
    );
    const row = flagsResult.rows[0];
    const flags = {
      mondayIsWorking: row?.monday_is_working ?? true,
      tuesdayIsWorking: row?.tuesday_is_working ?? true,
      wednesdayIsWorking: row?.wednesday_is_working ?? true,
      thursdayIsWorking: row?.thursday_is_working ?? true,
      fridayIsWorking: row?.friday_is_working ?? true,
      saturdayIsWorking: row?.saturday_is_working ?? false,
      sundayIsWorking: row?.sunday_is_working ?? false,
    };
    const holidays = await pool.query<{ holiday_date: string }>(
      `SELECT holiday_date::text AS holiday_date
       FROM public_holidays
       WHERE company_id = $1`,
      [request.company_id],
    );
    const waitingDays = countWorkingDaysAfter(
      flags,
      holidays.rows.map((row) => row.holiday_date),
      dateInSast(request.submitted_at),
      todayInSast(),
    );
    if (waitingDays < 2) continue;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT 1 FROM notifications
         WHERE company_id = $1 AND leave_request_id = $2
           AND category = 'reminder'
           AND title = 'Leave request waiting'
         LIMIT 1`,
        [request.company_id, request.id],
      );
      if (existing.rowCount === 0) {
        await enqueueNotification(client, {
          companyId: request.company_id,
          userId: request.employee_user_id,
          leaveRequestId: request.id,
          category: "reminder",
          title: "Leave request waiting",
          body: `Your leave request has been waiting ${waitingDays} working days.`,
          linkPath: `/leave/${request.id}`,
          email: request.employee_email,
          template: "waiting-reminder",
          payload: {
            text: `Your leave request has been waiting ${waitingDays} working days.`,
            html: `<p>Your leave request has been waiting ${waitingDays} working days.</p>`,
          },
        });
        created++;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  for (const request of startingTomorrow.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT 1 FROM notifications
         WHERE company_id = $1 AND leave_request_id = $2
           AND category = 'reminder' AND title = 'Leave starts tomorrow'
         LIMIT 1`,
        [request.company_id, request.id],
      );
      if (existing.rowCount === 0) {
        await enqueueNotification(client, {
          companyId: request.company_id,
          userId: request.employee_user_id,
          leaveRequestId: request.id,
          category: "reminder",
          title: "Leave starts tomorrow",
          body: `${request.leave_type} leave starts tomorrow.`,
          linkPath: `/leave/${request.id}`,
          email: request.employee_email,
          template: "leave-starting-tomorrow",
          payload: {
            text: `Your ${request.leave_type} leave starts tomorrow.`,
            html: `<p>Your ${request.leave_type} leave starts tomorrow.</p>`,
          },
        });
        created++;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return created;
}

async function createDigest() {
  const companies = await pool.query<{ id: number }>(
    `SELECT id FROM companies`,
  );
  let created = 0;
  for (const company of companies.rows) {
    const managers = await pool.query<{
      id: number;
      email: string;
      display_name: string | null;
    }>(
      `SELECT id, email, display_name
       FROM users
       WHERE company_id = $1 AND role IN ('manager', 'company_admin')`,
      [company.id],
    );
    const pending = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM leave_requests
       WHERE company_id = $1 AND status IN ('pending', 'pending_hr')`,
      [company.id],
    );
    const count = Number(pending.rows[0].count);
    if (count === 0) continue;

    for (const manager of managers.rows) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const today = await client.query(
          `SELECT 1 FROM notifications
           WHERE company_id = $1 AND user_id = $2
             AND category = 'digest'
             AND created_at >= date_trunc('day', NOW())
           LIMIT 1`,
          [company.id, manager.id],
        );
        if (today.rowCount === 0) {
          await enqueueNotification(client, {
            companyId: company.id,
            userId: manager.id,
            category: "digest",
            title: "Daily leave digest",
            body: `${count} leave request${count === 1 ? "" : "s"} need review.`,
            linkPath: "/team/queue",
            email: manager.email,
            template: "daily-digest",
            payload: {
              text: `${count} leave request${count === 1 ? "" : "s"} need review.`,
              html: `<p>${count} leave request${count === 1 ? "" : "s"} need review.</p>`,
            },
          });
          created++;
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  }
  return created;
}

jobsRouter.post("/run", async (req, res) => {
  if (!authorized(req)) {
    res.status(401).json({ error: "Invalid jobs secret" });
    return;
  }
  try {
    const mail = await retryOutbox();
    const reminders = await createReminders();
    const digest = await createDigest();
    const [hourBased, workingDays] = await Promise.all([
      pool.query("SELECT 1").then(() => runDueLeaveEscalations()),
      pool.query("SELECT 1").then(() => runDueWorkingDayEscalations()),
    ]);
    const accrual = await runMonthlyAccrual(todayInSast().slice(0, 7));
    const expiry = await runCarryExpiry();
    res.json({
      ok: true,
      mail,
      reminders,
      digest,
      accrual,
      expiry,
      escalations: {
        hourBased,
        workingDays,
      },
    });
  } catch (error) {
    res.status(500).json({
      error: "Jobs run failed",
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

jobsRouter.post(
  "/hr-run",
  requireAuth,
  requireRole("company_admin"),
  async (_req, res) => {
    try {
      const mail = await retryOutbox();
      const reminders = await createReminders();
      const digest = await createDigest();
      const [hourBased, workingDays] = await Promise.all([
        runDueLeaveEscalations(),
        runDueWorkingDayEscalations(),
      ]);
      const accrual = await runMonthlyAccrual(todayInSast().slice(0, 7));
      const expiry = await runCarryExpiry();
      res.json({
        ok: true,
        mail,
        reminders,
        digest,
        accrual,
        expiry,
        escalations: { hourBased, workingDays },
      });
    } catch (error) {
      res.status(500).json({
        error: "Jobs run failed",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

accrualRouter.post("/run", async (req, res) => {
  if (!authorized(req)) {
    res.status(401).json({ error: "Invalid jobs secret" });
    return;
  }
  const monthValue =
    typeof req.query.month === "string" && req.query.month.length > 0
      ? req.query.month
      : todayInSast().slice(0, 7);
  if (!isIsoMonth(monthValue)) {
    res.status(400).json({ error: "month must be YYYY-MM" });
    return;
  }
  try {
    const result = await runMonthlyAccrual(monthValue);
    res.json({ ok: true, month: monthValue, ...result });
  } catch (error) {
    res.status(500).json({
      error: "Accrual run failed",
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

expiryRouter.post("/run", async (req, res) => {
  if (!authorized(req)) {
    res.status(401).json({ error: "Invalid jobs secret" });
    return;
  }
  try {
    const result = await runCarryExpiry();
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(500).json({
      error: "Expiry run failed",
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }
});
