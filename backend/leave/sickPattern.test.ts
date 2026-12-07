import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isSickPattern,
  sickPatternWindowStart,
} from "./sickPattern.js";

describe("sick pattern window", () => {
  it("starts exactly eight weeks before today", () => {
    assert.equal(sickPatternWindowStart("2026-12-07"), "2026-10-12");
  });

  it("flags only more than two sick requests", () => {
    assert.equal(isSickPattern(2), false);
    assert.equal(isSickPattern(3), true);
  });
});
