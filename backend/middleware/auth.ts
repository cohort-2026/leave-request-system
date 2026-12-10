import type { NextFunction, Request, Response } from "express";
import { pool } from "../db.js";
import {
  readSessionUserId,
  type Role,
  type UserRow,
} from "../session.js";

const NOT_SIGNED_IN = "Not signed in";
const NOT_ALLOWED = "You are not allowed to do that";
const COMPANY_SUSPENDED =
  "This company is suspended. Contact your platform administrator.";

export type AuthedUser = {
  id: number;
  email: string;
  role: Role;
  display_name: string | null;
  status: string;
  company_name: string | null;
  company_id: number | null;
  company_status: string | null;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthedUser;
    }
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = readSessionUserId(req);
  if (userId === null) {
    res.status(401).json({ error: NOT_SIGNED_IN });
    return;
  }

  const result = await pool.query<
    Pick<
      UserRow,
      | "id"
      | "email"
      | "role"
      | "display_name"
      | "status"
      | "company_name"
      | "company_id"
    > & { company_status: string | null }
  >(
    `SELECT users.id, users.email, users.role, users.display_name, users.status,
            users.company_name, users.company_id, companies.status AS company_status
     FROM users
     LEFT JOIN companies ON companies.id = users.company_id
     WHERE users.id = $1
     LIMIT 1`,
    [userId],
  );
  const user = result.rows[0];

  if (!user) {
    res.status(401).json({ error: NOT_SIGNED_IN });
    return;
  }

  if (user.company_status === "suspended") {
    res.status(403).json({ error: COMPANY_SUSPENDED });
    return;
  }

  if (user.status === "inactive") {
    res.status(403).json({ error: "This account is inactive" });
    return;
  }

  req.user = {
    id: user.id,
    email: user.email,
    role: user.role,
    display_name: user.display_name,
    status: user.status,
    company_name: user.company_name,
    company_id: user.company_id,
    company_status: user.company_status,
  };

  next();
}

// Must run after requireAuth. 401 = we don't know who you are.
// 403 = we know, and the answer is no.
export function requireRole(...allowed: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: NOT_SIGNED_IN });
      return;
    }

    if (!allowed.includes(req.user.role)) {
      res.status(403).json({ error: NOT_ALLOWED });
      return;
    }

    next();
  };
}
