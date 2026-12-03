export type CycleKind = "calendar" | "anniversary" | "months_36";
export type AccrualKind = "upfront" | "monthly";

export const BCEA_SICK_CYCLE_DAYS = 30;
export const SICK_PROBATION_MONTHS = 6;
export const SICK_DAYS_PER_WORKED = 26;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const { year, month, day } = dateParts(value);
  return day >= 1 && day <= daysInMonth(year, month);
}

export function isIsoMonth(value: string): boolean {
  return ISO_MONTH.test(value);
}

export function dateParts(isoDate: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = ISO_DATE.exec(isoDate);
  if (!match) {
    throw new RangeError(`Invalid calendar date: ${isoDate}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addCalendarMonths(isoDate: string, months: number): string {
  const { year, month, day } = dateParts(isoDate);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return formatIsoDate(
    nextYear,
    nextMonth,
    Math.min(day, daysInMonth(nextYear, nextMonth)),
  );
}

export function addCalendarDays(isoDate: string, days: number): string {
  const timestamp = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) {
    throw new RangeError(`Invalid calendar date: ${isoDate}`);
  }
  return new Date(timestamp + days * 86_400_000).toISOString().slice(0, 10);
}

export function yearMonth(isoDate: string): string {
  return isoDate.slice(0, 7);
}

export function monthStart(yearMonthValue: string): string {
  if (!isIsoMonth(yearMonthValue)) {
    throw new RangeError(`Invalid year-month: ${yearMonthValue}`);
  }
  return `${yearMonthValue}-01`;
}

export function monthEnd(yearMonthValue: string): string {
  const start = monthStart(yearMonthValue);
  const { year, month } = dateParts(start);
  return formatIsoDate(year, month, daysInMonth(year, month));
}

export function addYearMonths(yearMonthValue: string, months: number): string {
  return yearMonth(addCalendarMonths(monthStart(yearMonthValue), months));
}

export function roundToHalfDay(days: number): number {
  return Math.round(days * 2) / 2;
}

export function roundDays(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

export function roundLedgerDays(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function cycleWindow(
  kind: CycleKind,
  employmentStart: string,
  asOf: string,
): { start: string; end: string } {
  if (kind === "calendar") {
    const year = dateParts(asOf).year;
    return {
      start: `${year}-01-01`,
      end: `${year}-12-31`,
    };
  }

  if (kind === "anniversary") {
    const origin = dateParts(employmentStart);
    const asOfParts = dateParts(asOf);
    let years = asOfParts.year - origin.year;
    let start = addCalendarMonths(employmentStart, years * 12);
    if (start > asOf) {
      years -= 1;
      start = addCalendarMonths(employmentStart, years * 12);
    }
    if (start < employmentStart) start = employmentStart;
    return {
      start,
      end: addCalendarDays(addCalendarMonths(start, 12), -1),
    };
  }

  const origin = dateParts(employmentStart);
  const asOfParts = dateParts(asOf);
  let months =
    (asOfParts.year - origin.year) * 12 + (asOfParts.month - origin.month);
  if (asOfParts.day < origin.day) months -= 1;
  if (months < 0) months = 0;
  const periods = Math.floor(months / 36);
  const start = addCalendarMonths(employmentStart, periods * 36);
  return {
    start,
    end: addCalendarDays(addCalendarMonths(start, 36), -1),
  };
}

export function monthsLeftInCalendarYear(employmentStart: string): number {
  const month = dateParts(employmentStart).month;
  return 12 - month + 1;
}

export function proRataAllowance(
  annualDays: number,
  employmentStart: string,
  cycleStart: string,
  cycleKind: CycleKind,
): number {
  if (annualDays <= 0) return 0;
  if (cycleKind !== "calendar" || employmentStart <= cycleStart) {
    return roundToHalfDay(annualDays);
  }
  return roundToHalfDay(
    (annualDays * monthsLeftInCalendarYear(employmentStart)) / 12,
  );
}

export function monthlyAccrualAmount(annualDays: number): number {
  return roundLedgerDays(annualDays / 12);
}

export function accruedMonthCount(
  employmentStart: string,
  asOf: string,
  cycleStart: string,
  cycleEnd: string,
): number {
  const from = maxIso(
    yearMonth(maxIso(employmentStart, cycleStart)),
    yearMonth(cycleStart),
  );
  const to = minIso(yearMonth(minIso(asOf, cycleEnd)), yearMonth(cycleEnd));
  if (to < from) return 0;
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1;
}

export function eligibilityDate(
  employmentStart: string,
  eligibleAfterMonths: number,
): string {
  if (eligibleAfterMonths <= 0) return employmentStart;
  return addCalendarMonths(employmentStart, eligibleAfterMonths);
}

export function isEligibleOn(
  employmentStart: string,
  eligibleAfterMonths: number,
  asOf: string,
): boolean {
  return asOf >= eligibilityDate(employmentStart, eligibleAfterMonths);
}

export function monthsOfService(employmentStart: string, asOf: string): number {
  if (asOf < employmentStart) return 0;
  const start = dateParts(employmentStart);
  const current = dateParts(asOf);
  let months =
    (current.year - start.year) * 12 + (current.month - start.month);
  if (current.day < start.day) months -= 1;
  return Math.max(0, months);
}

export function sickDaysFromWorked(workingDaysWorked: number): number {
  if (workingDaysWorked <= 0) return 0;
  return Math.floor(workingDaysWorked / SICK_DAYS_PER_WORKED);
}

export function cycleAllowance(input: {
  name: string;
  defaultDays: number;
  cycleKind: CycleKind;
}): number {
  if (
    input.cycleKind === "months_36" &&
    input.name.trim().toLocaleLowerCase() === "sick"
  ) {
    return Math.max(input.defaultDays, BCEA_SICK_CYCLE_DAYS);
  }
  return input.defaultDays;
}

function maxIso(left: string, right: string): string {
  return left >= right ? left : right;
}

function minIso(left: string, right: string): string {
  return left <= right ? left : right;
}
