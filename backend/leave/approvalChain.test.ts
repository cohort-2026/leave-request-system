import assert from "node:assert/strict";
import test from "node:test";
import { requiresHrReview } from "./approvalChain.js";

test("HR review triggers for long, unpaid, and certified sick leave", () => {
  assert.equal(
    requiresHrReview({
      leaveType: "Annual",
      workingDays: 8,
      hrStepMinDays: 8,
      hrStepUnpaid: true,
      hasSupportingDocument: false,
    }),
    true,
  );
  assert.equal(
    requiresHrReview({
      leaveType: "Unpaid",
      workingDays: 1,
      hrStepMinDays: 8,
      hrStepUnpaid: true,
      hasSupportingDocument: false,
    }),
    true,
  );
  assert.equal(
    requiresHrReview({
      leaveType: "Sick",
      workingDays: 2,
      hrStepMinDays: 8,
      hrStepUnpaid: true,
      hasSupportingDocument: true,
    }),
    true,
  );
});

test("short, paid leave without a certificate skips HR", () => {
  assert.equal(
    requiresHrReview({
      leaveType: "Annual",
      workingDays: 2,
      hrStepMinDays: 8,
      hrStepUnpaid: true,
      hasSupportingDocument: false,
    }),
    false,
  );
});
