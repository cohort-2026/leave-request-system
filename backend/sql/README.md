# Users table and seed logins

Apply from `backend/` after `DATABASE_URL` is set:

```sh
psql "$DATABASE_URL" -f sql/001_users.sql
psql "$DATABASE_URL" -f sql/002_seed_users.sql
psql "$DATABASE_URL" -f sql/003_login_totp.sql
psql "$DATABASE_URL" -f sql/004_email_verification.sql
psql "$DATABASE_URL" -f sql/005_password_reset.sql
psql "$DATABASE_URL" -f sql/006_totp_reset.sql
psql "$DATABASE_URL" -f sql/007_companies.sql
psql "$DATABASE_URL" -f sql/008_onboarding_links.sql
psql "$DATABASE_URL" -f sql/009_billing.sql
psql "$DATABASE_URL" -f sql/010_company_id_tenancy.sql
psql "$DATABASE_URL" -f sql/011_working_calendar.sql
psql "$DATABASE_URL" -f sql/012_departments.sql
psql "$DATABASE_URL" -f sql/013_leave_types.sql
psql "$DATABASE_URL" -f sql/014_leave_balances.sql
psql "$DATABASE_URL" -f sql/015_company_leave_rules.sql
psql "$DATABASE_URL" -f sql/016_leave_requests.sql
psql "$DATABASE_URL" -f sql/017_company_sso.sql
psql "$DATABASE_URL" -f sql/018_company_billing.sql
psql "$DATABASE_URL" -f sql/019_scim.sql
psql "$DATABASE_URL" -f sql/020_company_memberships.sql
psql "$DATABASE_URL" -f sql/021_leave_escalation.sql
psql "$DATABASE_URL" -f sql/022_half_days.sql
psql "$DATABASE_URL" -f sql/023_document_access.sql
psql "$DATABASE_URL" -f sql/024_cancel.sql
psql "$DATABASE_URL" -f sql/025_events.sql
psql "$DATABASE_URL" -f sql/026_policy_holidays.sql
psql "$DATABASE_URL" -f sql/027_s1_balances.sql
psql "$DATABASE_URL" -f sql/028_company_branding.sql
psql "$DATABASE_URL" -f sql/029_za_public_holidays.sql
psql "$DATABASE_URL" -f sql/030_blocks.sql
psql "$DATABASE_URL" -f sql/031_medical_document_rule.sql
psql "$DATABASE_URL" -f sql/032_approval_chain.sql
psql "$DATABASE_URL" -f sql/033_notifications.sql
psql "$DATABASE_URL" -f sql/034_reports.sql
psql "$DATABASE_URL" -f sql/035_leave_on_behalf.sql
psql "$DATABASE_URL" -f sql/036_s10_approval_step_backfill.sql
psql "$DATABASE_URL" -f sql/037_cycles_accrual.sql
psql "$DATABASE_URL" -f sql/038_carry_over.sql
psql "$DATABASE_URL" -f sql/039_joiners_leavers.sql
psql "$DATABASE_URL" -f sql/040_nullable_user_password.sql
```

`003_login_totp.sql` adds login challenges, encrypted TOTP secrets, and hashed recovery codes. It also drops `login_otp_tokens` if that table exists from an earlier emailed-OTP experiment.

`004_email_verification.sql` adds hashed email-verification tokens. New registrations are `pending_verification` until the emailed link is consumed. Seeded demo users stay `active`.

`005_password_reset.sql` adds hashed password-reset tokens. Forgot-password emails a one-hour link. Reset does not sign the user in.

`006_totp_reset.sql` adds hashed authenticator-reset tokens. The signed-in profile emails a one-hour link. TOTP is not removed until the link is consumed.

`007_companies.sql` adds the `companies` table and `users.company_id` (issue 96). It backfills Acme, keeps `company_name` as a display copy, and seeds Khumalo Retail (`admin.khumalo@leave.local`). Authorization uses `company_id` (issue 140).

`008_onboarding_links.sql` adds hashed company invite tokens (issues 101 and 102). One active link per company (`disabled_at IS NULL`). The raw token is never stored. 008 keys the table off `company_name`; `010` moves that key to `company_id`.

`009_billing.sql` adds ZAR `plans`, `subscriptions`, `invoices`, and `signup_checkouts`. Signup stores a checkout first; mock-pay creates the company, an `active` subscription, and a paid invoice. Demo companies are backfilled onto Starter `active`.

`010_company_id_tenancy.sql` (issue 139) adds `onboarding_links.company_id` as a foreign key to `companies`, backfills existing invite rows from `users.company_name` / `companies.name`, keeps at most one active link per `company_id`, and drops `onboarding_links.company_name`. It does not drop `users.company_name`.

