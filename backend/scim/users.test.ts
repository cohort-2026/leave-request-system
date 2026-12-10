import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";
import { hashScimToken } from "./tokens.js";

process.env.DATABASE_URL ??= "postgres://localhost/scim-tests";
const [{ scimRouter }, { pool }] = await Promise.all([
  import("./users.js"),
  import("../db.js"),
]);
const express = (await import("express")).default;

after(async () => {
  await pool.end();
});

describe("SCIM Users API", () => {
  it("applies userName filtering within the bearer token's company", async () => {
    const token = "test-scim-token-abcdefghijklmnopqrstuvwxyz0123456789";
    const originalQuery = pool.query;
    let listParameters: unknown[] | undefined;
    pool.query = (async (
      query: string | { text?: string },
      values?: unknown[],
    ) => {
      const text = typeof query === "string" ? query : query.text ?? "";
      if (text.includes("FROM company_scim_tokens")) {
        assert.equal(values?.[0], hashScimToken(token));
        return { rows: [{ company_id: 7 }] };
      }
      if (text.includes("COUNT(*)::INTEGER AS total")) {
        assert.deepEqual(values, [7, "staff@example.test"]);
        return { rows: [{ total: 1 }] };
      }
      if (text.includes("FROM users") && text.includes("LIMIT $3 OFFSET $4")) {
        listParameters = values;
        return {
          rows: [
            {
              id: 21,
              email: "staff@example.test",
              first_name: "Casey",
              last_name: "Jones",
              phone: "+1 555 0100",
              status: "active",
              created_at: new Date("2026-01-02T03:04:05.000Z"),
            },
          ],
        };
      }
      throw new Error(`Unexpected SCIM query: ${text}`);
    }) as typeof pool.query;

    const app = express();
    app.use("/scim/v2", scimRouter);
    const server = app.listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const url = new URL("/scim/v2/Users", `http://127.0.0.1:${address.port}`);
      url.searchParams.set("filter", 'userName eq "STAFF@example.test"');
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });

      assert.equal(response.status, 200);
      assert.match(
        response.headers.get("content-type") ?? "",
        /application\/scim\+json/,
      );
      assert.deepEqual(listParameters, [7, "staff@example.test", 100, 0]);
      assert.deepEqual(await response.json(), {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
        totalResults: 1,
        startIndex: 1,
        itemsPerPage: 1,
        Resources: [
          {
            schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
            id: "21",
            userName: "staff@example.test",
            name: { givenName: "Casey", familyName: "Jones" },
            displayName: "Casey Jones",
            phoneNumbers: [
              { value: "+1 555 0100", type: "work", primary: true },
            ],
            active: true,
            meta: {
              resourceType: "User",
              created: "2026-01-02T03:04:05.000Z",
              location: `http://127.0.0.1:${address.port}/scim/v2/Users/21`,
            },
          },
        ],
      });
    } finally {
      pool.query = originalQuery;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
