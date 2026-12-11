import {
  CURRENCY,
  formatZarCents,
  isPlanCode,
  quotePlan,
  VAT_RATE_BP,
  type PlanCode,
} from "./catalog.js";
import { isCompaniesTableMissing } from "../companies/signup.js";
import { pool } from "../db.js";

export const BILLING_UNAVAILABLE = "Billing is not available yet.";
export const NO_SUBSCRIPTION = "No subscription for this company";
export const UNKNOWN_PLAN = "Unknown plan";
export const MOCK_PAY_DISABLED =
  "Live payment is not configured yet. Development mock pay is local only.";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;
const VAT_NUMBER_MAX_LENGTH = 32;

export type SubscriptionRow = {
  plan_code: PlanCode;
  plan_name: string;
  amount_cents: number;
  seat_limit: number;
  status: string;
  trial_ends_at: Date | null;
  current_period_end: Date | null;
  vat_rate_bp: number;
  billing_email: string | null;
  vat_number: string | null;
  seats_used: number;
};

export type InvoiceRow = {
  id: number;
  amount_cents: number;
  vat_cents: number;
  total_cents: number;
  currency: string;
  status: string;
  period_start: Date;
  period_end: Date;
  created_at: Date;
};

export type PublicSubscription = {
  plan: {
    code: string;
    name: string;
    amountCents: number;
    amountLabel: string;
    seatLimit: number;
  };
  status: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  seatsUsed: number;
  seatLimit: number;
  currency: typeof CURRENCY;
  vatRateBp: number;
  nextAmountCents: number;
  nextVatCents: number;
  nextTotalCents: number;
  nextAmountLabel: string;
  nextVatLabel: string;
  nextTotalLabel: string;
  billingEmail: string | null;
  vatNumber: string | null;
};

export type PublicInvoice = {
  id: number;
  amountCents: number;
  vatCents: number;
  totalCents: number;
  currency: string;
  amountLabel: string;
  vatLabel: string;
  totalLabel: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
};

export function isBillingSchemaMissing(err: unknown): boolean {
  if (isCompaniesTableMissing(err)) {
    return true;
  }
  return Boolean(
    err && typeof err === "object" && "code" in err && err.code === "42703",
  );
}

export function parseBillingEmail(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  if (!email) return null;
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(email)) {
    return undefined;
  }
  return email;
}

export function parseVatNumber(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const vatNumber = value.trim();
  if (!vatNumber) return null;
  if (vatNumber.length > VAT_NUMBER_MAX_LENGTH) return undefined;
  return vatNumber;
}

export function toPublicSubscription(row: SubscriptionRow): PublicSubscription {
  const quote = quotePlan(row.plan_code);
  const amountCents = quote?.amountCents ?? row.amount_cents;
  const vatCents = quote?.vatCents ?? Math.round((amountCents * row.vat_rate_bp) / 10_000);
  const totalCents = quote?.totalCents ?? amountCents + vatCents;
  return {
    plan: {
      code: row.plan_code,
      name: row.plan_name,
      amountCents,
      amountLabel: formatZarCents(amountCents).replace(/\.00$/, ""),
      seatLimit: row.seat_limit,
    },
    status: row.status,
    trialEndsAt: row.trial_ends_at?.toISOString() ?? null,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    seatsUsed: row.seats_used,
    seatLimit: row.seat_limit,
    currency: CURRENCY,
    vatRateBp: row.vat_rate_bp,
    nextAmountCents: amountCents,
    nextVatCents: vatCents,
    nextTotalCents: totalCents,
    nextAmountLabel: formatZarCents(amountCents),
    nextVatLabel: formatZarCents(vatCents),
    nextTotalLabel: formatZarCents(totalCents),
    billingEmail: row.billing_email,
    vatNumber: row.vat_number,
  };
}

