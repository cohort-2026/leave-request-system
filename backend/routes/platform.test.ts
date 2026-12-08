import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/platform-tests";
process.env.JWT_SECRET = "platform-api-tests-secret";
const [{ platformRouter }, { pool }, { signSessionToken }] =
  await Promise.all([
    import("./platform.js"),
    import("../db.js"),
    import("../session.js"),
  ]);
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

after(async () => {
  await pool.end();
});

async function withPlatformServer(
  role: string,
  run: (baseUrl: string) => Promise<void>,
) {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use("/api/platform", platformRouter);
  const server = app.listen(0, "127.0.0.1");

  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/platform`;
    const cookie = `lrs_session=${signSessionToken(role === "platform" ? 9 : 10)}`;
    await run(`${baseUrl}|${cookie}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

describe("platform company API", () => {
  it("returns company, subscription, seats, and creation time to platform", async () => {
    const originalQuery = pool.query;
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM users") && text.includes("WHERE users.id = $1")) {
        return {
          rows: [
            {
              id: 9,
              email: "platform@leave.local",
              role: "platform",
              display_name: "Platform",
              status: "active",
              company_name: null,
              company_id: null,
              company_status: null,
            },
          ],
        };
      }
      if (text.includes("FROM companies AS company")) {
        return {
          rows: [
            {
              id: 3,
              name: "Acme",
              slug: "acme",
              status: "active",
              plan_code: "starter",
              subscription_status: "trialing",
              plan_name: "Starter",
              seat_limit: 15,
              seats_used: 4,
              created_at: new Date("2026-03-04T05:06:07.000Z"),
            },
          ],
        };
      }
      throw new Error(`Unexpected platform query: ${text} ${values ?? ""}`);
    }) as typeof pool.query;

    try {
      await withPlatformServer("platform", async (context) => {
        const [baseUrl, cookie] = context.split("|");
        const response = await fetch(`${baseUrl}/companies`, {
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          companies: [
            {
              id: 3,
              name: "Acme",
              slug: "acme",
              status: "active",
              planCode: "starter",
              planName: "Starter",
              subscriptionStatus: "trialing",
              seatsUsed: 4,
              seatLimit: 15,
              createdAt: "2026-03-04T05:06:07.000Z",
            },
          ],
        });
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("rejects non-platform users from platform APIs", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM users") && text.includes("WHERE users.id = $1")) {
        return {
          rows: [
            {
              id: 10,
              email: "staff@example.test",
              role: "staff",
              display_name: "Staff",
              status: "active",
              company_name: "Acme",
              company_id: 3,
              company_status: "active",
            },
          ],
        };
      }
      throw new Error(`Non-platform request reached a protected query: ${text}`);
    }) as typeof pool.query;

    try {
      await withPlatformServer("staff", async (context) => {
        const [baseUrl, cookie] = context.split("|");
        const response = await fetch(`${baseUrl}/companies`, {
          headers: { Cookie: cookie },
        });
        assert.equal(response.status, 403);
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("suspends and reactivates a company through the status endpoint", async () => {
    const originalQuery = pool.query;
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM users") && text.includes("WHERE users.id = $1")) {
        return {
          rows: [
            {
              id: 9,
              email: "platform@leave.local",
              role: "platform",
              display_name: "Platform",
              status: "active",
              company_name: null,
              company_id: null,
              company_status: null,
            },
          ],
        };
      }
      if (text.includes("UPDATE companies SET status")) {
        assert.deepEqual(values, ["suspended", 44]);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected platform status query: ${text}`);
    }) as typeof pool.query;

    try {
      await withPlatformServer("platform", async (context) => {
        const [baseUrl, cookie] = context.split("|");
        const response = await fetch(`${baseUrl}/companies/44`, {
          method: "PATCH",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: "suspended" }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          ok: true,
          status: "suspended",
        });
      });
    } finally {
      pool.query = originalQuery;
    }
  });

  it("assigns Business directly without creating a payment", async () => {
    const originalQuery = pool.query;
    const statements: string[] = [];
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      statements.push(text);
      if (text.includes("FROM users") && text.includes("WHERE users.id = $1")) {
        return {
          rows: [
            {
              id: 9,
              email: "platform@leave.local",
              role: "platform",
              display_name: "Platform",
              status: "active",
              company_name: null,
              company_id: null,
              company_status: null,
            },
          ],
        };
      }
      if (text.includes("FROM plans")) {
        assert.deepEqual(values, ["business"]);
        return { rows: [{ code: "business" }] };
      }
      if (text.includes("INSERT INTO subscriptions")) {
        assert.deepEqual(values, [44, "business"]);
        assert.match(text, /UPDATE companies\s+SET trial_ends_at = NULL/);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected platform plan query: ${text}`);
    }) as typeof pool.query;

    try {
      await withPlatformServer("platform", async (context) => {
        const [baseUrl, cookie] = context.split("|");
        const response = await fetch(`${baseUrl}/companies/44/plan`, {
          method: "PATCH",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ planCode: "business" }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          ok: true,
          planCode: "business",
        });
      });
      assert.equal(statements.some((statement) => statement.includes("invoices")), false);
    } finally {
      pool.query = originalQuery;
    }
  });
});
