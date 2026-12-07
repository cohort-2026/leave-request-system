import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PoolClient } from "pg";

process.env.DATABASE_URL ??= "postgres://localhost/leave-balance-tests";
const { insertBalanceEntry } = await import("./ledger.js");

describe("insertBalanceEntry", () => {
  it("skips a second accrual for the same month", async () => {
    let inserts = 0;
    const executor = {
      query: async () => {
        inserts += 1;
        if (inserts === 1) return { rowCount: 1, rows: [] };
        const error = Object.assign(new Error("duplicate"), { code: "23505" });
        throw error;
      },
    } as unknown as PoolClient;

    assert.equal(
      await insertBalanceEntry(executor, {
        companyId: 1,
        balanceId: 9,
        kind: "accrual",
        days: 1.25,
        effectiveOn: "2026-12-01",
        note: "Accrual 2026-12",
      }),
      true,
    );
    assert.equal(
      await insertBalanceEntry(executor, {
        companyId: 1,
        balanceId: 9,
        kind: "accrual",
        days: 1.25,
        effectiveOn: "2026-12-01",
        note: "Accrual 2026-12",
      }),
      false,
    );
  });
});
