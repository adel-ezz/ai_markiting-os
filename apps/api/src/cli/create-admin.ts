/**
 * Bootstraps a platform administrator (no public "first user becomes admin" endpoint exists).
 * Usage: AMOS_ADMIN_EMAIL=... AMOS_ADMIN_PASSWORD=... AMOS_ADMIN_NAME=... pnpm --filter @amos/api admin:create
 * Credentials are read from the environment so they never appear in shell history arguments.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { registerRequestSchema } from '@amos/shared';
import { AppModule } from '../app.module.js';
import { AuthService } from '../auth/auth.service.js';
import { AppException } from '../common/errors/app.exception.js';

async function main(): Promise<void> {
  const input = registerRequestSchema.parse({
    email: process.env['AMOS_ADMIN_EMAIL'],
    password: process.env['AMOS_ADMIN_PASSWORD'],
    displayName: process.env['AMOS_ADMIN_NAME'] ?? 'Platform Administrator',
  });
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const user = await app
      .get(AuthService)
      .createUser(input, true, { requestId: 'cli', ip: null, userAgent: 'cli' });
    process.stdout.write(`Platform admin created: ${user.email}\n`);
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Failed: ${err instanceof Error ? err.message : String(err)}\n`);
  // Policy details (e.g. "too common") are safe to show the operator; never the password.
  if (err instanceof AppException && err.details)
    for (const d of err.details) process.stderr.write(`  - ${d.message}\n`);
  process.exit(1);
});
