import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { assessDbRole, readDbRoleFacts } from './db-role-check.js';

const ok = {
  role: 'amos_api',
  superuser: false,
  bypassRls: false,
  appMember: true,
  maintenanceMember: false,
};

describe('PP-11 database login role check', () => {
  it('accepts a least-privilege login and rejects RLS-bypassing ones', () => {
    expect(assessDbRole(ok)).toEqual([]);
    expect(assessDbRole({ ...ok, superuser: true })).toEqual([expect.stringMatching(/superuser/)]);
    expect(assessDbRole({ ...ok, bypassRls: true })).toEqual([expect.stringMatching(/BYPASSRLS/)]);
    expect(assessDbRole({ ...ok, appMember: false })).toEqual([expect.stringMatching(/amos_app/)]);
    expect(assessDbRole({ ...ok, maintenanceMember: true })).toEqual([
      expect.stringMatching(/amos_maintenance/),
    ]);
  });

  it('reads the facts from PostgreSQL', async () => {
    const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    try {
      const facts = await readDbRoleFacts(pool);
      expect(facts.role).toBeTruthy();
      expect(facts.appMember).toBe(true);
    } finally {
      await pool.end();
    }
  });
});
