import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  goodToKnowNotes,
  policySentences,
  policySummary,
  type LeavePolicyRules,
  type LeavePolicyType,
} from "./policyPage.js";

const annual: LeavePolicyType = {
  name: "Annual",
  defaultDays: 15,
  hasBalance: true,
  cycleKind: "calendar",
  accrual: "monthly",
  eligibleAfterMonths: 0,
  allowBackdate: false,
  requiresDocumentAfterDays: null,
  ignoresBlocks: false,
  carryOverCap: 5,
  carryOverExpiryMonths: 6,
};

const sick: LeavePolicyType = {
  name: "Sick",
  defaultDays: 30,
  hasBalance: true,
  cycleKind: "months_36",
  accrual: "upfront",
  eligibleAfterMonths: 0,
  allowBackdate: true,
  requiresDocumentAfterDays: 2,
  ignoresBlocks: true,
  carryOverCap: 0,
  carryOverExpiryMonths: 0,
};

const family: LeavePolicyType = {
  name: "Family responsibility",
  defaultDays: 3,
  hasBalance: true,
  cycleKind: "calendar",
  accrual: "upfront",
  eligibleAfterMonths: 4,
  allowBackdate: true,
  requiresDocumentAfterDays: null,
  ignoresBlocks: true,
  carryOverCap: 0,
  carryOverExpiryMonths: 0,
};

const rules: LeavePolicyRules = {
  minNoticeDays: 14,
  staffReviewer: "manager",
  hrStepMinDays: 8,
  hrStepUnpaid: true,
  medicalDocumentAfterWorkingDays: 2,
};

describe("policySummary", () => {
  it("describes monthly annual leave in one sentence", () => {
    assert.equal(
      policySummary(annual),
      "15 days a year, earned monthly (1.25 per month).",
    );
  });

  it("describes unpaid leave as unlimited", () => {
    assert.match(
      policySummary({
        ...annual,
        name: "Unpaid",
        hasBalance: false,
        defaultDays: 0,
      }),
      /no day limit/i,
    );
  });
});

describe("policySentences", () => {
  it("covers days, cycle, notice, certificate, blocks and who approves", () => {
    const sentences = policySentences(annual, rules, [
      {
        startsOn: "2026-12-14",
        endsOn: "2026-12-18",
        mode: "block",
        reason: "Festive delivery peak",
        departmentName: "Operations",
      },
    ]);
    assert.ok(sentences.some((line) => line.includes("15 days a year")));
    assert.ok(sentences.some((line) => /1 January to 31 December/.test(line)));
    assert.ok(sentences.some((line) => /14 days' notice/.test(line)));
    assert.ok(
      policySentences(
        annual,
        { ...rules, minNoticeDays: 1 },
        [],
      ).some((line) => /1 day's notice/.test(line)),
    );
    assert.ok(sentences.some((line) => /Your manager approves/.test(line)));
    assert.ok(sentences.some((line) => /HR also reviews/.test(line)));
    assert.ok(sentences.some((line) => /Festive delivery peak/.test(line)));
    assert.ok(sentences.some((line) => /carry into the next cycle/.test(line)));
  });

  it("explains sick notes and skips notice for sick leave", () => {
    const sentences = policySentences(sick, rules, []);
    assert.ok(
      sentences.some((line) =>
        /more than 2 consecutive working days/.test(line),
      ),
    );
    assert.ok(sentences.every((line) => !/notice/.test(line)));
    assert.ok(sentences.some((line) => /Blackout dates do not apply/.test(line)));
  });
});

describe("goodToKnowNotes", () => {
  it("points staff at sick notes and family responsibility", () => {
    const notes = goodToKnowNotes([annual, sick, family], rules);
    assert.equal(notes.length, 2);
    assert.match(notes[0].text, /supporting document/i);
    assert.match(notes[1].text, /3 days a year/);
    assert.equal(notes[1].leaveTypeName, "Family responsibility");
  });
});
