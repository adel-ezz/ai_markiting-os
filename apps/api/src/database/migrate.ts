/**
 * Applies committed SQL migrations (apps/api/drizzle). Used by `pnpm db:migrate`, tests and
 * production installs. Must run with the schema-owner role (DATABASE_MIGRATION_URL), which needs
 * CREATEROLE the first time (to create `amos_app`).
 */
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function runMigrations(connectionString: string): Promise<void> {
  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env['DATABASE_MIGRATION_URL'] ?? process.env['DATABASE_URL'];
  if (!url) {
    process.stderr.write('DATABASE_MIGRATION_URL or DATABASE_URL is required\n');
    process.exit(1);
  }
  runMigrations(url).then(
    () => process.stdout.write('Migrations applied\n'),
    (err: unknown) => {
      process.stderr.write(
        `Migration failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    },
  );
}
