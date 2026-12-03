import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accruedMonthCount,
  cycleWindow,
  eligibilityDate,
  isEligibleOn,
  monthlyAccrualAmount,
  monthsOfService,
  proRataAllowance,
  roundToHalfDay,
  sickDaysFromWorked,
} from "./cycles.js";

describe("cycleWindow", () => {
  it("uses the calendar year for annual leave", () => {
    assert.deepEqual(cycleWindow("calendar", "2026-07-01", "2026-11-10"), {
      start: "2026-01-01",
      end: "2026-12-31",
    });
  });

  it("opens Thandi's 36-month sick cycle from her start date", () => {
    assert.deepEqual(cycleWindow("months_36", "2024-03-01", "2026-12-03"), {
      start: "2024-03-01",
      end: "2027-02-28",
    });
  });

  it("uses the employment anniversary as the cycle start", () => {
    assert.deepEqual(cycleWindow("anniversary", "2025-09-15", "2026-11-10"), {
      start: "2026-09-15",
      end: "2027-09-14",
    });
  });
});

describe("pro-rata and monthly accrual", () => {
  it("grants Kagiso 7.5 annual days from 1 Jul in a calendar year", () => {
    assert.equal(proRataAllowance(15, "2026-07-01", "2026-01-01", "calendar"), 7.5);
  });

  it("keeps a full year when the person started before the cycle", () => {
    assert.equal(proRataAllowance(15, "2025-03-01", "2026-01-01", "calendar"), 15);
  });

  it("earns 1.25 days each month of a 15-day year", () => {
    assert.equal(monthlyAccrualAmount(15), 1.25);
  });

  it("counts Jul–Nov as five accrued months on 10 Nov", () => {
    assert.equal(
      accruedMonthCount("2026-07-01", "2026-11-10", "2026-01-01", "2026-12-31"),
      5,
    );
    assert.equal(monthlyAccrualAmount(15) * 5, 6.25);
  });

  it("rounds grants to the nearest half day", () => {
    assert.equal(roundToHalfDay(1.25), 1.5);
    assert.equal(roundToHalfDay(15 * (1 / 12)), 1.5);
  });
});

describe("eligibility and sick service", () => {
  it("unlocks family responsibility four months after 1 Jul", () => {
    assert.equal(eligibilityDate("2026-07-01", 4), "2026-11-01");
    assert.equal(isEligibleOn("2026-07-01", 4, "2026-10-31"), false);
    assert.equal(isEligibleOn("2026-07-01", 4, "2026-11-01"), true);
  });

  it("treats the first six months as probation for sick leave", () => {
    assert.equal(monthsOfService("2026-07-01", "2026-12-31"), 5);
    assert.equal(monthsOfService("2026-07-01", "2027-01-01"), 6);
    assert.equal(sickDaysFromWorked(25), 0);
    assert.equal(sickDaysFromWorked(26), 1);
    assert.equal(sickDaysFromWorked(52), 2);
  });
});
