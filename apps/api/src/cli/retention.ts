/**
 * Purges data past its retention window (PP-07). Run daily from cron / Windows Task Scheduler:
 *   pnpm --filter @amos/api retention:run
 * Uses DATABASE_MAINTENANCE_URL (a login that is a member of amos_maintenance) when set, so the
 * API's own login never needs the right to delete audit records.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

async function main(): Promise<void> {
  const maint = process.env['DATABASE_MAINTENANCE_URL'];
  if (maint) process.env['DATABASE_URL'] = maint;
  const { AppModule } = await import('../app.module.js');
  const { RetentionService } = await import('../governance/retention.service.js');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(RetentionService).purge();
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Retention purge failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
