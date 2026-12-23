/**
 * Master-key rotation (PP-09). Procedure: docs/SECURITY_OPERATIONS.md.
 *   1. Add the new key to AMOS_ENCRYPTION_KEYS (keep the old one) and set
 *      AMOS_ENCRYPTION_ACTIVE_KEY_VERSION to it; restart the API (new writes use it).
 *   2. pnpm --filter @amos/api keys:rotate   (re-wraps every stored data key; idempotent)
 *   3. Only when the report shows remaining = 0 everywhere, remove the old key and restart.
 * Uses DATABASE_MAINTENANCE_URL (member of amos_app and amos_maintenance) when set.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

async function main(): Promise<void> {
  const maint = process.env['DATABASE_MAINTENANCE_URL'];
  if (maint) process.env['DATABASE_URL'] = maint;
  const { AppModule } = await import('../app.module.js');
  const { KeyRotationService } = await import('../security/key-rotation.service.js');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const report = await app.get(KeyRotationService).rotate();
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (Object.values(report.remaining).some((n) => n > 0)) {
      process.stderr.write('Some rows still use an old key version; do not retire it yet.\n');
      process.exitCode = 2;
    }
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Key rotation failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
