import { Router, type RequestHandler } from "express";
import bcrypt from "bcrypt";
import { randomBytes } from "node:crypto";
import { pool } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { slugFromName, isEmailTaken } from "../companies/signup.js";
import { seedDefaultLeaveTypes } from "../leave/seedTypes.js";
import { grantDefaultBalances } from "../leave/balances.js";
import { ensureZaHolidaysForCompany } from "../leave/seedZaHolidays.js";
import { todayInSast } from "../leave/todayInSast.js";
import {
  issueVerificationToken,
  sendVerificationEmail,
} from "../verification/index.js";
import { toPublicUser, type UserRow } from "../session.js";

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
  created_at: Date;
};

const COMPANY_NAME_MIN_LENGTH = 2;
const COMPANY_NAME_MAX_LENGTH = 80;
const DISPLAY_NAME_MAX_LENGTH = 120;
const EMAIL_MAX_LENGTH = 254;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COMPANY_STATUSES = new Set(["active", "suspended"]);

function companyIdFromParam(value: string | string[]): number | null {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return null;
  }
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function isEmailConflict(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }
  return String(error.code) === "23505" && isEmailTaken(error);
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
         company.created_at,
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
        planName: row.plan_name,
        subscriptionStatus: row.subscription_status,
        seatsUsed: row.seats_used,
        seatLimit: row.seat_limit,
        createdAt: row.created_at.toISOString(),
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
      typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email =
      typeof req.body?.adminEmail === "string"
        ? req.body.adminEmail.trim().toLowerCase()
        : "";
    const password =
      typeof req.body?.adminPassword === "string"
        ? req.body.adminPassword
        : "";
    const displayName =
      typeof req.body?.displayName === "string"
        ? req.body.displayName.trim()
        : "";
    const planCode =
      req.body?.planCode === undefined ? "starter" : req.body.planCode;
    const skipTrial =
      req.body?.skipTrial === undefined ? false : req.body.skipTrial;

    if (
      name.length < COMPANY_NAME_MIN_LENGTH ||
      name.length > COMPANY_NAME_MAX_LENGTH
    ) {
      res.status(400).json({
        error: "Company name must be 2 to 80 characters",
      });
      return;
    }
    if (!email || email.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(email)) {
      res.status(400).json({ error: "Enter a valid admin email address" });
      return;
    }
    if (
      !password.trim() ||
      password.length < PASSWORD_MIN_LENGTH ||
      password.length > PASSWORD_MAX_LENGTH
    ) {
      res.status(400).json({
        error: "Admin password must be 8 to 1024 characters",
      });
      return;
    }
    if (!displayName || displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      res.status(400).json({
        error: "Admin display name is required and must be at most 120 characters",
      });
      return;
    }
    if (typeof planCode !== "string" || typeof skipTrial !== "boolean") {
      res.status(400).json({ error: "Invalid plan or trial option" });
      return;
    }

    const plan = await pool.query<{ code: string }>(
      `SELECT code FROM plans WHERE code = $1 AND is_public = TRUE LIMIT 1`,
      [planCode],
    );
    if (!plan.rows[0]) {
      res.status(400).json({ error: "Select a valid public plan" });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const client = await pool.connect();
    let company:
      | {
          id: number;
          name: string;
          slug: string;
          trial_ends_at: Date | null;
          created_at: Date;
        }
      | undefined;
    let admin: UserRow | undefined;

    try {
      await client.query("BEGIN");
      const baseSlug = slugFromName(name);

      for (let attempt = 0; attempt < 8; attempt += 1) {
        const suffix =
          attempt === 0 ? "" : `-${randomBytes(3).toString("hex")}`;
        const slug = `${baseSlug.slice(0, 72 - suffix.length)}${suffix}`;
        const insertedCompany = await client.query<{
          id: number;
          name: string;
          slug: string;
          trial_ends_at: Date | null;
          created_at: Date;
        }>(
          `INSERT INTO companies (name, slug, status, trial_ends_at)
           VALUES (
             $1, $2, 'active',
             CASE WHEN $3::BOOLEAN THEN NULL
                  ELSE NOW() + INTERVAL '14 days'
             END
           )
           ON CONFLICT (slug) DO NOTHING
           RETURNING id, name, slug, trial_ends_at, created_at`,
          [name, slug, skipTrial],
        );
        if (insertedCompany.rows[0]) {
          company = insertedCompany.rows[0];
          break;
        }
      }

      if (!company) {
        throw new Error("Could not allocate a company slug");
      }

      const insertedAdmin = await client.query<UserRow>(
        `INSERT INTO users (
           email, password_hash, role, status, display_name, company_name,
           company_id, employment_start_date
         )
         VALUES ($1, $2, 'company_admin', 'pending_verification', $3, $4, $5, $6::date)
         RETURNING id, email, password_hash, role, display_name, status,
                   company_name, company_id, employment_start_date`,
        [
          email,
          passwordHash,
          displayName,
          company.name,
          company.id,
          todayInSast(),
        ],
      );
      admin = insertedAdmin.rows[0];
      if (!admin) {
        throw new Error("Company admin insert did not return a user");
      }

      await seedDefaultLeaveTypes(company.id, client);
      await ensureZaHolidaysForCompany(company.id, client);
      await grantDefaultBalances(admin.id, company.id, client);
      await client.query(
        `INSERT INTO company_leave_rules (company_id)
         VALUES ($1)
         ON CONFLICT (company_id) DO NOTHING`,
        [company.id],
      );
      await client.query(
        `INSERT INTO subscriptions (
           company_id, plan_code, status, trial_ends_at, current_period_end,
           vat_rate_bp
         )
         VALUES (
           $1, $2, $3,
           CASE WHEN $4::BOOLEAN THEN NULL
                ELSE NOW() + INTERVAL '14 days'
           END,
           CASE WHEN $4::BOOLEAN THEN NOW() + INTERVAL '1 month'
                ELSE NULL
           END,
           1500
         )`,
        [company.id, planCode, skipTrial ? "active" : "trialing", skipTrial],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (isEmailConflict(error)) {
        res.status(409).json({ error: "Email already used in this company" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }

    if (!company || !admin) {
      throw new Error("Company creation completed without returning its records");
    }

    const verificationToken = await issueVerificationToken(admin.id);
    try {
      await sendVerificationEmail(admin.email, verificationToken);
    } catch {
      res.status(500).json({
        error: "Company was created, but the admin verification email could not be sent",
      });
      return;
    }

    res.status(201).json({
      company: {
        id: company.id,
        name: company.name,
        slug: company.slug,
        status: "active",
        planCode,
        subscriptionStatus: skipTrial ? "active" : "trialing",
        trialEndsAt: company.trial_ends_at?.toISOString() ?? null,
        createdAt: company.created_at.toISOString(),
      },
      admin: toPublicUser(admin),
    });
  },
);

const updateCompanyStatus: RequestHandler = async (req, res) => {
  const id = companyIdFromParam(req.params.id);
  const status = req.body?.status;
  if (
    id === null ||
    typeof status !== "string" ||
    !COMPANY_STATUSES.has(status)
  ) {
    res.status(400).json({ error: "Invalid company id or status" });
    return;
  }

  const result = await pool.query(
    `UPDATE companies SET status = $1 WHERE id = $2`,
    [status, id],
  );
  if (!result.rowCount) {
    res.status(404).json({ error: "Company not found" });
    return;
  }
  res.json({ ok: true, status });
};

platformRouter.patch(
  ["/companies/:id", "/companies/:id/status"],
  requireAuth,
  requireRole("platform"),
  updateCompanyStatus,
);

platformRouter.patch(
  "/companies/:id/plan",
  requireAuth,
  requireRole("platform"),
  async (req, res) => {
    const id = companyIdFromParam(req.params.id);
    const planCode = req.body?.planCode;
    if (id === null || typeof planCode !== "string") {
      res.status(400).json({ error: "Invalid company id or plan" });
      return;
    }

    const plan = await pool.query<{ code: string }>(
      `SELECT code FROM plans WHERE code = $1 AND is_public = TRUE LIMIT 1`,
      [planCode],
    );
    if (!plan.rows[0]) {
      res.status(400).json({ error: "Select a valid public plan" });
      return;
    }

    const updated = await pool.query(
      `WITH company AS (
         UPDATE companies
         SET trial_ends_at = NULL
         WHERE id = $1
         RETURNING id
       )
       INSERT INTO subscriptions (
         company_id, plan_code, status, trial_ends_at, current_period_end,
         vat_rate_bp
       )
       SELECT company.id, $2, 'active', NULL, NOW() + INTERVAL '1 month', 1500
       FROM company
       ON CONFLICT (company_id) DO UPDATE
       SET plan_code = EXCLUDED.plan_code,
           status = 'active',
           trial_ends_at = NULL,
           current_period_end = EXCLUDED.current_period_end,
           updated_at = NOW()
       RETURNING company_id`,
      [id, planCode],
    );
    if (!updated.rowCount) {
      res.status(404).json({ error: "Company not found" });
      return;
    }
    res.json({ ok: true, planCode });
  },
);
