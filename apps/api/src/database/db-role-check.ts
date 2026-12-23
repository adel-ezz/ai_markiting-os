import type pg from 'pg';
import { APP_DB_ROLE, MAINTENANCE_DB_ROLE } from './db.service.js';

export interface DbRoleFacts {
  role: string;
  superuser: boolean;
  bypassRls: boolean;
  appMember: boolean;
  maintenanceMember: boolean;
}

/**
 * PP-11: the API login must not be able to bypass row-level security. Returns the problems; an
 * empty list means the connection is acceptable for production.
 */
export function assessDbRole(f: DbRoleFacts): string[] {
  const problems: string[] = [];
  if (f.superuser) problems.push(`login role "${f.role}" is a superuser`);
  if (f.bypassRls) problems.push(`login role "${f.role}" has BYPASSRLS`);
  if (!f.appMember) problems.push(`login role "${f.role}" is not a member of ${APP_DB_ROLE}`);
  if (f.maintenanceMember)
    problems.push(
      `login role "${f.role}" can act as ${MAINTENANCE_DB_ROLE}; use a separate DATABASE_MAINTENANCE_URL login for retention`,
    );
  return problems;
}

export async function readDbRoleFacts(pool: pg.Pool): Promise<DbRoleFacts> {
  const { rows } = await pool.query<{
    role: string;
    superuser: boolean;
    bypass: boolean;
    app: boolean;
    maint: boolean;
  }>(
    `SELECT current_user AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypass,
            pg_has_role(current_user, $1, 'MEMBER') AS app,
            (SELECT count(*) > 0 FROM pg_roles WHERE rolname = $2) AND pg_has_role(current_user, $2, 'MEMBER') AS maint
       FROM pg_roles r WHERE r.rolname = current_user`,
    [APP_DB_ROLE, MAINTENANCE_DB_ROLE],
  );
  const r = rows[0];
  if (!r) throw new Error('Could not read the database login role.');
  return {
    role: r.role,
    superuser: r.superuser,
    bypassRls: r.bypass,
    appMember: r.app,
    maintenanceMember: r.maint,
  };
}
