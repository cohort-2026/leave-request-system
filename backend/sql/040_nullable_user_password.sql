-- SSO-provisioned users do not have a local password.

BEGIN;

ALTER TABLE users
    ALTER COLUMN password_hash DROP NOT NULL;

COMMIT;
