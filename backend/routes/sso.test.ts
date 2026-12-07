import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";
import jwt from "jsonwebtoken";

process.env.DATABASE_URL ??= "postgres://localhost/leave-sso-tests";
process.env.JWT_SECRET = "sso-callback-test-secret";
process.env.ALLOW_MOCK_SSO = "true";
process.env.NODE_ENV = "test";

const [{ authSsoRouter }, { pool }, { mockOidcCodeForEmail }] =
  await Promise.all([
    import("./sso.js"),
    import("../db.js"),
    import("../auth/mockOidc.js"),
  ]);
const express = (await import("express")).default;

after(async () => {
  await pool.end();
});

describe("mock SSO callback", () => {
  it("returns to password login without creating a session", async () => {
    const originalQuery = pool.query;
    pool.query = (async (query: string | { text?: string }) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM company_oidc_settings")) {
        return {
          rows: [
            {
              company_id: 7,
              issuer: "https://identity.example.test",
              client_id: "client",
              client_secret_cipher: "encrypted",
              email_domain: "example.test",
              enabled: true,
            },
          ],
        };
      }
      if (text.includes("FROM users")) {
        return { rows: [{ status: "active" }] };
      }
      throw new Error("Unexpected SSO callback query");
    }) as typeof pool.query;

    const app = express();
    app.use("/api/auth", authSsoRouter);
    const server = app.listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");

      const email = "staff@example.test";
      const state = jwt.sign(
        { companyId: 7, purpose: "sso-mock" },
        process.env.JWT_SECRET,
        { expiresIn: "10m" },
      );
      const url = new URL(
        "/api/auth/sso/callback",
        `http://127.0.0.1:${address.port}`,
      );
      url.searchParams.set("code", mockOidcCodeForEmail(email));
      url.searchParams.set("state", state);

      const response = await fetch(url, { redirect: "manual" });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("set-cookie"), null);

      const loginUrl = new URL(response.headers.get("location") ?? "");
      assert.equal(loginUrl.pathname, "/login");
      assert.equal(loginUrl.searchParams.get("mockSso"), "verified");
      assert.equal(loginUrl.searchParams.get("email"), email);
    } finally {
      pool.query = originalQuery;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
