import { Router } from "express";
import bcrypt from "bcrypt";
import { randomBytes } from "node:crypto";
import { isPlanCode } from "../billing/catalog.js";
import { pool } from "../db.js";
import { grantDefaultBalances } from "../leave/balances.js";
import { seedDefaultLeaveTypes } from "../leave/seedTypes.js";
import { ensureZaHolidaysForCompany } from "../leave/seedZaHolidays.js";
import { todayInSast } from "../leave/todayInSast.js";
import {
  appOrigin,
  resetPasswordEmail,
  sendMail,
} from "../mail/index.js";
import { issueResetToken } from "../password-reset/tokens.js";
import { slugFromName } from "../companies/signup.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const platformRouter = Router();

type PlatformCompanyRow = {
  id: number;
  name: string;
  slug: string;
  status: string;
  plan_code: string | null;
  subscription_status: string | null;
  plan_name: string | null;
  seat_limit: number | null;
  seats_used: number;
};

const COMPANY_NAME_MAX_LENGTH = 80;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COMPANY_STATUSES = new Set(["active", "suspended"]);

function companyIdFromParam(value: string | string[]): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error
    ? String(error.code)
    : "";
}

function isEmailConflict(error: unknown): boolean {
  if (errorCode(error) !== "23505" || !error || typeof error !== "object") {
    return false;
  }
  const constraint =
    "constraint" in error ? String(error.constraint) : "";
  return [
    "users_company_email_key",
    "users_global_email_key",
    "users_email_key",
  ].includes(constraint);
}

platformRouter.get(
  "/companies",
  requireAuth,
  requireRole("platform"),
  async (_req, res) => {
    const result = await pool.query<PlatformCompanyRow>(
      `SELECT
         company.id,
         company.name,
         company.slug,
         company.status,
         subscription.plan_code,
         subscription.status AS subscription_status,
         plan.name AS plan_name,
         plan.seat_limit,
         COUNT(company_user.id) FILTER (
           WHERE company_user.status IN ('active', 'pending_verification')
             AND company_user.role <> 'platform'
         )::INTEGER AS seats_used
       FROM companies AS company
       LEFT JOIN subscriptions AS subscription
         ON subscription.company_id = company.id
       LEFT JOIN plans AS plan
         ON plan.code = subscription.plan_code
       LEFT JOIN users AS company_user
         ON company_user.company_id = company.id
       GROUP BY company.id, subscription.id, plan.code
       ORDER BY LOWER(company.name), company.id`,
    );

    res.json({
      companies: result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        status: row.status,
        planCode: row.plan_code,
        subscriptionStatus: row.subscription_status,
        planName: row.plan_name,
        seatLimit: row.seat_limit,
        seatsUsed: row.seats_used,
      })),
    });
  },
);

