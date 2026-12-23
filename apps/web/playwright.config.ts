import { tmpdir } from 'node:os';
import { defineConfig, devices } from '@playwright/test';

// In environments with a pre-installed Chromium (e.g. cloud dev containers) set
// PLAYWRIGHT_CHROMIUM_EXECUTABLE to its path. CI installs browsers with `playwright install`.
const executablePath = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE'];
// Full-stack journeys run against the real API + PostgreSQL when a database is provided.
const databaseUrl = process.env['E2E_DATABASE_URL'];
const launch = executablePath ? { launchOptions: { executablePath } } : {};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'off',
  },
  projects: [
    {
      name: 'mocked',
      testIgnore: /fullstack\//,
      use: { ...devices['Desktop Chrome'], ...launch },
    },
    ...(databaseUrl
      ? [
          {
            name: 'fullstack',
            testMatch: /fullstack\/.*\.spec\.ts/,
            use: { ...devices['Desktop Chrome'], ...launch },
          },
          {
            name: 'fullstack-mobile',
            testMatch: /fullstack\/.*\.mobile\.ts/,
            use: { ...devices['Pixel 7'], ...launch },
          },
        ]
      : []),
  ],
  webServer: [
    {
      command: 'pnpm build && pnpm preview',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
    },
    ...(databaseUrl
      ? [
          {
            // Real API (built), migrations applied first. Synthetic test data only.
            command:
              'pnpm --filter @amos/api build && cd ../api && node dist/database/migrate.js && node dist/main.js',
            url: 'http://127.0.0.1:3000/api/v1/health',
            reuseExistingServer: !process.env['CI'],
            timeout: 180_000,
            env: {
              NODE_ENV: 'test',
              DATABASE_URL: databaseUrl,
              API_PORT: '3000',
              CORS_ORIGINS: 'http://127.0.0.1:4173',
              APP_BASE_URL: 'http://127.0.0.1:4173',
              ALLOW_SELF_REGISTRATION: 'true',
              RATE_LIMIT_MAX: '100000',
              AUTH_RATE_LIMIT_MAX: '100000',
              ASSET_STORAGE_DIR: `${tmpdir()}/amos-e2e-assets`,
              AMOS_ENCRYPTION_KEYS: `1:${Buffer.alloc(32, 9).toString('base64')}`,
            },
          },
        ]
      : []),
  ],
});
