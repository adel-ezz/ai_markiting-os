import { Inject, Injectable } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export const PG_POOL = Symbol('PG_POOL');
export const APP_DB_ROLE = 'amos_app';
/** Purges expired data (retention); never used for request handling. */
export const MAINTENANCE_DB_ROLE = 'amos_maintenance';

export type Tx = NodePgDatabase<typeof schema>;

/** Security context bound to a transaction; drives PostgreSQL RLS policies. */
export interface DbContext {
  companyId?: string | undefined;
  userId?: string | undefined;
}

/**
 * The ONLY way application code touches the database. Every call runs in a transaction that:
 *  1. switches to the least-privilege `amos_app` role (RLS always applies), and
 *  2. sets `app.company_id` / `app.user_id` transaction-locally for RLS policies.
 * With no company context, tenant tables return no rows (fail closed).
 */
@Injectable()
export class Db {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async tx<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${APP_DB_ROLE}`);
      await client.query(
        "SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)",
        [ctx.companyId ?? '', ctx.userId ?? ''],
      );
      const result = await fn(drizzle(client, { schema }));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Retention maintenance only (PP-07): runs as `amos_maintenance`, the single role allowed to
   * delete expired audit and usage rows. Callers: RetentionService.purge (CLI / scheduled task).
   */
  async maintenance<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${MAINTENANCE_DB_ROLE}`);
      await client.query("SELECT set_config('app.allow_purge', 'on', true)");
      const result = await fn(drizzle(client, { schema }));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/** PostgreSQL unique_violation. */
export function isUniqueViolation(err: unknown): boolean {
  const cause = err instanceof Error && 'cause' in err ? err.cause : err;
  return (
    typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === '23505'
  );
}
