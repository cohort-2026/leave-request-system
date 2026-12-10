import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import bcrypt from "bcrypt";
import { randomBytes } from "node:crypto";
import { pool } from "../db.js";
import { grantDefaultBalances } from "../leave/balances.js";
import { todayInSast } from "../leave/todayInSast.js";
import { hashScimToken } from "./tokens.js";
import {
  displayNameFromNames,
  parseUserNameFilter,
  workPhoneFromScim,
} from "./protocol.js";

export const scimRouter = Router();

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PAGE_SIZE = 200;

type ScimUserRow = {
  id: number;
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  status: string;
  created_at: Date;
};

type ScimUserAttributes = {
  userName: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  active: boolean;
};

declare global {
  namespace Express {
    interface Request {
      scimCompanyId?: number;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scimError(
  res: Response,
  status: number,
  detail: string,
  scimType?: string,
) {
  res.status(status).json({
    schemas: [ERROR_SCHEMA],
    status: String(status),
    detail,
    ...(scimType ? { scimType } : {}),
  });
}

function companyId(req: Request): number {
  if (!req.scimCompanyId) {
    throw new Error("SCIM company context is missing");
  }
  return req.scimCompanyId;
}

async function authenticateScim(req: Request, res: Response, next: () => void) {
  res.type("application/scim+json");
  res.setHeader("Cache-Control", "no-store");

  const match = /^Bearer\s+([A-Za-z0-9_-]{40,})$/i.exec(
    req.get("authorization") ?? "",
  );
  if (!match) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="SCIM"');
    scimError(res, 401, "A valid SCIM bearer token is required.");
    return;
  }

  const result = await pool.query<{ company_id: number }>(
    `SELECT token.company_id
     FROM company_scim_tokens AS token
     INNER JOIN companies ON companies.id = token.company_id
     WHERE token.token_hash = $1 AND companies.status = 'active'
     LIMIT 1`,
    [hashScimToken(match[1])],
  );
  const row = result.rows[0];
  if (!row) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="SCIM"');
    scimError(res, 401, "A valid SCIM bearer token is required.");
    return;
  }

  req.scimCompanyId = row.company_id;
  next();
}

function parseAttributes(
  body: unknown,
  existing?: ScimUserAttributes,
  replace = false,
): ScimUserAttributes | null {
  if (!isRecord(body)) {
    return null;
  }

  const userName =
    typeof body.userName === "string"
      ? body.userName.trim().toLowerCase()
      : replace
        ? ""
        : existing?.userName ?? "";
  if (!userName || userName.length > 254 || !EMAIL_RE.test(userName)) {
    return null;
  }

  if (
    (body.name !== undefined && !isRecord(body.name)) ||
    (body.phoneNumbers !== undefined &&
      workPhoneFromScim(body.phoneNumbers) === undefined)
  ) {
    return null;
  }
  const name = isRecord(body.name) ? body.name : {};
  if (
    (name.givenName !== undefined && typeof name.givenName !== "string") ||
    (name.familyName !== undefined && typeof name.familyName !== "string")
  ) {
    return null;
  }
  const firstName =
    typeof name.givenName === "string"
      ? name.givenName.trim()
      : replace
        ? ""
        : existing?.firstName ?? "";
  const lastName =
    typeof name.familyName === "string"
      ? name.familyName.trim()
      : replace
        ? ""
        : existing?.lastName ?? "";
  if (firstName.length > 120 || lastName.length > 120) {
    return null;
  }

  const providedPhone = workPhoneFromScim(body.phoneNumbers);
  const phone =
    providedPhone !== undefined
      ? providedPhone
      : replace
        ? null
        : existing?.phone ?? null;
  if (phone && phone.length > 80) {
    return null;
  }

  let active = replace ? true : existing?.active ?? true;
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") {
      return null;
    }
    active = body.active;
  }

  return { userName, firstName, lastName, phone, active };
}

function currentAttributes(row: ScimUserRow): ScimUserAttributes {
  return {
    userName: row.email,
    firstName: row.first_name ?? "",
    lastName: row.last_name ?? "",
    phone: row.phone,
    active: row.status !== "inactive",
  };
}

