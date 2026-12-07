-- N7 joiners and leavers (issue #374).
-- users.status and users.employee_number already exist.

BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS position TEXT,
    ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_status_check;

ALTER TABLE users
    ADD CONSTRAINT users_status_check
        CHECK (
            status IN (
                'active',
                'pending_verification',
                'pending_approval',
                'inactive'
            )
        );

COMMIT;
