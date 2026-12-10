export type PolicyCycleKind = "calendar" | "anniversary" | "months_36";
export type PolicyAccrual = "upfront" | "monthly";

export type LeavePolicyType = {
  name: string;
  defaultDays: number;
  hasBalance: boolean;
  cycleKind: PolicyCycleKind;
  accrual: PolicyAccrual;
  eligibleAfterMonths: number;
  allowBackdate: boolean;
  requiresDocumentAfterDays: number | null;
  ignoresBlocks: boolean;
  carryOverCap: number;
  carryOverExpiryMonths: number;
};

export type LeavePolicyRules = {
  minNoticeDays: number;
  staffReviewer: "manager" | "company_admin";
  hrStepMinDays: number;
  hrStepUnpaid: boolean;
  medicalDocumentAfterWorkingDays: number;
};

export type LeavePolicyBlock = {
  startsOn: string;
  endsOn: string;
  mode: "block" | "warn";
  reason: string;
  departmentName: string | null;
};

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function formatPolicyDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const day = Number(match[3]);
  const month = Number(match[2]);
  return `${day} ${SHORT_MONTHS[month - 1] ?? match[2]} ${match[1]}`;
}

function formatPolicyRange(start: string, end: string): string {
  const startMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const endMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!startMatch || !endMatch) return `${start} – ${end}`;
  if (start === end) return formatPolicyDate(start);
  const sameMonth =
    startMatch[1] === endMatch[1] && startMatch[2] === endMatch[2];
  if (sameMonth) {
    return `${Number(startMatch[3])}–${Number(endMatch[3])} ${
      SHORT_MONTHS[Number(endMatch[2]) - 1]
    } ${endMatch[1]}`;
  }
  return `${formatPolicyDate(start)} – ${formatPolicyDate(end)}`;
}

function cyclePhrase(kind: PolicyCycleKind): string {
  if (kind === "months_36") return "every 36 months";
  if (kind === "anniversary") return "each employment year";
  return "a year";
}

export function policySummary(type: LeavePolicyType): string {
  if (!type.hasBalance) {
    return `${type.name} has no day limit. Your salary is reduced for each day taken.`;
  }
  const days = `${type.defaultDays} ${type.defaultDays === 1 ? "day" : "days"} ${cyclePhrase(type.cycleKind)}`;
  if (type.accrual === "monthly") {
    const monthly = Math.round((type.defaultDays / 12) * 100) / 100;
    return `${days}, earned monthly (${monthly} per month).`;
  }
  return `${days}.`;
}

function documentSentence(type: LeavePolicyType, rules: LeavePolicyRules): string | null {
  const threshold =
    type.requiresDocumentAfterDays ??
    (type.name.trim().toLocaleLowerCase() === "sick"
      ? rules.medicalDocumentAfterWorkingDays
      : null);
  if (threshold === null) return null;
  if (threshold === 0) {
    return `A supporting document is required for every ${type.name.toLocaleLowerCase()} request.`;
  }
  return `A supporting document is required when ${type.name.toLocaleLowerCase()} is more than ${threshold} consecutive working ${
    threshold === 1 ? "day" : "days"
  }.`;
}

function approvalSentence(type: LeavePolicyType, rules: LeavePolicyRules): string {
  const first =
    rules.staffReviewer === "company_admin"
      ? "HR approves this leave."
      : "Your manager approves this leave.";
  const hrBits: string[] = [];
  if (rules.hrStepUnpaid && !type.hasBalance) {
    hrBits.push("unpaid leave");
  }
  if (rules.hrStepMinDays > 0) {
    hrBits.push(`requests of more than ${rules.hrStepMinDays} working days`);
  }
  if (hrBits.length === 0) return first;
  if (rules.staffReviewer === "company_admin") {
    return `${first} Longer requests still go through HR.`;
  }
  return `${first} HR also reviews ${hrBits.join(" and ")}.`;
}

function blockSentence(block: LeavePolicyBlock): string {
  const when = formatPolicyRange(block.startsOn, block.endsOn);
  const where = block.departmentName ? ` (${block.departmentName})` : "";
  const verb = block.mode === "block" ? "blocked" : "a busy period";
  return `${block.reason}: ${verb} ${when}${where}.`;
}

export function policySentences(
  type: LeavePolicyType,
  rules: LeavePolicyRules,
  blocks: LeavePolicyBlock[],
): string[] {
  const sentences: string[] = [policySummary(type)];

  if (type.cycleKind === "calendar") {
    sentences.push("The cycle runs from 1 January to 31 December.");
  } else if (type.cycleKind === "months_36") {
    sentences.push(
      "The cycle is 36 months from your start date (or the last cycle reset).",
    );
  } else {
    sentences.push("The cycle starts on your employment anniversary.");
  }

  if (type.eligibleAfterMonths > 0) {
    sentences.push(
      `You can book this type after ${type.eligibleAfterMonths} months of service.`,
    );
  }

  if (rules.minNoticeDays > 0 && type.name.trim().toLocaleLowerCase() !== "sick") {
    sentences.push(
      `Give at least ${rules.minNoticeDays} ${
        rules.minNoticeDays === 1 ? "day's" : "days'"
      } notice before the first day of leave.`,
    );
  }

  const document = documentSentence(type, rules);
  if (document) sentences.push(document);

  if (type.allowBackdate) {
    sentences.push("You may book this leave after the fact.");
  }

  sentences.push(approvalSentence(type, rules));

  if (type.carryOverCap > 0) {
    const expiry =
      type.carryOverExpiryMonths > 0
        ? `, unused carried days expire after ${type.carryOverExpiryMonths} months`
        : "";
    sentences.push(
      `Unused days can carry into the next cycle, up to ${type.carryOverCap} days${expiry}.`,
    );
  }

  if (!type.ignoresBlocks && blocks.length > 0) {
    sentences.push(
      ...blocks.map(
        (block) =>
          `${block.mode === "block" ? "Blocked" : "Warning"} — ${blockSentence(block)}`,
      ),
    );
  } else if (type.ignoresBlocks) {
    sentences.push("Blackout dates do not apply to this type.");
  }

  if (!type.hasBalance) {
    sentences.push("Payroll is told about unpaid days taken.");
  }

  return sentences;
}

export function goodToKnowNotes(
  types: LeavePolicyType[],
  rules: LeavePolicyRules,
): Array<{ text: string; leaveTypeName: string }> {
  const notes: Array<{ text: string; leaveTypeName: string }> = [];
  for (const type of types) {
    const lower = type.name.trim().toLocaleLowerCase();
    if (lower === "sick") {
      const document = documentSentence(type, rules);
      if (document) notes.push({ text: document, leaveTypeName: type.name });
    }
    if (lower === "family responsibility") {
      const wait =
        type.eligibleAfterMonths > 0
          ? `, after ${type.eligibleAfterMonths} months of service`
          : "";
      notes.push({
        text: `${type.name}: ${type.defaultDays} days a year for a birth, illness or death in the family${wait}.`,
        leaveTypeName: type.name,
      });
    }
  }
  return notes;
}
