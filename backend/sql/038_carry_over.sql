-- S14 carry-over policy and year-end close (issue #371).
-- Ticket file name was 031_carry_over.sql; 031 is S16 medical document rule.

BEGIN;

ALTER TABLE leave_types
    ADD COLUMN IF NOT EXISTS carry_over_cap NUMERIC(5, 1),
    ADD COLUMN IF NOT EXISTS carry_over_expiry_months INTEGER;

UPDATE leave_types
SET carry_over_cap = 5,
    carry_over_expiry_months = 6
WHERE LOWER(name) = 'annual'
  AND has_balance = true
  AND (carry_over_cap IS NULL OR carry_over_expiry_months IS NULL);

UPDATE leave_types
SET carry_over_cap = 0
WHERE carry_over_cap IS NULL;

UPDATE leave_types
SET carry_over_expiry_months = 0
WHERE carry_over_expiry_months IS NULL;

ALTER TABLE leave_types
    ALTER COLUMN carry_over_cap SET DEFAULT 0,
    ALTER COLUMN carry_over_cap SET NOT NULL,
    ALTER COLUMN carry_over_expiry_months SET DEFAULT 0,
    ALTER COLUMN carry_over_expiry_months SET NOT NULL;

ALTER TABLE leave_types
    DROP CONSTRAINT IF EXISTS leave_types_carry_over_cap_check,
    DROP CONSTRAINT IF EXISTS leave_types_carry_over_expiry_months_check;

ALTER TABLE leave_types
    ADD CONSTRAINT leave_types_carry_over_cap_check
        CHECK (carry_over_cap >= 0),
    ADD CONSTRAINT leave_types_carry_over_expiry_months_check
        CHECK (carry_over_expiry_months >= 0);

ALTER TABLE leave_balance_entries
    ADD COLUMN IF NOT EXISTS expires_on DATE;

ALTER TABLE leave_types
    DROP CONSTRAINT IF EXISTS leave_types_id_company_id_key;

ALTER TABLE leave_types
    ADD CONSTRAINT leave_types_id_company_id_key UNIQUE (id, company_id);

CREATE TABLE IF NOT EXISTS cycle_closes (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id INTEGER NOT NULL
        REFERENCES companies (id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL,
    cycle_start DATE NOT NULL,
    closed_by_user_id INTEGER NOT NULL,
    closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    summary JSONB NOT NULL,
    CONSTRAINT cycle_closes_type_company_fkey
        FOREIGN KEY (leave_type_id, company_id)
        REFERENCES leave_types (id, company_id) ON DELETE CASCADE,
    CONSTRAINT cycle_closes_actor_fkey
        FOREIGN KEY (closed_by_user_id)
        REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT cycle_closes_company_type_cycle_key
        UNIQUE (company_id, leave_type_id, cycle_start)
);

CREATE INDEX IF NOT EXISTS cycle_closes_company_closed_idx
    ON cycle_closes (company_id, closed_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS leave_balance_entries_expire_once_key
    ON leave_balance_entries (
        balance_id,
        (COALESCE(expires_on, effective_on))
    )
    WHERE kind = 'expire';

COMMIT;
