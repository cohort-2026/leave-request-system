import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/home-tests";
const {
  currentWeekRange,
  toHomeHrWaitingRequest,
  toHomeWaitingRequest,
} = await import("./home.js");

describe("currentWeekRange", () => {
  it("returns Monday through Sunday for dates in the middle of a week", () => {
    assert.deepEqual(currentWeekRange("2026-12-02"), {
      startDate: "2026-11-30",
      endDate: "2026-12-06",
    });
  });

  it("handles a week crossing the year boundary", () => {
    assert.deepEqual(currentWeekRange("2027-01-01"), {
      startDate: "2026-12-28",
      endDate: "2027-01-03",
    });
  });

  it("rejects malformed or impossible dates", () => {
    assert.throws(() => currentWeekRange("2026-2-01"));
    assert.throws(() => currentWeekRange("2026-02-30"));
  });
});

describe("toHomeWaitingRequest", () => {
  const request = {
    id: 21,
    employee_name: "A staff member",
    leave_type: "Sick",
    requires_document_after_days: 7,
    medical_document_after_working_days: 2,
    start_date: "2026-12-10",
    end_date: "2026-12-11",
    working_days_count: "2",
    supporting_file_name: null,
    clash_count: "0",
  };

  it("returns real clash and document checks for quick-approval decisions", () => {
    assert.deepEqual(toHomeWaitingRequest(request), {
      id: "21",
      employeeName: "A staff member",
      leaveType: "Sick",
      startDate: "2026-12-10",
      endDate: "2026-12-11",
      workingDays: 2,
      clashCount: 0,
      supportingFileName: null,
      documentRequired: true,
    });
  });

  it("marks an attached file while preserving the database clash count", () => {
    assert.deepEqual(
      toHomeWaitingRequest({
        ...request,
        working_days_count: "1",
        supporting_file_name: "doctor-note.pdf",
        clash_count: "3",
      }),
      {
        id: "21",
        employeeName: "A staff member",
        leaveType: "Sick",
        startDate: "2026-12-10",
        endDate: "2026-12-11",
        workingDays: 1,
        clashCount: 3,
        supportingFileName: "doctor-note.pdf",
        documentRequired: false,
      },
    );
  });
});

describe("toHomeHrWaitingRequest", () => {
  it("maps a pending HR request into the home briefing shape", () => {
    assert.deepEqual(
      toHomeHrWaitingRequest({
        id: 21,
        employee_name: "A staff member",
        leave_type: "Annual",
        start_date: "2026-12-10",
        end_date: "2026-12-11",
        working_days_count: "2",
      }),
      {
        id: "21",
        employeeName: "A staff member",
        leaveType: "Annual",
        startDate: "2026-12-10",
        endDate: "2026-12-11",
        workingDays: 2,
      },
    );
  });
});