export function toPublicInvoice(row: InvoiceRow): PublicInvoice {
  return {
    id: row.id,
    amountCents: row.amount_cents,
    vatCents: row.vat_cents,
    totalCents: row.total_cents,
    currency: row.currency,
    amountLabel: formatZarCents(row.amount_cents),
    vatLabel: formatZarCents(row.vat_cents),
    totalLabel: formatZarCents(row.total_cents),
    status: row.status,
    periodStart: row.period_start.toISOString(),
    periodEnd: row.period_end.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

export async function loadCompanySubscription(
  companyId: number,
): Promise<SubscriptionRow | null> {
  const result = await pool.query<SubscriptionRow>(
    `SELECT
       subscription.plan_code,
       plan.name AS plan_name,
       plan.amount_cents,
       plan.seat_limit,
       subscription.status,
       subscription.trial_ends_at,
       subscription.current_period_end,
       subscription.vat_rate_bp,
       company.billing_email,
       company.vat_number,
       COUNT(company_user.id) FILTER (
         WHERE company_user.status IN ('active', 'pending_verification')
           AND company_user.role <> 'platform'
       )::INTEGER AS seats_used
     FROM companies AS company
     INNER JOIN subscriptions AS subscription
       ON subscription.company_id = company.id
     INNER JOIN plans AS plan
       ON plan.code = subscription.plan_code
     LEFT JOIN users AS company_user
       ON company_user.company_id = company.id
     WHERE company.id = $1
     GROUP BY company.id, subscription.id, plan.code`,
    [companyId],
  );
  const row = result.rows[0];
  if (!row || !isPlanCode(row.plan_code)) {
    return null;
  }
  return row;
}

export async function listCompanyInvoices(
  companyId: number,
): Promise<InvoiceRow[]> {
  const result = await pool.query<InvoiceRow>(
    `SELECT
       id, amount_cents, vat_cents, total_cents, currency, status,
       period_start, period_end, created_at
     FROM invoices
     WHERE company_id = $1
     ORDER BY created_at DESC, id DESC`,
    [companyId],
  );
  return result.rows;
}

export async function updateBillingProfile(
  companyId: number,
  billingEmail: string | null | undefined,
  vatNumber: string | null | undefined,
): Promise<SubscriptionRow | null> {
  const values: unknown[] = [companyId];
  const sets: string[] = [];
  if (billingEmail !== undefined) {
    values.push(billingEmail);
    sets.push(`billing_email = $${values.length}`);
  }
  if (vatNumber !== undefined) {
    values.push(vatNumber);
    sets.push(`vat_number = $${values.length}`);
  }
  if (sets.length > 0) {
    await pool.query(
      `UPDATE companies SET ${sets.join(", ")} WHERE id = $1`,
      values,
    );
  }
  return loadCompanySubscription(companyId);
}

export async function mockPayPlan(
  companyId: number,
  planCode: PlanCode,
): Promise<{ subscription: SubscriptionRow; invoice: InvoiceRow }> {
  const quote = quotePlan(planCode);
  if (!quote) {
    throw new Error(UNKNOWN_PLAN);
  }

  const result = await pool.query<{
    plan_code: PlanCode;
    plan_name: string;
    amount_cents: number;
    seat_limit: number;
    status: string;
    trial_ends_at: Date | null;
    current_period_end: Date | null;
    vat_rate_bp: number;
    billing_email: string | null;
    vat_number: string | null;
    seats_used: number;
    invoice_id: number;
    invoice_amount_cents: number;
    invoice_vat_cents: number;
    invoice_total_cents: number;
    invoice_currency: string;
    invoice_status: string;
    period_start: Date;
    period_end: Date;
    invoice_created_at: Date;
  }>(
    `WITH period AS (
       SELECT NOW() AS period_start, NOW() + INTERVAL '1 month' AS period_end
     ),
     company AS (
       UPDATE companies
       SET trial_ends_at = NULL
       WHERE id = $1
       RETURNING id, billing_email, vat_number
     ),
     subscription AS (
       INSERT INTO subscriptions (
         company_id, plan_code, status, trial_ends_at, current_period_end,
         vat_rate_bp
       )
       SELECT company.id, $2, 'active', NULL, period.period_end, $3
       FROM company, period
       ON CONFLICT (company_id) DO UPDATE
       SET plan_code = EXCLUDED.plan_code,
           status = 'active',
           trial_ends_at = NULL,
           current_period_end = EXCLUDED.current_period_end,
           vat_rate_bp = EXCLUDED.vat_rate_bp,
           updated_at = NOW()
       RETURNING
         company_id, plan_code, status, trial_ends_at, current_period_end,
         vat_rate_bp
     ),
     invoice AS (
       INSERT INTO invoices (
         company_id, amount_cents, vat_cents, total_cents, currency, status,
         period_start, period_end
       )
       SELECT
         company.id, $4, $5, $6, $7, 'paid', period.period_start, period.period_end
       FROM company, period
       RETURNING
         id, amount_cents, vat_cents, total_cents, currency, status,
         period_start, period_end, created_at
     )
     SELECT
       subscription.plan_code,
       plan.name AS plan_name,
       plan.amount_cents,
       plan.seat_limit,
       subscription.status,
       subscription.trial_ends_at,
       subscription.current_period_end,
       subscription.vat_rate_bp,
       company.billing_email,
       company.vat_number,
       COUNT(company_user.id) FILTER (
         WHERE company_user.status IN ('active', 'pending_verification')
           AND company_user.role <> 'platform'
       )::INTEGER AS seats_used,
       invoice.id AS invoice_id,
       invoice.amount_cents AS invoice_amount_cents,
       invoice.vat_cents AS invoice_vat_cents,
       invoice.total_cents AS invoice_total_cents,
       invoice.currency AS invoice_currency,
       invoice.status AS invoice_status,
       invoice.period_start,
       invoice.period_end,
       invoice.created_at AS invoice_created_at
     FROM company
     INNER JOIN subscription ON subscription.company_id = company.id
     INNER JOIN plans AS plan ON plan.code = subscription.plan_code
     CROSS JOIN invoice
     LEFT JOIN users AS company_user ON company_user.company_id = company.id
     GROUP BY
       company.id, company.billing_email, company.vat_number,
       subscription.plan_code, subscription.status, subscription.trial_ends_at,
       subscription.current_period_end, subscription.vat_rate_bp,
       plan.code, invoice.id, invoice.amount_cents, invoice.vat_cents,
       invoice.total_cents, invoice.currency, invoice.status,
       invoice.period_start, invoice.period_end, invoice.created_at`,
    [
      companyId,
      planCode,
      VAT_RATE_BP,
      quote.amountCents,
      quote.vatCents,
      quote.totalCents,
      CURRENCY,
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error(NO_SUBSCRIPTION);
  }

  return {
    subscription: {
      plan_code: row.plan_code,
      plan_name: row.plan_name,
      amount_cents: row.amount_cents,
      seat_limit: row.seat_limit,
      status: row.status,
      trial_ends_at: row.trial_ends_at,
      current_period_end: row.current_period_end,
      vat_rate_bp: row.vat_rate_bp,
      billing_email: row.billing_email,
      vat_number: row.vat_number,
      seats_used: row.seats_used,
    },
    invoice: {
      id: row.invoice_id,
      amount_cents: row.invoice_amount_cents,
      vat_cents: row.invoice_vat_cents,
      total_cents: row.invoice_total_cents,
      currency: row.invoice_currency,
      status: row.invoice_status,
      period_start: row.period_start,
      period_end: row.period_end,
      created_at: row.invoice_created_at,
    },
  };
}

export async function cancelCompanySubscription(
  companyId: number,
): Promise<SubscriptionRow | null> {
  const updated = await pool.query(
    `UPDATE subscriptions
     SET status = 'cancelled',
         trial_ends_at = CASE
           WHEN status = 'trialing' THEN NULL
           ELSE trial_ends_at
         END,
         current_period_end = CASE
           WHEN status = 'trialing' THEN NOW()
           ELSE current_period_end
         END,
         updated_at = NOW()
     WHERE company_id = $1
     RETURNING company_id`,
    [companyId],
  );
  if (!updated.rowCount) {
    return null;
  }
  return loadCompanySubscription(companyId);
}