function toScimUser(row: ScimUserRow, req: Request) {
  const baseUrl = `${req.protocol}://${req.get("host")}`;
  const location = `${baseUrl}/scim/v2/Users/${row.id}`;
  const timestamp = row.created_at.toISOString();

  return {
    schemas: [USER_SCHEMA],
    id: String(row.id),
    userName: row.email,
    name: {
      givenName: row.first_name ?? "",
      familyName: row.last_name ?? "",
    },
    displayName: displayNameFromNames(
      row.first_name,
      row.last_name,
      row.email,
    ),
    ...(row.phone
      ? { phoneNumbers: [{ value: row.phone, type: "work", primary: true }] }
      : {}),
    active: row.status !== "inactive",
    meta: {
      resourceType: "User",
      created: timestamp,
      location,
    },
  };
}

function parseResourceId(value: string | string[]): number | null {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return null;
  }
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function paginationValue(value: unknown, fallback: number): number | null {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return null;
  }
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function patchAttributes(
  body: unknown,
  existing: ScimUserAttributes,
): ScimUserAttributes | null {
  if (!isRecord(body) || !Array.isArray(body.Operations)) {
    return null;
  }
  if (body.Operations.length === 0) {
    return null;
  }

  let current = { ...existing };
  for (const rawOperation of body.Operations) {
    if (!isRecord(rawOperation) || typeof rawOperation.op !== "string") {
      return null;
    }
    const operation = rawOperation.op.toLowerCase();
    if (!["add", "replace", "remove"].includes(operation)) {
      return null;
    }

    if (rawOperation.path === undefined) {
      if (operation === "remove" || !isRecord(rawOperation.value)) {
        return null;
      }
      const merged = parseAttributes(rawOperation.value, current);
      if (!merged) return null;
      current = merged;
      continue;
    }

    if (typeof rawOperation.path !== "string") {
      return null;
    }
    const path = rawOperation.path.toLowerCase();
    const value = rawOperation.value;
    if (path === "username") {
      if (operation === "remove") return null;
      const updated = parseAttributes({ userName: value }, current);
      if (!updated) return null;
      current = { ...current, userName: updated.userName };
    } else if (path === "active") {
      if (operation === "remove") {
        current.active = true;
      } else if (typeof value === "boolean") {
        current.active = value;
      } else {
        return null;
      }
    } else if (path === "name") {
      if (operation === "remove") {
        current.firstName = "";
        current.lastName = "";
      } else {
        if (!isRecord(value)) return null;
        const updated = parseAttributes({ name: value }, current);
        if (!updated) return null;
        current = {
          ...current,
          firstName: updated.firstName,
          lastName: updated.lastName,
        };
      }
    } else if (
      (path === "name.givenname" || path === "name.familyname") &&
      operation !== "remove"
    ) {
      if (typeof value !== "string" || value.length > 120) return null;
      if (path.endsWith("givenname")) current.firstName = value.trim();
      else current.lastName = value.trim();
    } else if (
      path === "name.givenname" ||
      path === "name.familyname"
    ) {
      if (path.endsWith("givenname")) current.firstName = "";
      else current.lastName = "";
    } else if (path === "phonenumbers" && operation !== "remove") {
      const updated = parseAttributes({ phoneNumbers: value }, current);
      if (!updated) return null;
      current.phone = updated.phone;
    } else if (
      path === "phonenumbers" ||
      /^phonenumbers\[type\s+eq\s+"work"\](\.value)?$/i.test(path)
    ) {
      if (operation !== "remove") {
        if (typeof value !== "string" || value.length > 80) return null;
        current.phone = value.trim() || null;
      } else {
        current.phone = null;
      }
    } else {
      return null;
    }
  }
  return current;
}

async function userExistsInCompany(
  id: number,
  companyIdValue: number,
): Promise<ScimUserRow | null> {
  const result = await pool.query<ScimUserRow>(
    `SELECT id, email, first_name, last_name, phone, status, created_at
     FROM users
     WHERE id = $1 AND company_id = $2 AND role = 'staff'
     LIMIT 1`,
    [id, companyIdValue],
  );
  return result.rows[0] ?? null;
}

