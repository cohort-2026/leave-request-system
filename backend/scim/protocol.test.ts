import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  displayNameFromNames,
  parseUserNameFilter,
  workPhoneFromScim,
} from "./protocol.js";

describe("SCIM userName filter", () => {
  it("parses the supported email equality filter case-insensitively", () => {
    assert.deepEqual(
      parseUserNameFilter(' UserName EQ "SCIM.User@example.com" '),
      { email: "scim.user@example.com" },
    );
  });

  it("rejects unsupported filters", () => {
    assert.equal(parseUserNameFilter('active eq "true"'), "invalid");
  });
});

describe("SCIM user attributes", () => {
  it("maps work phone numbers and ignores non-work numbers", () => {
    assert.equal(
      workPhoneFromScim([
        { type: "mobile", value: "111" },
        { type: "work", value: "222" },
      ]),
      "222",
    );
  });

  it("uses email as the display-name fallback when the name is empty", () => {
    assert.equal(displayNameFromNames(null, " ", "staff@example.com"), "staff@example.com");
  });
});
