import type { PoolClient } from "pg";

export type DepartmentRow = {
  id: number;
  name: string;
  manager_id: number | null;
  manager_name: string | null;
  max_off: number | null;
};

export type RosterResult =
  | { ok: true; department: DepartmentRow }
  | { ok: false; status: 400 | 404; error: string };

const DEPARTMENT_SELECT = `id, name, manager_id,
         (
           SELECT COALESCE(users.display_name, users.email)
           FROM users
           WHERE users.id = departments.manager_id
             AND users.company_id = departments.company_id
         ) AS manager_name,
         max_off`;

export function toPublicDepartment(row: DepartmentRow) {
  return {
    id: row.id,
    name: row.name,
    managerId: row.manager_id,
    managerName: row.manager_name,
    maxOff: row.max_off,
  };
}

export function isDepartmentNameConflict(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "23505" &&
    "constraint" in err &&
    err.constraint === "departments_company_id_name_unique_idx"
  );
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function parseOptionalManagerId(
  value: unknown,
): number | null | undefined {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (isPositiveInteger(value)) {
    return value;
  }
  return undefined;
}

export function parseMemberIds(value: unknown): number[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (!isPositiveInteger(item)) {
      return undefined;
    }
    if (!seen.has(item)) {
      seen.add(item);
      ids.push(item);
    }
  }
  return ids;
}

export async function applyDepartmentRoster(
  client: PoolClient,
  input: {
    companyId: number;
    departmentId: number;
    managerId: number | null;
    memberIds: number[];
  },
): Promise<RosterResult> {
  const department = await client.query<{ id: number }>(
    `SELECT id
     FROM departments
     WHERE id = $1 AND company_id = $2
     FOR UPDATE`,
    [input.departmentId, input.companyId],
  );
  if (department.rowCount === 0) {
    return { ok: false, status: 404, error: "Department not found" };
  }

  const memberIds = [...input.memberIds];
  if (input.managerId !== null && !memberIds.includes(input.managerId)) {
    memberIds.push(input.managerId);
  }

  if (input.managerId !== null) {
    const manager = await client.query<{ id: number }>(
      `SELECT id
       FROM users
       WHERE id = $1 AND company_id = $2 AND role = 'manager'
       FOR UPDATE`,
      [input.managerId, input.companyId],
    );
    if (manager.rowCount === 0) {
      return {
        ok: false,
        status: 400,
        error: "Manager must have the manager role in your company",
      };
    }
  }

  if (memberIds.length > 0) {
    const members = await client.query<{ id: number; role: string }>(
      `SELECT id, role
       FROM users
       WHERE company_id = $1 AND id = ANY($2::int[])
       ORDER BY id
       FOR UPDATE`,
      [input.companyId, memberIds],
    );
    if (members.rowCount !== memberIds.length) {
      return {
        ok: false,
        status: 400,
        error: "People must belong to your company",
      };
    }
    if (members.rows.some((row) => row.role === "platform")) {
      return {
        ok: false,
        status: 400,
        error: "People must belong to your company",
      };
    }
  }

  await client.query(
    `UPDATE departments
     SET manager_id = $1
     WHERE id = $2 AND company_id = $3`,
    [input.managerId, input.departmentId, input.companyId],
  );

  await client.query(
    `UPDATE users
     SET department_id = NULL
     WHERE company_id = $1
       AND department_id = $2
       AND NOT (id = ANY($3::int[]))`,
    [input.companyId, input.departmentId, memberIds],
  );

  if (memberIds.length > 0) {
    await client.query(
      `UPDATE users
       SET department_id = $1
       WHERE company_id = $2 AND id = ANY($3::int[])`,
      [input.departmentId, input.companyId, memberIds],
    );
  }

  const updated = await client.query<DepartmentRow>(
    `SELECT ${DEPARTMENT_SELECT}
     FROM departments
     WHERE id = $1 AND company_id = $2`,
    [input.departmentId, input.companyId],
  );

  return { ok: true, department: updated.rows[0] };
}
