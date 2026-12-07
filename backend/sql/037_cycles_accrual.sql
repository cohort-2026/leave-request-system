-- S13 leave cycles, accrual policy, and balance ledger (issue #362).
-- Ticket file name was 030_cycles_accrual.sql; 030 is S11 date blocks.

BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS employment_start_date DATE;

UPDATE users
SET employment_start_date = (created_at AT TIME ZONE 'Africa/Johannesburg')::date
WHERE employment_start_date IS NULL
  AND company_id IS NOT NULL
  AND role <> 'platform';

ALTER TABLE leave_types
    ADD COLUMN IF NOT EXISTS cycle_kind TEXT,
    ADD COLUMN IF NOT EXISTS accrual TEXT,
    ADD COLUMN IF NOT EXISTS eligible_after_months INTEGER;

UPDATE leave_types
SET cycle_kind = CASE
        WHEN LOWER(name) = 'sick' THEN 'months_36'
        ELSE 'calendar'
    END
WHERE cycle_kind IS NULL;

UPDATE leave_types
SET accrual = 'upfront'
WHERE accrual IS NULL;

UPDATE leave_types
SET eligible_after_months = CASE
        WHEN LOWER(name) = 'family responsibility' THEN 4
        ELSE 0
    END
WHERE eligible_after_months IS NULL;

ALTER TABLE leave_types
    ALTER COLUMN cycle_kind SET DEFAULT 'calendar',
    ALTER COLUMN cycle_kind SET NOT NULL,
    ALTER COLUMN accrual SET DEFAULT 'upfront',
    ALTER COLUMN accrual SET NOT NULL,
    ALTER COLUMN eligible_after_months SET DEFAULT 0,
    ALTER COLUMN eligible_after_months SET NOT NULL;

ALTER TABLE leave_types
    DROP CONSTRAINT IF EXISTS leave_types_cycle_kind_check,
    DROP CONSTRAINT IF EXISTS leave_types_accrual_check,
    DROP CONSTRAINT IF EXISTS leave_types_eligible_after_months_check;

ALTER TABLE leave_types
    ADD CONSTRAINT leave_types_cycle_kind_check
        CHECK (cycle_kind IN ('calendar', 'anniversary', 'months_36')),
    ADD CONSTRAINT leave_types_accrual_check
        CHECK (accrual IN ('upfront', 'monthly')),
    ADD CONSTRAINT leave_types_eligible_after_months_check
        CHECK (eligible_after_months >= 0);

ALTER TABLE leave_balances
    ADD COLUMN IF NOT EXISTS cycle_start DATE,
    ADD COLUMN IF NOT EXISTS cycle_end DATE;

UPDATE leave_balances AS balances
SET
    cycle_start = windows.cycle_start,
    cycle_end = windows.cycle_end
FROM (
    SELECT
        leave_balances.id,
        CASE leave_types.cycle_kind
            WHEN 'calendar' THEN
                make_date(EXTRACT(YEAR FROM CURRENT_DATE)::integer, 1, 1)
            WHEN 'anniversary' THEN
                (
                    origin.origin_date
                    + make_interval(
                        years => GREATEST(
                            0,
                            EXTRACT(YEAR FROM age(CURRENT_DATE, origin.origin_date))::integer
                        )
                    )
                )::date
            ELSE
                (
                    origin.origin_date
                    + make_interval(
                        months => (
                            GREATEST(
                                0,
                                FLOOR(
                                    (
                                        EXTRACT(YEAR FROM age(CURRENT_DATE, origin.origin_date)) * 12
                                        + EXTRACT(MONTH FROM age(CURRENT_DATE, origin.origin_date))
                                    ) / 36
                                )::integer
                            ) * 36
                        )
                    )
                )::date
        END AS cycle_start,
        CASE leave_types.cycle_kind
            WHEN 'calendar' THEN
                make_date(EXTRACT(YEAR FROM CURRENT_DATE)::integer, 12, 31)
            WHEN 'anniversary' THEN
                (
                    origin.origin_date
                    + make_interval(
                        years => GREATEST(
                            0,
                            EXTRACT(YEAR FROM age(CURRENT_DATE, origin.origin_date))::integer
                        ) + 1
                    )
                )::date - 1
            ELSE
                (
                    origin.origin_date
                    + make_interval(
                        months => (
                            GREATEST(
                                0,
                                FLOOR(
                                    (
                                        EXTRACT(YEAR FROM age(CURRENT_DATE, origin.origin_date)) * 12
                                        + EXTRACT(MONTH FROM age(CURRENT_DATE, origin.origin_date))
                                    ) / 36
                                )::integer
                            ) + 1
                        ) * 36
                    )
                )::date - 1
        END AS cycle_end
    FROM leave_balances
    JOIN leave_types
        ON leave_types.id = leave_balances.leave_type_id
    JOIN users
        ON users.id = leave_balances.user_id
    CROSS JOIN LATERAL (
        SELECT COALESCE(
            users.employment_start_date,
            (users.created_at AT TIME ZONE 'Africa/Johannesburg')::date,
            CURRENT_DATE
        ) AS origin_date
    ) AS origin
) AS windows
WHERE balances.id = windows.id
  AND (balances.cycle_start IS NULL OR balances.cycle_end IS NULL);

ALTER TABLE leave_balances
    ALTER COLUMN cycle_start SET NOT NULL,
    ALTER COLUMN cycle_end SET NOT NULL;

ALTER TABLE leave_balances
    DROP CONSTRAINT IF EXISTS leave_balances_cycle_dates_check;

ALTER TABLE leave_balances
    ADD CONSTRAINT leave_balances_cycle_dates_check
        CHECK (cycle_end >= cycle_start);

ALTER TABLE leave_balances
    DROP CONSTRAINT IF EXISTS leave_balances_user_leave_type_key;

ALTER TABLE leave_balances
    DROP CONSTRAINT IF EXISTS leave_balances_user_leave_type_cycle_key;

ALTER TABLE leave_balances
    ADD CONSTRAINT leave_balances_user_leave_type_cycle_key
        UNIQUE (user_id, leave_type_id, cycle_start);

ALTER TABLE leave_balances
    DROP CONSTRAINT IF EXISTS leave_balances_id_company_id_key;

ALTER TABLE leave_balances
    ADD CONSTRAINT leave_balances_id_company_id_key
        UNIQUE (id, company_id);

CREATE TABLE IF NOT EXISTS leave_balance_entries (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id INTEGER NOT NULL
        REFERENCES companies (id) ON DELETE CASCADE,
    balance_id INTEGER NOT NULL,
    kind TEXT NOT NULL
        CHECK (kind IN (
            'grant',
            'accrual',
            'taken',
            'booked',
            'carry_in',
            'expire',
            'adjust'
        )),
    days NUMERIC(5, 2) NOT NULL
        CHECK (days <> 0),
    effective_on DATE NOT NULL,
    note TEXT,
    created_by_user_id INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT leave_balance_entries_balance_company_fkey
        FOREIGN KEY (balance_id, company_id)
        REFERENCES leave_balances (id, company_id) ON DELETE CASCADE,
    CONSTRAINT leave_balance_entries_actor_fkey
        FOREIGN KEY (created_by_user_id)
        REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS leave_balance_entries_balance_effective_idx
    ON leave_balance_entries (balance_id, effective_on DESC, id DESC);

CREATE INDEX IF NOT EXISTS leave_balance_entries_company_effective_idx
    ON leave_balance_entries (company_id, effective_on DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS leave_balance_entries_accrual_month_key
    ON leave_balance_entries (
        balance_id,
        date_trunc('month', effective_on::timestamp)
    )
    WHERE kind = 'accrual';

CREATE OR REPLACE FUNCTION leave_balance_entries_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'leave_balance_entries is append-only';
END;
$$;

DROP TRIGGER IF EXISTS leave_balance_entries_no_update ON leave_balance_entries;
CREATE TRIGGER leave_balance_entries_no_update
    BEFORE UPDATE ON leave_balance_entries
    FOR EACH ROW
    EXECUTE FUNCTION leave_balance_entries_append_only();

DROP TRIGGER IF EXISTS leave_balance_entries_no_delete ON leave_balance_entries;
CREATE TRIGGER leave_balance_entries_no_delete
    BEFORE DELETE ON leave_balance_entries
    FOR EACH ROW
    EXECUTE FUNCTION leave_balance_entries_append_only();

INSERT INTO leave_balance_entries (
    company_id,
    balance_id,
    kind,
    days,
    effective_on,
    note
)
SELECT
    leave_balances.company_id,
    leave_balances.id,
    'grant',
    leave_balances.entitled_days,
    GREATEST(
        leave_balances.cycle_start,
        COALESCE(users.employment_start_date, leave_balances.cycle_start)
    ),
    'Opening entitlement'
FROM leave_balances
JOIN users
    ON users.id = leave_balances.user_id
WHERE leave_balances.entitled_days <> 0
  AND NOT EXISTS (
      SELECT 1
      FROM leave_balance_entries
      WHERE leave_balance_entries.balance_id = leave_balances.id
        AND leave_balance_entries.kind = 'grant'
  );

COMMIT;