async function updateUser(
  req: Request,
  res: Response,
  id: number,
  attrs: ScimUserAttributes,
) {
  const client = await pool.connect();
  let updatedRow: ScimUserRow | undefined;
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      attrs.userName,
    ]);
    const duplicate = await client.query(
      `SELECT 1 FROM users
       WHERE lower(email) = $1 AND id <> $2
       LIMIT 1`,
      [attrs.userName, id],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      scimError(res, 409, "userName is already in use.", "uniqueness");
      return;
    }

    const updated = await client.query<ScimUserRow>(
      `UPDATE users
       SET email = $1,
           first_name = $2,
           last_name = $3,
           phone = $4,
           display_name = $5,
           status = $6,
           deactivated_at = CASE WHEN $6 = 'inactive' THEN COALESCE(deactivated_at, NOW()) ELSE NULL END
       WHERE id = $7 AND company_id = $8 AND role = 'staff'
       RETURNING id, email, first_name, last_name, phone, status, created_at`,
      [
        attrs.userName,
        attrs.firstName || null,
        attrs.lastName || null,
        attrs.phone,
        displayNameFromNames(attrs.firstName, attrs.lastName, attrs.userName),
        attrs.active ? "active" : "inactive",
        id,
        companyId(req),
      ],
    );
    updatedRow = updated.rows[0];
    if (!updatedRow) {
      await client.query("ROLLBACK");
      scimError(res, 404, "User not found.");
      return;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    ) {
      scimError(res, 409, "userName is already in use.", "uniqueness");
      return;
    }
    throw error;
  } finally {
    client.release();
  }
  if (!updatedRow) {
    throw new Error("SCIM user update completed without returning a user");
  }
  res.json(toScimUser(updatedRow, req));
}

scimRouter.use(authenticateScim);

