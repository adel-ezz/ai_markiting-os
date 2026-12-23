import { describe, expect, it } from 'vitest';
import {
  dbRoleCheck,
  enforcePrivilegedMfa,
  isCookieSecure,
  isSwaggerEnabled,
  loadEnv,
  secureOrigin,
  requireEmailVerification,
} from './env.js';

const DB = { DATABASE_URL: 'postgres://u:p@localhost/db' };
/** A complete, valid production configuration (PP-04, PP-10, PP-11). */
const PROD = {
  ...DB,
  NODE_ENV: 'production',
  AMOS_ENCRYPTION_KEYS: 'x',
  EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: 'smtp.example.com',
  APP_BASE_URL: 'https://app.example.com',
  CORS_ORIGINS: 'https://app.example.com',
};

describe('loadEnv', () => {
  it('applies safe defaults', () => {
    const env = loadEnv({ DATABASE_URL: 'postgres://u:p@localhost/db' });
    expect(env.API_PORT).toBe(3000);
    expect(env.API_HOST).toBe('127.0.0.1');
    expect(env.CORS_ORIGINS).toContain('http://localhost:5173');
    expect(env.ALLOW_SELF_REGISTRATION).toBe(false);
  });

  it('rejects invalid values', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...DB, API_PORT: 'abc' })).toThrow(/API_PORT/);
    expect(() => loadEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...DB, CORS_ORIGINS: 'not a url' })).toThrow(/CORS_ORIGINS/);
    expect(() => loadEnv({ ...DB, NODE_ENV: 'production' })).toThrow(/AMOS_ENCRYPTION_KEYS/);
    expect(() =>
      loadEnv({
        ...DB,
        ...PROD,
        ALLOW_SELF_REGISTRATION: 'true',
      }),
    ).toThrow(/ALLOW_SELF_REGISTRATION/);
  });

  it('disables swagger in production by default', () => {
    expect(isSwaggerEnabled(loadEnv(PROD))).toBe(false);
    expect(isSwaggerEnabled(loadEnv({ ...DB, NODE_ENV: 'development' }))).toBe(true);
  });

  it('defaults to secure cookies in production only', () => {
    expect(isCookieSecure(loadEnv(PROD))).toBe(true);
    expect(isCookieSecure(loadEnv({ ...DB, NODE_ENV: 'development' }))).toBe(false);
  });

  it('enforces transport, email and account security settings in production', () => {
    expect(() => loadEnv(PROD)).not.toThrow();
    const bad: [Record<string, string>, RegExp][] = [
      [{ EMAIL_PROVIDER: 'mock' }, /EMAIL_PROVIDER/],
      [{ SMTP_SECURITY: 'none' }, /SMTP_SECURITY/],
      [{ COOKIE_SECURE: 'false' }, /COOKIE_SECURE/],
      [{ APP_BASE_URL: 'http://app.example.com' }, /APP_BASE_URL/],
      [{ CORS_ORIGINS: 'http://app.example.com' }, /CORS_ORIGINS/],
      [{ AMOS_LICENSE_PUBLIC_KEY: 'MCowBQYDK2VwAyEA' }, /AMOS_LICENSE_PUBLIC_KEY/],
      [{ AUTH_REQUIRE_EMAIL_VERIFICATION: 'false' }, /AUTH_REQUIRE_EMAIL_VERIFICATION/],
      [{ AUTH_ENFORCE_MFA_PRIVILEGED: 'false' }, /AUTH_ENFORCE_MFA_PRIVILEGED/],
      [{ DB_ROLE_CHECK: 'false' }, /DB_ROLE_CHECK/],
    ];
    for (const [patch, err] of bad) expect(() => loadEnv({ ...PROD, ...patch })).toThrow(err);
    const prod = loadEnv(PROD);
    expect([requireEmailVerification(prod), enforcePrivilegedMfa(prod), dbRoleCheck(prod)]).toEqual(
      [true, true, true],
    );
    const dev = loadEnv({ ...DB, NODE_ENV: 'development' });
    expect([requireEmailVerification(dev), enforcePrivilegedMfa(dev), dbRoleCheck(dev)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('allows plain http in production only for a loopback-only local install (ADR-0037)', () => {
    const local = {
      ...PROD,
      APP_BASE_URL: 'http://localhost:8080',
      CORS_ORIGINS: 'http://localhost:8080',
    };
    expect(() => loadEnv(local)).not.toThrow();
    expect(() => loadEnv({ ...local, APP_BASE_URL: 'http://127.0.0.1:8080' })).not.toThrow();
    // Listening on all interfaces, a LAN name or a look-alike host: refused.
    expect(() => loadEnv({ ...local, API_HOST: '0.0.0.0' })).toThrow(/APP_BASE_URL/);
    expect(() => loadEnv({ ...local, APP_BASE_URL: 'http://amos.local:8080' })).toThrow(
      /APP_BASE_URL/,
    );
    expect(() => loadEnv({ ...local, CORS_ORIGINS: 'http://localhost.evil.com' })).toThrow(
      /CORS_ORIGINS/,
    );
    expect(secureOrigin('http://[::1]:8080', '::1')).toBe(true);
    expect(secureOrigin('ftp://localhost', '127.0.0.1')).toBe(false);
    expect(secureOrigin('not a url', '127.0.0.1')).toBe(false);
    // Secure cookies stay mandatory.
    expect(() => loadEnv({ ...local, COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
    expect(isCookieSecure(loadEnv(local))).toBe(true);
  });

  it('treats empty values as unset without weakening production rules', () => {
    expect(() =>
      loadEnv({ ...PROD, SMTP_USER: '', SMTP_PASSWORD: '', AMOS_LICENSE: '' }),
    ).not.toThrow();
    expect(() => loadEnv({ ...PROD, AMOS_ENCRYPTION_KEYS: '' })).toThrow(/AMOS_ENCRYPTION_KEYS/);
    expect(() => loadEnv({ ...PROD, SMTP_HOST: '' })).toThrow(/SMTP_HOST/);
    expect(isCookieSecure(loadEnv({ ...PROD, COOKIE_SECURE: '' }))).toBe(true);
  });
});
