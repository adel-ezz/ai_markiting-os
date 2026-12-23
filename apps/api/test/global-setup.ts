import { runMigrations } from '../src/database/migrate.js';

export default async function setup(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) {
    throw new Error(
      'DATABASE_URL is required for API tests (PostgreSQL 16). See docs/TESTING_STRATEGY.md',
    );
  }
  await runMigrations(process.env['DATABASE_MIGRATION_URL'] ?? url);
}