scimRouter.get("/Users", async (req, res) => {
  const startIndex = paginationValue(req.query.startIndex, 1);
  const count = paginationValue(req.query.count, 100);
  if (
    startIndex === null ||
    startIndex < 1 ||
    count === null ||
    count > MAX_PAGE_SIZE
  ) {
    scimError(
      res,
      400,
      `startIndex must be positive and count must be between 0 and ${MAX_PAGE_SIZE}.`,
      "invalidValue",
    );
    return;
  }

  const filter =
    typeof req.query.filter === "string" ? req.query.filter : undefined;
  const filterResult = filter ? parseUserNameFilter(filter) : null;
  if (filterResult === "invalid") {
    scimError(
      res,
      400,
      'Only the filter userName eq "email" is supported.',
      "invalidFilter",
    );
    return;
  }

  const company = companyId(req);
  const email = filterResult?.email ?? null;
  const total = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::INTEGER AS total
     FROM users
     WHERE company_id = $1 AND role = 'staff'
       AND ($2::TEXT IS NULL OR lower(email) = $2)`,
    [company, email],
  );
  const users = await pool.query<ScimUserRow>(
    `SELECT id, email, first_name, last_name, phone, status, created_at
     FROM users
     WHERE company_id = $1 AND role = 'staff'
       AND ($2::TEXT IS NULL OR lower(email) = $2)
     ORDER BY id
     LIMIT $3 OFFSET $4`,
    [company, email, count, startIndex - 1],
  );
  res.json({
    schemas: [LIST_SCHEMA],
    totalResults: total.rows[0]?.total ?? 0,
    startIndex,
    itemsPerPage: users.rows.length,
    Resources: users.rows.map((row) => toScimUser(row, req)),
  });
});

scimRouter.post("/Users", async (req, res) => {
  const attrs = parseAttributes(req.body, undefined, true);
  if (!attrs) {
    scimError(
      res,
      400,
      "A valid userName and SCIM user attributes are required.",
      "invalidValue",
    );
    return;
  }

  const client = await pool.connect();
  let created: ScimUserRow | undefined;
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      attrs.userName,
    ]);
    const existing = await client.query(
      `SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1`,
      [attrs.userName],
    );
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      scimError(res, 409, "userName is already in use.", "uniqueness");
      return;
    }

    const passwordHash = await bcrypt.hash(
      randomBytes(32).toString("base64url"),
      10,
    );
    const inserted = await client.query<ScimUserRow>(
      `INSERT INTO users (
         email, password_hash, role, display_name, status, company_name,
         company_id, first_name, last_name, phone, employment_start_date,
         deactivated_at
       )
       SELECT $1, $2, 'staff', $3, $4, companies.name, companies.id,
              $5, $6, $7, $8::date,
              CASE WHEN $4 = 'inactive' THEN NOW() ELSE NULL END
       FROM companies
       WHERE companies.id = $9 AND companies.status = 'active'
       RETURNING id, email, first_name, last_name, phone, status, created_at`,
      [
        attrs.userName,
        passwordHash,
        displayNameFromNames(attrs.firstName, attrs.lastName, attrs.userName),
        attrs.active ? "active" : "inactive",
        attrs.firstName || null,
        attrs.lastName || null,
        attrs.phone,
        todayInSast(),
        companyId(req),
      ],
    );
    created = inserted.rows[0];
    if (!created) {
      await client.query("ROLLBACK");
      scimError(res, 403, "The company is not available for provisioning.");
      return;
    }
    await grantDefaultBalances(created.id, companyId(req), client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    ) {
      scimError(res, 409, "userName is already in use.", "uniqueness");
      return;
    }
    throw error;
  } finally {
    client.release();
  }

  if (!created) {
    throw new Error("SCIM user creation completed without returning a user");
  }
  const resource = toScimUser(created, req);
  res.location(resource.meta.location);
  res.status(201).json(resource);
});

scimRouter.get("/Users/:id", async (req, res) => {
  const id = parseResourceId(req.params.id);
  if (id === null) {
    scimError(res, 400, "Invalid SCIM user id.", "invalidValue");
    return;
  }
  const user = await userExistsInCompany(id, companyId(req));
  if (!user) {
    scimError(res, 404, "User not found.");
    return;
  }
  res.json(toScimUser(user, req));
});

scimRouter.put("/Users/:id", async (req, res) => {
  const id = parseResourceId(req.params.id);
  if (id === null) {
    scimError(res, 400, "Invalid SCIM user id.", "invalidValue");
    return;
  }
  const existing = await userExistsInCompany(id, companyId(req));
  if (!existing) {
    scimError(res, 404, "User not found.");
    return;
  }
  const attrs = parseAttributes(req.body, undefined, true);
  if (!attrs) {
    scimError(
      res,
      400,
      "A valid userName and SCIM user attributes are required.",
      "invalidValue",
    );
    return;
  }
  await updateUser(req, res, id, attrs);
});

scimRouter.patch("/Users/:id", async (req, res) => {
  const id = parseResourceId(req.params.id);
  if (id === null) {
    scimError(res, 400, "Invalid SCIM user id.", "invalidValue");
    return;
  }
  const existing = await userExistsInCompany(id, companyId(req));
  if (!existing) {
    scimError(res, 404, "User not found.");
    return;
  }
  const attrs = patchAttributes(req.body, currentAttributes(existing));
  if (!attrs) {
    scimError(
      res,
      400,
      "The SCIM PatchOp document is invalid.",
      "invalidValue",
    );
    return;
  }
  await updateUser(req, res, id, attrs);
});

scimRouter.delete("/Users/:id", async (req, res) => {
  const id = parseResourceId(req.params.id);
  if (id === null) {
    scimError(res, 400, "Invalid SCIM user id.", "invalidValue");
    return;
  }
  const result = await pool.query(
    `UPDATE users
     SET status = 'inactive', deactivated_at = COALESCE(deactivated_at, NOW())
     WHERE id = $1 AND company_id = $2 AND role = 'staff'`,
    [id, companyId(req)],
  );
  if (!result.rowCount) {
    scimError(res, 404, "User not found.");
    return;
  }
  res.status(204).end();
});

scimRouter.use(
  (
    error: unknown,
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    console.error("SCIM request failed", {
      method: req.method,
      path: req.path,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    scimError(res, 500, "The SCIM request could not be completed.");
  },
);
