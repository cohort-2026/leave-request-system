import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/auth-suspension-tests";
process.env.JWT_SECRET = "auth-suspension-tests-secret";
process.env.NODE_ENV = "test";
const [{ authRouter }, { pool }, { signSessionToken }, bcryptModule] =
  await Promise.all([
    import("./auth.js"),
    import("../db.js"),
    import("../session.js"),
    import("bcrypt"),
  ]);
const bcrypt = bcryptModule.default;
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

after(async () => {
  await pool.end();
});

describe("suspended company authentication", () => {
  it("rejects a correct password and an existing session with a clear 403", async () => {
    const originalQuery = pool.query;
    const passwordHash = await bcrypt.hash("valid-password", 4);
    pool.query = (async (
      query: string | { text?: string },
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("LEFT JOIN companies") && text.includes("FROM users")) {
        return {
          rows: [
            {
              id: 7,
              email: "admin@example.test",
              password_hash: passwordHash,
              role: "company_admin",
              display_name: "Admin",
              status: "active",
              company_name: "Acme",
              company_id: 3,
              company_status: "suspended",
            },
          ],
        };
      }
      throw new Error(`Unexpected authentication query: ${text}`);
    }) as typeof pool.query;

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use("/api/auth", authRouter);
    const server = app.listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}/api/auth`;
      const login = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@example.test",
          password: "valid-password",
        }),
      });
      assert.equal(login.status, 403);
      assert.deepEqual(await login.json(), {
        error: "This company is suspended. Contact your platform administrator.",
      });

      const me = await fetch(`${baseUrl}/me`, {
        headers: { Cookie: `lrs_session=${signSessionToken(7)}` },
      });
      assert.equal(me.status, 403);
      assert.deepEqual(await me.json(), {
        error: "This company is suspended. Contact your platform administrator.",
      });
    } finally {
      pool.query = originalQuery;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
