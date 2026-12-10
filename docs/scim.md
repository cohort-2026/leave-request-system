# SCIM 2.0 provisioning

The app exposes a native SCIM server backed by Express and PostgreSQL. There
is no Auth0, Clerk, or other SCIM bridge.

## Base URL and token

The local base URL is `http://localhost:4000/scim/v2`. In a deployed
environment, use the API host's `/scim/v2` base path.

A company admin manages the company's bearer token using the signed-in session:

- `GET /api/companies/current/scim-token` returns `{ "configured", "createdAt" }`.
  It never returns the token or its hash.
- `POST /api/companies/current/scim-token` creates or rotates the token and
  returns `{ "token", "createdAt" }` once. Store it in the identity provider.
- `DELETE /api/companies/current/scim-token` revokes the token and returns
  `{ "ok": true, "configured": false }`.

The database stores only a SHA-256 token hash. Rotation invalidates the old
token. Requests use `Authorization: Bearer <token>`; each token is scoped to
one active company. Revoked tokens and tokens for suspended companies are
rejected.

## User resources

All responses use SCIM 2.0 schemas and `application/scim+json`.

| Method and path | Behavior |
| --- | --- |
| `GET /Users` | List this company's staff with `startIndex` / `count` pagination. |
| `GET /Users?filter=userName%20eq%20%22person%40example.com%22` | Filter by email, case-insensitively. |
| `POST /Users` | Create an active staff member in the token's company. |
| `GET /Users/:id` | Read a staff resource in this company only. |
| `PUT /Users/:id` | Replace a staff resource's SCIM attributes. |
| `PATCH /Users/:id` | Apply SCIM `add`, `replace`, or `remove` operations to supported attributes. |
| `DELETE /Users/:id` | Deprovision by setting `active: false`; leave records are retained. |

`userName` is the email address and is unique across all companies for SCIM
provisioning. A conflict returns SCIM `409` with `scimType: "uniqueness"`.
Create always assigns `role: "staff"` and `status: "active"` unless the SCIM
request explicitly sets `active: false`. SCIM users do not need email
verification. Their password is generated randomly and is not returned; use
company SSO for authentication. `name.givenName`, `name.familyName`, and
`phoneNumbers[type=work]` map to `users.first_name`, `users.last_name`, and
`users.phone`. `display_name` is the joined name, or the email if both name
parts are empty.

Provisioning operations cannot read or modify another company's users. The
SCIM token can manage staff resources only; company admins and platform users
are excluded. Deactivation is soft and immediately prevents sign-in and
authenticated API use.

Seat-limit enforcement for SCIM creates will be added with the seat-limits
backend work.

## Local curl test

First, obtain a valid company-admin session cookie and mint a token. The raw
token is shown only in the POST response:

```sh
curl.exe -sS -X POST http://localhost:4000/api/companies/current/scim-token \
  -H "Cookie: lrs_session=<company-admin-session>"
```

Use the returned token to create a test user:

```sh
curl.exe -i -X POST http://localhost:4000/scim/v2/Users \
  -H "Authorization: Bearer <scim-token>" \
  -H "Content-Type: application/scim+json" \
  --data "{\"schemas\":[\"urn:ietf:params:scim:schemas:core:2.0:User\"],\"userName\":\"scim.test@example.com\",\"name\":{\"givenName\":\"SCIM\",\"familyName\":\"Test\"},\"phoneNumbers\":[{\"type\":\"work\",\"value\":\"+1 555 0100\"}]}"
```

Then verify the created resource and exercise the email filter:

```sh
curl.exe -sS "http://localhost:4000/scim/v2/Users?filter=userName%20eq%20%22scim.test%40example.com%22" \
  -H "Authorization: Bearer <scim-token>"
```

The list response contains `totalResults: 1`, with `displayName: "SCIM Test"`.
Use an Acme token and a Khumalo token in separate requests to verify that each
only sees resources in its own company. No paid identity provider is needed.
