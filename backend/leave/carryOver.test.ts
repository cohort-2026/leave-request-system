import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expiredCarryRemaining,
  remainingCarryBuckets,
  splitCarry,
  unexpiredCarryRemaining,
} from "./carryOver.js";

describe("splitCarry", () => {
  it("carries Bongani's 5-day cap and forfeits the rest", () => {
    assert.deepEqual(splitCarry(14, 5), { carried: 5, forfeited: 9 });
  });

  it("carries all unused days when they sit under the cap", () => {
    assert.deepEqual(splitCarry(3, 5), { carried: 3, forfeited: 0 });
  });
});

describe("remainingCarryBuckets", () => {
  it("takes leave from the oldest carried days first", () => {
    const leftover = remainingCarryBuckets([
      {
        kind: "carry_in",
        days: 5,
        effectiveOn: "2027-01-01",
        expiresOn: "2027-06-30",
      },
      {
        kind: "grant",
        days: 15,
        effectiveOn: "2027-01-01",
        expiresOn: null,
      },
      {
        kind: "taken",
        days: -3,
        effectiveOn: "2027-02-10",
        expiresOn: null,
      },
    ]);
    assert.equal(leftover.length, 1);
    assert.equal(leftover[0]?.remaining, 2);
  });

  it("ignores expired leftover carry when reading a later date", () => {
    const entries = [
      {
        kind: "carry_in",
        days: 5,
        effectiveOn: "2027-01-01",
        expiresOn: "2027-06-30",
      },
      {
        kind: "taken",
        days: -2,
        effectiveOn: "2027-02-01",
        expiresOn: null,
      },
    ];
    assert.equal(expiredCarryRemaining(entries, "2027-07-01"), 3);
    assert.equal(unexpiredCarryRemaining(entries, "2027-07-01").days, 0);
    assert.equal(unexpiredCarryRemaining(entries, "2027-06-30").days, 3);
  });
});
