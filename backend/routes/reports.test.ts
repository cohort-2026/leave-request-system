import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/reports-tests";
const {
  buildPayrollRows,
  calculateLiability,
  csvDocument,
  splitLeaveByMonth,
  summarizeMonthlyLeave,
} = await import("./reports.js");

const weekdays = {
  mondayIsWorking: true,
  tuesdayIsWorking: true,
  wednesdayIsWorking: true,
  thursdayIsWorking: true,
  fridayIsWorking: true,
  saturdayIsWorking: false,
  sundayIsWorking: false,
};

describe("splitLeaveByMonth", () => {
  it("counts Thandi's Dec 21-Jan 1 leave as 8 December days and 0 January days", () => {
    assert.deepEqual(
      splitLeaveByMonth(
        {
          start_date: "2026-12-21",
          end_date: "2027-01-01",
          start_half: "full",
          end_half: "full",
        },
        weekdays,
        ["2026-12-25", "2027-01-01"],
      ),
      [
        { month: "2026-12", workingDays: 8 },
        { month: "2027-01", workingDays: 0 },
      ],
    );
  });
});

describe("report aggregation", () => {
  it("sums only approved Unpaid days into the payroll unpaid-days column", () => {
    const payrollRows = buildPayrollRows([
      {
        requestId: 1,
        employeeId: 7,
        employeeNumber: "E-7",
        employeeName: "Thandi",
        employeeEmail: "thandi@example.test",
        leaveType: "Annual",
        dailyRateZar: 1000,
        month: "2026-12",
        workingDays: 8,
      },
      {
        requestId: 2,
        employeeId: 7,
        employeeNumber: "E-7",
        employeeName: "Thandi",
        employeeEmail: "thandi@example.test",
        leaveType: "Unpaid",
        dailyRateZar: 1000,
        month: "2026-12",
        workingDays: 2,
      },
    ]);

    assert.equal(payrollRows.length, 1);
    assert.equal(payrollRows[0].approvedLeaveDays, 10);
    assert.equal(payrollRows[0].unpaidDays, 2);
    assert.equal(payrollRows[0].unpaidDeductionZar, 2000);
    assert.equal(
      summarizeMonthlyLeave([
        {
          requestId: 1,
          employeeId: 7,
          employeeNumber: "E-7",
          employeeName: "Thandi",
          employeeEmail: "thandi@example.test",
          leaveType: "Annual",
          dailyRateZar: 1000,
          month: "2026-12",
          workingDays: 8,
        },
        {
          requestId: 2,
          employeeId: 7,
          employeeNumber: "E-7",
          employeeName: "Thandi",
          employeeEmail: "thandi@example.test",
          leaveType: "Unpaid",
          dailyRateZar: 1000,
          month: "2026-12",
          workingDays: 2,
        },
      ]).unpaidDays,
      2,
    );
  });

  it("computes the R412,300 liability from annual days and daily rates", () => {
    assert.deepEqual(
      calculateLiability([
        { employee_id: 1, available_days: "10", daily_rate_zar: "20000.00" },
        { employee_id: 2, available_days: "6", daily_rate_zar: "35000.00" },
        { employee_id: 3, available_days: "2", daily_rate_zar: "1150.00" },
      ]),
      {
        annualLeaveDaysAvailable: 18,
        totalLiabilityZar: 412300,
        employeeCount: 3,
        employeesWithDailyRate: 3,
        employeesMissingDailyRate: 0,
      },
    );
  });

  it("does not claim a complete liability when a positive balance is unpriced", () => {
    assert.equal(
      calculateLiability([
        { employee_id: 1, available_days: "5", daily_rate_zar: null },
      ]).totalLiabilityZar,
      null,
    );
  });
});

describe("csvDocument", () => {
  it("includes a UTF-8 BOM, CSV quoting, and formula-injection protection", () => {
    const csv = csvDocument(["employee_name", "note"], [
      ["=1+1", 'Said "hello",\nthen left'],
    ]);
    assert.equal(csv.charCodeAt(0), 0xfeff);
    assert.match(csv, /"'=1\+1"/);
    assert.match(csv, /"Said ""hello"",\nthen left"/);
    assert.ok(csv.endsWith("\r\n"));
  });
});
