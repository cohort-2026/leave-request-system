import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/billing-api-tests";
process.env.JWT_SECRET = "billing-api-tests-secret";
process.env.NODE_ENV = "test";

const [{ billingRouter }, { pool }, { signSessionToken }] = await Promise.all([
  import("./billing.js"),
  import("../db.js"),
  import("../session.js"),
]);
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

after(async () => {
  await pool.end();
});

type Role = "staff" | "manager" | "company_admin" | "platform";

const users: Record<Role, Record<string, unknown>> = {
  staff: {
    id: 10,
    email: "staff@acme.test",
    role: "staff",
    display_name: "Staff",
    status: "active",
    company_name: "Acme",
    company_id: 3,
    company_status: "active",
  },
  manager: {
    id: 11,
    email: "manager@acme.test",
    role: "manager",
    display_name: "Manager",
    status: "active",
    company_name: "Acme",
    company_id: 3,
    company_status: "active",
  },
  company_admin: {
    id: 12,
    email: "admin@acme.test",
    role: "company_admin",
    display_name: "Admin",
    status: "active",
    company_name: "Acme",
    company_id: 3,
    company_status: "active",
  },
  platform: {
    id: 9,
    email: "platform@leave.local",
    role: "platform",
    display_name: "Platform",
    status: "active",
    company_name: null,
    company_id: null,
    company_status: null,
  },
};

const starterSubscription = {
  plan_code: "starter",
  plan_name: "Starter",
  amount_cents: 19900,
  seat_limit: 15,
  status: "trialing",
  trial_ends_at: new Date("2026-12-20T00:00:00.000Z"),
  current_period_end: null,
  vat_rate_bp: 1500,
  billing_email: "accounts@acme.test",
  vat_number: "4123456789",
  seats_used: 4,
};

const growthPaid = {
  plan_code: "growth",
  plan_name: "Growth",
  amount_cents: 49900,
  seat_limit: 50,
  status: "active",
  trial_ends_at: null,
  current_period_end: new Date("2027-01-11T00:00:00.000Z"),
  vat_rate_bp: 1500,
  billing_email: "accounts@acme.test",
  vat_number: "4123456789",
  seats_used: 4,
  invoice_id: 88,
  invoice_amount_cents: 49900,
  invoice_vat_cents: 7485,
  invoice_total_cents: 57385,
  invoice_currency: "ZAR",
  invoice_status: "paid",
  period_start: new Date("2026-12-11T00:00:00.000Z"),
  period_end: new Date("2027-01-11T00:00:00.000Z"),
  invoice_created_at: new Date("2026-12-11T00:00:00.000Z"),
};

