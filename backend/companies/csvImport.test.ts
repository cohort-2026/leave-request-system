import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CsvParseError, parseCsv, parseStaffImportCsv } from "./csvImport.js";

describe("staff import CSV parsing", () => {
  it("parses quoted commas, escaped quotes, and embedded newlines", () => {
    const records = parseCsv(
      'email,name,note\r\none@example.com,"Lee, Sam","Said ""hello"""\r\ntwo@example.com,Jo,"line 1\nline 2"',
    );

    assert.deepEqual(records, [
      {
        rowNumber: 1,
        fields: ["email", "name", "note"],
      },
      {
        rowNumber: 2,
        fields: ["one@example.com", "Lee, Sam", 'Said "hello"'],
      },
      {
        rowNumber: 3,
        fields: ["two@example.com", "Jo", "line 1\nline 2"],
      },
    ]);
  });

  it("normalizes headers and requires one unique email column", () => {
    const csv = parseStaffImportCsv("\uFEFF Email ,Role\nuser@example.com,manager");
    assert.deepEqual(csv.headers, ["email", "role"]);
    assert.equal(csv.rows[0].rowNumber, 2);

    assert.throws(
      () => parseStaffImportCsv("name,role\nLee,staff"),
      (error: unknown) =>
        error instanceof CsvParseError &&
        error.message === "CSV must include an email header",
    );
    assert.throws(
      () => parseStaffImportCsv("email, EMAIL\none@example.com,other@example.com"),
      /Import CSV headers must be unique/,
    );
    assert.deepEqual(
      parseStaffImportCsv("email,source,source\nuser@example.com,a,b").rows.length,
      1,
    );
  });

  it("reports malformed quotes with their physical row number", () => {
    assert.throws(
      () => parseCsv('email,name\none@example.com,"Unfinished'),
      (error: unknown) =>
        error instanceof CsvParseError &&
        error.message === "Unclosed quoted field" &&
        error.rowNumber === 2,
    );
  });
});
