import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseMemberIds,
  parseOptionalManagerId,
} from "./departments.js";

describe("parseMemberIds", () => {
  it("treats a missing value as an empty roster", () => {
    assert.deepEqual(parseMemberIds(undefined), []);
  });

  it("keeps unique positive integers", () => {
    assert.deepEqual(parseMemberIds([3, 1, 3, 2]), [3, 1, 2]);
  });

  it("rejects non-arrays and invalid ids", () => {
    assert.equal(parseMemberIds("1"), undefined);
    assert.equal(parseMemberIds([0]), undefined);
    assert.equal(parseMemberIds([1.5]), undefined);
    assert.equal(parseMemberIds(["1"]), undefined);
  });
});

describe("parseOptionalManagerId", () => {
  it("clears omitted or null managers", () => {
    assert.equal(parseOptionalManagerId(undefined), null);
    assert.equal(parseOptionalManagerId(null), null);
    assert.equal(parseOptionalManagerId(""), null);
  });

  it("accepts a positive integer", () => {
    assert.equal(parseOptionalManagerId(12), 12);
  });

  it("rejects invalid ids", () => {
    assert.equal(parseOptionalManagerId(0), undefined);
    assert.equal(parseOptionalManagerId("12"), undefined);
  });
});