async function withBillingServer(
  role: Role,
  run: (baseUrl: string, cookie: string) => Promise<void>,
) {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use("/api/billing", billingRouter);
  const server = app.listen(0, "127.0.0.1");

  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/billing`;
    const cookie = `lrs_session=${signSessionToken(Number(users[role].id))}`;
    await run(baseUrl, cookie);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function isAuthQuery(text: string): boolean {
  return text.includes("FROM users") && text.includes("WHERE users.id = $1");
}

describe("billing catalog and subscription APIs", () => {
  it("returns the public ZAR catalog without login", async () => {
    await withBillingServer("staff", async (baseUrl) => {
      const response = await fetch(`${baseUrl}/plans`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.currency, "ZAR");
      assert.equal(body.vatRateBp, 1500);
      assert.deepEqual(
        body.plans.map((plan: { code: string; amountCents: number; amountLabel: string }) => ({
          code: plan.code,
          amountCents: plan.amountCents,
          amountLabel: plan.amountLabel,
        })),
        [
          { code: "starter", amountCents: 19900, amountLabel: "R199" },
          { code: "growth", amountCents: 49900, amountLabel: "R499" },
          { code: "business", amountCents: 119900, amountLabel: "R1 199" },
        ],
      );
    });
  });

  it("lets a company admin read plan, status, seats, and ZAR cents", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      if (text.includes("INNER JOIN subscriptions")) {
        return { rows: [starterSubscription] };
      }
      throw new Error(`Unexpected subscription query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/subscription`, {
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          plan: {
            code: "starter",
            name: "Starter",
            amountCents: 19900,
            amountLabel: "R199",
            seatLimit: 15,
          },
          status: "trialing",
          trialEndsAt: "2026-12-20T00:00:00.000Z",
          currentPeriodEnd: null,
          seatsUsed: 4,
          seatLimit: 15,
          currency: "ZAR",
          vatRateBp: 1500,
          nextAmountCents: 19900,
          nextVatCents: 2985,
          nextTotalCents: 22885,
          nextAmountLabel: "R199.00",
          nextVatLabel: "R29.85",
          nextTotalLabel: "R228.85",
          billingEmail: "accounts@acme.test",
          vatNumber: "4123456789",
        });
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("forbids staff and platform from reading the company subscription", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.staff] };
      }
      throw new Error(`Staff request reached a protected query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("staff", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/subscription`, {
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 403);
      });
    } finally {
      pool.query = originalQuery;
    }

    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.platform] };
      }
      throw new Error(`Platform request reached a protected query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("platform", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/subscription`, {
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 403);
      });
    } finally {
      pool.query = originalQuery;
    }
  });
});

describe("company billing checkout APIs", () => {
  it("quotes Growth with 15% VAT without activating the plan", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      throw new Error(`Checkout should not write: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/checkout`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ planCode: "growth" }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          planCode: "growth",
          planName: "Growth",
          seatLimit: 50,
          amountCents: 49900,
          vatCents: 7485,
          totalCents: 57385,
          currency: "ZAR",
          amountLabel: "R499.00",
          vatLabel: "R74.85",
          totalLabel: "R573.85",
          vatRateBp: 1500,
        });
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("mock-pays Growth to active with a 15% VAT invoice", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      if (text.includes("INSERT INTO invoices")) {
        return { rows: [growthPaid] };
      }
      throw new Error(`Unexpected mock-pay query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/mock-pay`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ planCode: "growth" }),
        });
        assert.equal(response.status, 201);
        const body = await response.json();
        assert.equal(body.subscription.plan.code, "growth");
        assert.equal(body.subscription.status, "active");
        assert.equal(body.invoice.amountCents, 49900);
        assert.equal(body.invoice.vatCents, 7485);
        assert.equal(body.invoice.totalCents, 57385);
        assert.equal(body.invoice.currency, "ZAR");
        assert.equal(body.invoice.status, "paid");
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("refuses mock-pay in production", async () => {
    const originalEnv = process.env.NODE_ENV;
    const originalQuery = pool.query;
    process.env.NODE_ENV = "production";
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      throw new Error(`Production mock-pay reached billing writes: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/mock-pay`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ planCode: "growth" }),
        });
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error:
            "Live payment is not configured yet. Development mock pay is local only.",
        });
      });
    } finally {
      process.env.NODE_ENV = originalEnv;
      pool.query = originalQuery;
    }
  });

  it("cancels the subscription without deleting the company", async () => {
    const originalQuery = pool.query;
    const seen: string[] = [];
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      seen.push(text);
      if (text.includes("UPDATE subscriptions")) {
        return { rowCount: 1, rows: [{ company_id: 3 }] };
      }
      if (text.includes("INNER JOIN subscriptions")) {
        return {
          rows: [
            {
              ...starterSubscription,
              status: "cancelled",
              trial_ends_at: null,
              current_period_end: new Date("2026-12-11T00:00:00.000Z"),
            },
          ],
        };
      }
      throw new Error(`Unexpected cancel query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const response = await fetch(`${baseUrl}/cancel`, {
          method: "POST",
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.status, "cancelled");
        assert.equal(
          seen.some((sql) => sql.includes("DELETE FROM companies")),
          false,
        );
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("lists company invoices and updates the billing profile", async () => {
    const originalQuery = pool.query;
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.company_admin] };
      }
      if (text.includes("FROM invoices")) {
        return {
          rows: [
            {
              id: 88,
              amount_cents: 49900,
              vat_cents: 7485,
              total_cents: 57385,
              currency: "ZAR",
              status: "paid",
              period_start: new Date("2026-12-11T00:00:00.000Z"),
              period_end: new Date("2027-01-11T00:00:00.000Z"),
              created_at: new Date("2026-12-11T00:00:00.000Z"),
            },
          ],
        };
      }
      if (text.includes("UPDATE companies SET")) {
        assert.equal(values?.[1], "finance@acme.test");
        return { rowCount: 1, rows: [] };
      }
      if (text.includes("INNER JOIN subscriptions")) {
        return {
          rows: [
            {
              ...starterSubscription,
              billing_email: "finance@acme.test",
            },
          ],
        };
      }
      throw new Error(`Unexpected billing query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("company_admin", async (baseUrl, cookie) => {
        const invoices = await fetch(`${baseUrl}/invoices`, {
          headers: { Cookie: cookie },
        });
        assert.equal(invoices.status, 200);
        const invoiceBody = await invoices.json();
        assert.equal(invoiceBody.invoices[0].totalLabel, "R573.85");
        assert.equal(invoiceBody.invoices[0].status, "paid");

        const profile = await fetch(`${baseUrl}/profile`, {
          method: "PATCH",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ billingEmail: "finance@acme.test" }),
        });
        assert.equal(profile.status, 200);
        const profileBody = await profile.json();
        assert.equal(profileBody.billingEmail, "finance@acme.test");
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("forbids staff from mock-pay, invoices, and cancel", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (isAuthQuery(text)) {
        return { rows: [users.staff] };
      }
      throw new Error(`Staff request reached a protected query: ${text}`);
    }) as typeof pool.query;

    try {
      await withBillingServer("staff", async (baseUrl, cookie) => {
        for (const path of ["/mock-pay", "/invoices", "/cancel", "/checkout"]) {
          const response = await fetch(`${baseUrl}${path}`, {
            method: path === "/invoices" ? "GET" : "POST",
            headers: {
              Cookie: cookie,
              "Content-Type": "application/json",
            },
            body:
              path === "/invoices"
                ? undefined
                : JSON.stringify({ planCode: "growth" }),
          });
          assert.equal(response.status, 403, path);
        }
      });
    } finally {
      pool.query = originalQuery;
    }
  });
});
