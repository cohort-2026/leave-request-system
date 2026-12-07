import type { Pool } from "pg";

export const SICK_PATTERN_WINDOW_DAYS = 56;
export const SICK_PATTERN_THRESHOLD = 2;

export function sickPatternWindowStart(today: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new Error("Expected a YYYY-MM-DD date");
  }
  const date = new Date(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== today) {
    throw new Error("Expected a valid YYYY-MM-DD date");
  }
  date.setUTCDate(date.getUTCDate() - SICK_PATTERN_WINDOW_DAYS);
  return date.toISOString().slice(0, 10);
}

export function isSickPattern(count: number): boolean {
  return count > SICK_PATTERN_THRESHOLD;
}

export async function getSickPatternCount(
  pool: Pool,
  companyId: number,
  employeeUserId: number,
  today: string,
): Promise<number> {
  const windowStart = sickPatternWindowStart(today);
  const result = await pool.query<{ sick_count: number | string }>(
    `SELECT COUNT(*)::INT AS sick_count
     FROM leave_requests AS request
     JOIN leave_types AS type
       ON type.id = request.leave_type_id
      AND type.company_id = request.company_id
     WHERE request.company_id = $1
       AND request.employee_user_id = $2
       AND LOWER(BTRIM(type.name)) = 'sick'
       AND request.status IN ('pending', 'pending_hr', 'approved')
       AND request.start_date >= $3::DATE
       AND request.start_date <= $4::DATE`,
    [companyId, employeeUserId, windowStart, today],
  );
  return Number(result.rows[0]?.sick_count ?? 0);
}
