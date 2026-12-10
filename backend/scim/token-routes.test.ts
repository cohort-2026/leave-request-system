import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/scim-token-tests";
process.env.JWT_SECRET = "scim-token-route-test-secret";
const [{ companiesRouter }, { pool }, { signSessionToken }, { hashScimToken }] =
  await Promise.all([
    import("../routes/companies.js"),
    import("../db.js"),
    import("../session.js"),
    import("./tokens.js"),
  ]);
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

after(async () => {
  await pool.end();
});

describe("company SCIM token routes", () => {
  it("returns a token once, reports only its presence, rotates, and revokes", async () => {
    const originalQuery = pool.query;
    let tokenHash: string | null = null;
    let createdAt = new Date("2026-01-02T03:04:05.000Z");
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM users") && text.includes("users.id = $1")) {
        return {
          rows: [
            {
              id: 8,
              email: "admin@example.test",
              role: "company_admin",
              display_name: "Admin",
              status: "active",
              company_name: "Acme",
              company_id: 7,
              company_status: "active",
            },
          ],
        };
      }
      if (text.includes("INSERT INTO company_scim_tokens")) {
        tokenHash = String(values?.[1]);
        createdAt = new Date("2026-02-03T04:05:06.000Z");
        return { rows: [{ created_at: createdAt }] };
      }
      if (text.includes("SELECT created_at") && text.includes("company_scim_tokens")) {
        return {
          rows: tokenHash ? [{ created_at: createdAt }] : [],
        };
      }
      if (text.includes("DELETE FROM company_scim_tokens")) {
        tokenHash = null;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SCIM token query: ${text}`);
    }) as typeof pool.query;

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use("/api/companies", companiesRouter);
    const server = app.listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const url = `http://127.0.0.1:${address.port}/api/companies/current/scim-token`;
      const headers = {
        Cookie: `lrs_session=${signSessionToken(8)}`,
      };

      const created = await fetch(url, { method: "POST", headers });
      assert.equal(created.status, 201);
      const firstToken = (await created.json()) as {
        token: string;
        createdAt: string;
      };
      assert.equal(tokenHash, hashScimToken(firstToken.token));
      assert.equal(firstToken.createdAt, createdAt.toISOString());

      const status = await fetch(url, { headers });
      assert.deepEqual(await status.json(), {
        configured: true,
        createdAt: createdAt.toISOString(),
      });

      const rotated = await fetch(url, { method: "POST", headers });
      const secondToken = (await rotated.json()) as { token: string };
      assert.notEqual(secondToken.token, firstToken.token);
      assert.equal(tokenHash, hashScimToken(secondToken.token));

      const revoked = await fetch(url, { method: "DELETE", headers });
      assert.equal(revoked.status, 200);
      assert.deepEqual(await revoked.json(), {
        ok: true,
        configured: false,
      });
    } finally {
      pool.query = originalQuery;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
