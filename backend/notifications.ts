import type { PoolClient } from "pg";

export type NotificationCategory =
  | "request"
  | "decision"
  | "reminder"
  | "digest"
  | "escalation";

export type EnqueueNotificationInput = {
  companyId: number;
  userId: number;
  leaveRequestId?: number | null;
  category: NotificationCategory;
  title: string;
  body: string;
  linkPath?: string | null;
  email: string | null;
  template: string;
  subject?: string;
  payload: Record<string, unknown>;
};

export async function enqueueNotification(
  client: PoolClient,
  input: EnqueueNotificationInput,
): Promise<number> {
  const notification = await client.query<{ id: number }>(
    `INSERT INTO notifications (
       company_id, user_id, leave_request_id, category, title, body, link_path
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.companyId,
      input.userId,
      input.leaveRequestId ?? null,
      input.category,
      input.title,
      input.body,
      input.linkPath ?? null,
    ],
  );

  if (input.email) {
    const pref = await client.query<{ email_enabled: boolean }>(
      `SELECT email_enabled
       FROM notification_prefs
       WHERE company_id = $1 AND user_id = $2 AND category = $3
       LIMIT 1`,
      [input.companyId, input.userId, input.category],
    );
    const emailEnabled = pref.rows[0]?.email_enabled !== false;
    if (emailEnabled) {
      await client.query(
        `INSERT INTO outbox (
           company_id, notification_id, channel, status, to_address, subject, payload
         )
         VALUES ($1, $2, 'email', 'queued', $3, $4, $5::jsonb)`,
        [
          input.companyId,
          notification.rows[0].id,
          input.email,
          input.subject ?? input.title,
          JSON.stringify({ template: input.template, ...input.payload }),
        ],
      );
    }
  }

  return notification.rows[0].id;
}
