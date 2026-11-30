-- S10: add manager approval rows for pending requests that predate the chain (#280).

BEGIN;

INSERT INTO leave_approval_steps (
    company_id,
    leave_request_id,
    step_number,
    step_kind,
    status,
    assignee_user_id
)
SELECT
    company_id,
    id,
    1,
    'manager',
    'pending',
    reviewer_user_id
FROM leave_requests
WHERE status = 'pending'
  AND reviewer_user_id IS NOT NULL
ON CONFLICT (leave_request_id, step_number) DO NOTHING;

COMMIT;
