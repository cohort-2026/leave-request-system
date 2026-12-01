import { emailLayout } from "./layout.js";
import type { MailContent } from "../types.js";

type LeaveBookedForYouInput = {
  requestId: number;
  employeeName: string;
  actorName: string;
  leaveTypeName: string;
  startDate: string;
  endDate: string;
  workingDaysCount: number;
  status: string;
  actionUrl: string;
};

export function leaveBookedForYou(input: LeaveBookedForYouInput): MailContent {
  const dateRange =
    input.startDate === input.endDate
      ? input.startDate
      : `${input.startDate} to ${input.endDate}`;

  return emailLayout({
    subject: `${input.actorName} booked leave for you`,
    heading: "Leave was booked for you",
    body: `Hello ${input.employeeName}, ${input.actorName} booked ${input.leaveTypeName} leave for you for ${dateRange} (${input.workingDaysCount} working days). Status: ${input.status}.`,
    actionLabel: "View request",
    actionUrl: input.actionUrl,
    footer: "Leave Request System",
  });
}
