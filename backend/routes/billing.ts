import { Router } from "express";
import {
  CURRENCY,
  isPlanCode,
  publicPlans,
  quotePlan,
  VAT_NOTE,
  VAT_RATE_BP,
} from "../billing/catalog.js";
import {
  BILLING_UNAVAILABLE,
  MOCK_PAY_DISABLED,
  NO_SUBSCRIPTION,
  UNKNOWN_PLAN,
  cancelCompanySubscription,
  isBillingSchemaMissing,
  listCompanyInvoices,
  loadCompanySubscription,
  mockPayPlan,
  parseBillingEmail,
  parseVatNumber,
  toPublicInvoice,
  toPublicSubscription,
  updateBillingProfile,
} from "../billing/company.js";
import { mockPayAllowed } from "../companies/signup.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { requireCompanyId } from "../tenancy.js";

export const billingRouter = Router();

const PROFILE_REQUIRED = "Enter a billing email or VAT number";
const INVALID_BILLING_EMAIL = "Enter a valid billing email";
const INVALID_VAT_NUMBER = "VAT number must be 32 characters or fewer";

billingRouter.get("/plans", (_req, res) => {
  res.json({
    plans: publicPlans(),
    currency: CURRENCY,
    vatRateBp: VAT_RATE_BP,
    vatNote: VAT_NOTE,
  });
});

billingRouter.get(
  "/subscription",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    try {
      const row = await loadCompanySubscription(companyId);
      if (!row) {
        res.status(404).json({ error: NO_SUBSCRIPTION });
        return;
      }
      res.json(toPublicSubscription(row));
    } catch (err: unknown) {
      if (isBillingSchemaMissing(err)) {
        res.status(503).json({ error: BILLING_UNAVAILABLE });
        return;
      }
      throw err;
    }
  },
);

billingRouter.patch(
  "/profile",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const billingEmail = parseBillingEmail(req.body?.billingEmail);
    const vatNumber = parseVatNumber(req.body?.vatNumber);
    if (req.body?.billingEmail !== undefined && billingEmail === undefined) {
      res.status(400).json({ error: INVALID_BILLING_EMAIL });
      return;
    }
    if (req.body?.vatNumber !== undefined && vatNumber === undefined) {
      res.status(400).json({ error: INVALID_VAT_NUMBER });
      return;
    }
    if (billingEmail === undefined && vatNumber === undefined) {
      res.status(400).json({ error: PROFILE_REQUIRED });
      return;
    }

    try {
      const row = await updateBillingProfile(companyId, billingEmail, vatNumber);
      if (!row) {
        res.status(404).json({ error: NO_SUBSCRIPTION });
        return;
      }
      res.json(toPublicSubscription(row));
    } catch (err: unknown) {
      if (isBillingSchemaMissing(err)) {
        res.status(503).json({ error: BILLING_UNAVAILABLE });
        return;
      }
      throw err;
    }
  },
);

billingRouter.post(
  "/checkout",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    const planCode =
      typeof req.body?.planCode === "string" ? req.body.planCode : "";
    const quote = quotePlan(planCode);
    if (!quote || !isPlanCode(planCode)) {
      res.status(400).json({ error: UNKNOWN_PLAN });
      return;
    }

    res.json({
      planCode: quote.code,
      planName: quote.name,
      seatLimit: quote.seatLimit,
      amountCents: quote.amountCents,
      vatCents: quote.vatCents,
      totalCents: quote.totalCents,
      currency: quote.currency,
      amountLabel: quote.amountLabel,
      vatLabel: quote.vatLabel,
      totalLabel: quote.totalLabel,
      vatRateBp: VAT_RATE_BP,
    });
  },
);

billingRouter.post(
  "/mock-pay",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    if (process.env.NODE_ENV === "production" || !mockPayAllowed()) {
      res.status(503).json({ error: MOCK_PAY_DISABLED });
      return;
    }

    const planCode =
      typeof req.body?.planCode === "string" ? req.body.planCode : "";
    if (!isPlanCode(planCode)) {
      res.status(400).json({ error: UNKNOWN_PLAN });
      return;
    }

    try {
      const paid = await mockPayPlan(companyId, planCode);
      res.status(201).json({
        subscription: toPublicSubscription(paid.subscription),
        invoice: toPublicInvoice(paid.invoice),
      });
    } catch (err: unknown) {
      if (isBillingSchemaMissing(err)) {
        res.status(503).json({ error: BILLING_UNAVAILABLE });
        return;
      }
      if (err instanceof Error && err.message === NO_SUBSCRIPTION) {
        res.status(404).json({ error: NO_SUBSCRIPTION });
        return;
      }
      throw err;
    }
  },
);

billingRouter.get(
  "/invoices",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    try {
      const invoices = await listCompanyInvoices(companyId);
      res.json({ invoices: invoices.map(toPublicInvoice) });
    } catch (err: unknown) {
      if (isBillingSchemaMissing(err)) {
        res.status(503).json({ error: BILLING_UNAVAILABLE });
        return;
      }
      throw err;
    }
  },
);

billingRouter.post(
  "/cancel",
  requireAuth,
  requireRole("company_admin"),
  async (req, res) => {
    const companyId = requireCompanyId(req.user, res);
    if (companyId === null) return;

    try {
      const row = await cancelCompanySubscription(companyId);
      if (!row) {
        res.status(404).json({ error: NO_SUBSCRIPTION });
        return;
      }
      res.json(toPublicSubscription(row));
    } catch (err: unknown) {
      if (isBillingSchemaMissing(err)) {
        res.status(503).json({ error: BILLING_UNAVAILABLE });
        return;
      }
      throw err;
    }
  },
);
