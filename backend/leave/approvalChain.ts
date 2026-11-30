export type HrReviewPolicy = {
  leaveType: string;
  workingDays: number;
  hrStepMinDays: number;
  hrStepUnpaid: boolean;
  hasSupportingDocument: boolean;
};

export function requiresHrReview(policy: HrReviewPolicy): boolean {
  const leaveType = policy.leaveType.trim().toLowerCase();
  return (
    policy.workingDays >= policy.hrStepMinDays ||
    (policy.hrStepUnpaid && leaveType.includes("unpaid")) ||
    (leaveType.includes("sick") && policy.hasSupportingDocument)
  );
}