platformRouter.post(
  "/companies",
  requireAuth,
  requireRole("platform"),
  async (req, res) => {
    const name =
      typeof req.body?.companyName === "string"
        ? req.body.companyName.trim()
        : "";
    const email =
      typeof req.body?.adminEmail === "string"
        ? req.body.adminEmail.trim().toLowerCase()
        : "";

    if (name.length < 2 || name.length > COMPANY_NAME_MAX_LENGTH) {
      res.status(400).json({
        error: "Company name must be 2 to 80 characters",
      });
      return;
    }
    if (email.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(email)) {
      res.status(400).json({ error: "Enter a valid admin email address" });
      return;
    }

    const existing = await pool.query(
      `SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1`,
      [email],
    );
    if (existing.rowCount) {
      res.status(409).json({ error: "Email already used" });
      return;
    }

    const client = await pool.connect();
    let company: { id: number; name: string; slug: string };
    let adminUserId: number;
    try {
      await client.query("BEGIN");
      const baseSlug = slugFromName(name);
      let inserted: { id: number; name: string; slug: string } | undefined;

      for (let attempt = 0; attempt < 8; attempt += 1) {
        const suffix =
          attempt === 0 ? "" : `-${randomBytes(3).toString("hex")}`;
        const slug = `${baseSlug.slice(0, 72 - suffix.length)}${suffix}`;
        const result = await client.query<{
          id: number;
          name: string;
          slug: string;
        }>(
          `INSERT INTO companies (name, slug, status)
           VALUES ($1, $2, 'active')
           ON CONFLICT (slug) DO NOTHING
           RETURNING id, name, slug`,
          [name, slug],
        );
        if (result.rows[0]) {
          inserted = result.rows[0];
          break;
        }
      }

      if (!inserted) {
        throw new Error("Could not allocate a company slug");
      }
      company = inserted;

      const passwordHash = await bcrypt.hash(
        randomBytes(32).toString("base64url"),
        10,
      );
      const admin = await client.query<{ id: number }>(
        `INSERT INTO users (
           email, password_hash, role, status, display_name, company_name,
           company_id, employment_start_date
         )
         VALUES ($1, $2, 'company_admin', 'active', 'Company admin', $3, $4, $5::date)
         RETURNING id`,
        [email, passwordHash, company.name, company.id, todayInSast()],
      );
      adminUserId = admin.rows[0].id;

      await seedDefaultLeaveTypes(company.id, client);
      await ensureZaHolidaysForCompany(company.id, client);
      await grantDefaultBalances(adminUserId, company.id, client);
      await client.query(
        `INSERT INTO subscriptions (
           company_id, plan_code, status, current_period_end, vat_rate_bp
         )
         VALUES ($1, 'starter', 'active', NOW() + INTERVAL '1 month', 1500)`,
        [company.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (isEmailConflict(error)) {
        res.status(409).json({ error: "Email already used" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }

    let adminEmailSent = true;
    try {
      const resetToken = await issueResetToken(adminUserId);
      const resetUrl = `${appOrigin()}/reset-password?token=${encodeURIComponent(resetToken)}`;
      await sendMail({
        to: email,
        ...resetPasswordEmail({ resetUrl }),
      });
    } catch {
      adminEmailSent = false;
    }

    res.status(201).json({ company, adminEmailSent });
  },
);

platformRouter.patch(
  "/companies/:id/status",
  requireAuth,
  requireRole("platform"),
  async (req, res) => {
    const companyId = companyIdFromParam(req.params.id);
    const status = req.body?.status;
    if (
      companyId === null ||
      typeof status !== "string" ||
      !COMPANY_STATUSES.has(status)
    ) {
      res.status(400).json({ error: "Invalid company status" });
      return;
    }

    const updated = await pool.query(
      `UPDATE companies SET status = $1 WHERE id = $2`,
      [status, companyId],
    );
    if (!updated.rowCount) {
      res.status(404).json({ error: "Company not found" });
      return;
    }
    res.json({ ok: true, status });
  },
);

platformRouter.patch(
  "/companies/:id/plan",
  requireAuth,
  requireRole("platform"),
  async (req, res) => {
    const companyId = companyIdFromParam(req.params.id);
    const planCode = req.body?.planCode;
    if (
      companyId === null ||
      typeof planCode !== "string" ||
      !isPlanCode(planCode)
    ) {
      res.status(400).json({ error: "Select a valid plan" });
      return;
    }

    const company = await pool.query(
      `SELECT 1 FROM companies WHERE id = $1`,
      [companyId],
    );
    if (!company.rowCount) {
      res.status(404).json({ error: "Company not found" });
      return;
    }

    await pool.query(
      `INSERT INTO subscriptions (
         company_id, plan_code, status, current_period_end, vat_rate_bp
       )
       VALUES ($1, $2, 'active', NOW() + INTERVAL '1 month', 1500)
       ON CONFLICT (company_id) DO UPDATE
       SET plan_code = EXCLUDED.plan_code,
           status = 'active',
           current_period_end = NOW() + INTERVAL '1 month',
           updated_at = NOW()`,
      [companyId, planCode],
    );
    res.json({ ok: true, planCode });
  },
);