`011_working_calendar.sql` (issue 143) adds Monday–Friday working-day defaults and Saturday–Sunday non-working defaults to each company, backfills existing companies, and creates `public_holidays` with a unique date per company.

`012_departments.sql` (issue 157) adds company-scoped departments and user assignments, with composite foreign keys preventing a manager or user from being assigned across companies.

`014_leave_balances.sql` creates company-, user-, and leave-type-linked balances, then initializes one row for each non-platform user's company leave types using `default_days`. Platform users receive no balances, and company scoping prevents users from receiving another company's leave types. Re-running the seed leaves existing balances unchanged.

## Migrations

### `013_leave_types.sql`
- **Purpose**: Creates the company-scoped `leave_types` table and seeds five starter types for every company that exists when the migration runs. The `(company_id, name)` unique constraint keeps each company's type in its own row.
- **Seeded Defaults** (per company):
  - Annual: 15 days, no backdate, no document required
  - Sick: 10 days, backdate allowed, document required after 2 days
  - Family responsibility: 3 days, backdate allowed, no document required
  - Unpaid: 0 days, no backdate, no document required
  - Study: 5 days, no backdate, no document required
- These values are **demo defaults, not legal advice**. An administrator can change them later.

`015_company_leave_rules.sql` (issue 159) creates one reviewer/minimum-notice settings row per company, applies the manager / company-admin / zero-day defaults, and backfills existing companies.

`016_leave_requests.sql` (issue 163) creates the official leave request records, including working-day count, supporting-file metadata, submission/cancellation timestamps, and reviewer decision fields.

`017_company_sso.sql` (issues 117 and 118) stores per-company OIDC settings. The client secret is a cipher column, not plaintext. An enabled flag and optional email domain are included.

`018_company_billing.sql` adds billing email and VAT number fields to `companies`; the VAT number is free text. `009_billing.sql` already creates `invoices` with integer-cent amounts, a ZAR currency check, status, and billing-period timestamps.

`019_scim.sql` adds one SCIM token-hash row per company; the raw bearer token is not stored. It also adds `users.first_name`, `users.last_name`, and optional `users.phone` while keeping `display_name`.

`020_company_memberships.sql` allows the same email address to have a separate user membership in multiple companies, while retaining one membership per email per company and one global account for users without a company. Password sign-in asks which matching company account to use; each membership keeps its own authenticator. Verifying one address activates its pending memberships, and resetting its password updates all memberships for that email.

`021_leave_escalation.sql` adds company-configured escalation and automatic-approval timeouts (both off by default) and records the company-scoped users allowed to decide each pending request. Existing pending requests retain their original reviewer.

`022_half_days.sql` (issue 252) adds `leave_requests.start_half` and `end_half` (`full`, `am`, `pm`, default `full`) so a request can start or end on a half day. Existing rows stay full. `working_days_count` and balance remaining/used become `NUMERIC(8, 2)` so 0.5 days can be stored.

`023_document_access.sql` (issue 253) stores sick notes in `leave_documents.file` as BYTEA (filename, mime, size_bytes) and logs authorised downloads in `leave_document_access`. The file bytes are the source of truth; do not store a filesystem path.

`024_cancel.sql` adds the cancelling user and optional reason to leave requests. The existing `cancelled_at` column is unchanged.

`025_events.sql` (issue 254) creates append-only `leave_request_events` (company, request, actor, action, from/to status, JSONB details) and changes `leave_requests.employee_user_id` to `ON DELETE RESTRICT` so deleting a user who has leave fails with a foreign-key error. Actions: submitted, edited, approved, declined, withdrawn, cancelled, auto_approved, document_viewed.

`026_policy_holidays.sql` adds the leave-type `colour` token and seeds colours for existing starter types (Annual: violet, Sick: rose, Family responsibility: amber, Unpaid: slate, Study: sky). It also adds `public_holidays.source` (default `custom`; ZA-seeded holidays use `za`) and nullable `public_holidays.actual_date` for observed dates.

`027_s1_balances.sql` (issues 251 and 256) adds leave-type balance and cycle settings, backfills each balance's entitlement, stores half-day amounts at one decimal place, and seeds missing balances for active company members. Pending leave (including `pending_hr`) is calculated from requests rather than stored in the balance row.

`028_company_branding.sql` adds company slogan, brand colours, a manual-colour flag, and a BYTEA logo (plus the same fields on `signup_checkouts` so appearance chosen at signup is applied when the company is created). The product default stays emerald when these columns are null.

