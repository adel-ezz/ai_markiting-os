import { tmpdir } from 'node:os';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is required so decorator metadata is emitted (NestJS dependency injection).
// Integration tests need PostgreSQL: DATABASE_URL must point to a disposable database.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 20_000,
    env: {
      NODE_ENV: 'test',
      ALLOW_SELF_REGISTRATION: 'true',
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '100000',
      LOGIN_MAX_FAILURES: '3',
      // Test-only key (fixed, low-entropy, not a secret). Never use outside tests.
      ASSET_STORAGE_DIR: `${tmpdir()}/amos-test-assets`,
      ASSET_MAX_BYTES: '200000',
      ASSET_COMPANY_QUOTA_BYTES: '1048576',
      AMOS_ENCRYPTION_KEYS: `1:${Buffer.alloc(32, 7).toString('base64')}`,
    },
  },
});
