# Company staff CSV import

Company admins can upload a CSV to `POST /api/companies/current/import` as multipart form data using the `file` field. The company is taken from the authenticated admin's session. The CSV must have an `email` header; `first_name`, `last_name`, `phone`, and `role` are optional, and other columns are ignored. Blank roles default to `staff`; non-empty roles must be `staff` or `manager`.

The response contains `created`, `skipped`, and `failed` counts and a `rows` entry for each non-empty data row. Duplicate emails in the company are skipped. Invalid rows are reported without preventing other rows from importing.

When company SSO is enabled, new accounts are active and have no local password. Otherwise, new accounts are pending verification and receive the existing one-hour password-reset email to choose a password. Completing that email-proven flow activates the pending account. No session is created during import.

See [csv-import.example.csv](./csv-import.example.csv) for a sample.
