# Billing contract

ZAR catalog, integer cents, 15% VAT at checkout. There is no live payment provider yet.

| Code | Name | Monthly (ex VAT) | Seats | Signup |
| --- | --- | --- | --- | --- |
| `starter` | Starter | R199.00 (`19900`) | 15 | Selectable |
| `growth` | Growth | R499.00 (`49900`) | 50 | Coming soon |
| `business` | Business | R1 199.00 (`119900`) | 200 | Coming soon |

VAT is 15.00% (`vatRateBp: 1500`). `vatCents = round(amountCents * 1500 / 10000)`. Currency is always `ZAR`. Higher catalog rows stay in the payload for display. Signup and mock-pay only accept **Starter**. Existing subscriptions on Growth or Business are left unchanged.

## Company signup

A company is **not** created until payment completes.

1. `POST /api/companies/signup` `{ companyName, displayName, email, password, planCode }` stores a hashed checkout (1 hour) and returns the quote. No user row, no cookie.
2. `POST /api/companies/signup/mock-pay` `{ token }` is the **development** completion. It creates the company, `company_admin` (`pending_verification`), an `active` subscription, and a paid invoice, then emails the verify link. Refused when `NODE_ENV === "production"`.
3. A later live sandbox (PayFast / Paystack ITN) should call the same completion path. Do not send card numbers to this API. The mock pay page only uses test PANs in the browser.

## Addresses

### `GET /api/billing/plans` — anyone

Public catalog. Each plan includes `comingSoon` and `selectable`. Starter is `comingSoon: false` / `selectable: true`. Growth and Business are `comingSoon: true` / `selectable: false`.

### `GET /api/platform/companies` — `platform` only

Returns `{ companies: [{ id, name, slug, status, planCode, planName, subscriptionStatus, seatLimit, seatsUsed, createdAt }] }`, ordered by company name. `seatsUsed` counts active and pending_verification non-platform users assigned to that company. The response is a platform-level company summary and contains no leave data.

### `POST /api/platform/companies` — `platform` only

Body: `{ name, adminEmail, adminPassword, displayName, planCode?, skipTrial? }`.
Creates the company, a `company_admin` with `pending_verification`, and the
company's default leave setup. The selected plan must be public. If omitted,
the plan defaults to Starter. By default, the company and subscription receive
a 14-day `trialing` period. `skipTrial: true` creates an `active` subscription
for demo tenants. The new admin receives an email-verification link. This
operator route does not create an invoice or take payment.

### `PATCH /api/platform/companies/:id` — `platform` only

Body: `{ status: "active" | "suspended" }`. A suspended company's users receive
403 from login and authenticated app routes until the platform reactivates it.

### `PATCH /api/platform/companies/:id/plan` — `platform` only

Body: `{ planCode }`. Assigns a public plan directly as an operator override,
without checkout or payment. The subscription becomes active and the console
list reflects the selected plan's seat limit. Growth and Business remain
unavailable to public signup, but are assignable by the platform operator.

### `POST /api/companies/signup` — anyone

Creates a checkout, not a company.

- 201 checkout JSON (`checkoutToken`, plan, amounts, labels, `expiresAt`)
- 400 bad input / unknown plan / Growth or Business (`Coming soon — choose Starter`)
- 409 email already used
- 503 billing or companies tables missing

### `POST /api/companies/signup/mock-pay` — anyone, local only

Body: `{ "token" }`. Completes the checkout.

- 201 public user + `{ company, subscription, invoice }`
- 400 invalid, expired, already completed, or a Growth/Business checkout (`Coming soon — choose Starter`)
- 409 email already used
- 503 when `NODE_ENV === "production"`, or tables missing

No session cookie. Card numbers are never stored.