`029_za_public_holidays.sql` inserts South African public holidays for 2026–2030 on every company (`source=za`). Sunday holidays are stored on the following Monday with `actual_date` set to the Sunday. Existing dates are left unchanged (`ON CONFLICT DO NOTHING`). New companies also receive these rows at signup.

`030_blocks.sql` (issue #274; ticket file name `028_blocks.sql`) adds `date_blocks` (company-wide when `department_id` is null, otherwise one department; `starts_on`/`ends_on`; mode `block` or `warn`; required reason), `departments.max_off`, and `leave_types.ignores_blocks`. Existing Sick and Family responsibility types ignore blocks.

`031_medical_document_rule.sql` (issue #331; ticket file name `030_deferred_sick_notes.sql`) adds `company_leave_rules.medical_document_after_working_days` (default 2, `0` means a medical document is always required for Sick), `leave_requests.document_deferred` (default false), and `leave_requests.document_reminder_sent_at`. Existing companies are backfilled to 2. A deferred Sick request can be stored without a `leave_documents` row.

`032_approval_chain.sql` (issue #273; ticket file name `027_approval_chain.sql`) allows `leave_requests.status` value `pending_hr`, stores one row per approval step in `leave_approval_steps`, stores non-overlapping manager absences in `approver_delegations`, and adds `company_leave_rules.hr_step_min_days` (default 8), `hr_step_unpaid` (default true), and `escalate_after_days` (default 0 = off).

`033_notifications.sql` (issue #275; ticket file name `029_notifications.sql`) creates `notifications`, `notification_prefs`, and `outbox`. Outbox `channel` is `email` (later `slack` / `push` simulated). Outbox `status` is `queued`, `sent`, `failed`, or `simulated`.

`034_reports.sql` (issue #276; ticket file name `032_reports.sql`) adds `users.employee_number`, `users.daily_rate_zar` (HR-only in the API), and `report_exports` for payroll/balances/liability export audit.

`035_leave_on_behalf.sql` (issue #334; ticket file name `031_leave_on_behalf.sql`) adds `leave_requests.submitted_by_user_id` (the actor who booked the leave; `employee_user_id` remains the person the leave is for). Existing rows are backfilled to `employee_user_id`. Deleting the actor sets the column to null and leaves the request in place.

`036_s10_approval_step_backfill.sql` (issue #280) inserts a pending manager `leave_approval_steps` row for existing `pending` requests that already have a reviewer, so the S10 chain can advance those requests without a duplicate SQL number (035 is leave-on-behalf).

`037_cycles_accrual.sql` (issue #362; ticket file name `030_cycles_accrual.sql`) adds `users.employment_start_date` (backfilled from `created_at` in SAST), leave-type cycle policy (`cycle_kind`, `accrual`, `eligible_after_months`), one `leave_balances` row per cycle (`cycle_start` / `cycle_end`, unique on user + type + cycle start), and append-only `leave_balance_entries` (`days` NUMERIC(5,2) so monthly accrual can store 1.25). Existing balances get the current cycle window and a `grant` ledger row for a non-zero entitlement. Accrual months are unique per balance so the daily job can post a month once.

`038_carry_over.sql` (issue #371; ticket file name `031_carry_over.sql`) adds leave-type carry-over cap and expiry months (Annual 5 days / 6 months), `leave_balance_entries.expires_on`, and `cycle_closes` so a company can close a cycle once. Expiry posts are unique per balance and expiry date.

`039_joiners_leavers.sql` (issue #374) adds `users.position` and `users.deactivated_at`, and allows `users.status` value `inactive`. Offboarding deactivates; it does not delete the user.

`040_nullable_user_password.sql` allows SSO-provisioned users to have no local password. CSV-imported users without SSO receive the existing one-hour password-reset email as their set-password link; completing it activates their pending account.

## Demo password

All four seed accounts use the same password: `Leave2026!`

Hashes in `002_seed_users.sql` were generated with `bcrypt.hash(password, 10)`.

| Role | Email |
| --- | --- |
| staff | `staff@leave.local` |
| manager | `manager@leave.local` |
| company_admin | `admin@leave.local` |
| platform | `platform@leave.local` |

Seed accounts skip email verification (they are already `active`) but **must** enroll an authenticator app on first login after `003` is applied. Later logins need a 6-digit TOTP. A one-time recovery code removes the old authenticator and starts a new enrollment.

If you lose the authenticator for a test user, delete that user's TOTP rows (see `docs/auth-contract.md`) and sign in again to re-enroll.
