import { describe, expect, it } from 'vitest';
import { AppException } from '../common/errors/app.exception.js';
import { COMMON_PASSWORD_BASES } from './common-passwords.data.js';
import { PasswordService, isCommonBase } from './password.service.js';
import { deriveCsrfToken, generateToken, safeEqual, sha256 } from './tokens.js';

const svc = new PasswordService();

describe('PasswordService', () => {
  it('hashes with Argon2id and verifies', async () => {
    const h = await svc.hash('Correct-Horse-Battery-9');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await svc.verify(h, 'Correct-Horse-Battery-9')).toBe(true);
    expect(await svc.verify(h, 'wrong')).toBe(false);
    expect(await svc.verify('not-a-hash', 'x')).toBe(false);
  });

  it('enforces the password policy', () => {
    const weak =
      (p: string, e = 'someone@example.test') =>
      () => {
        svc.assertStrong(p, e);
      };
    expect(weak('short')).toThrow(AppException);
    expect(weak('password1234')).toThrow(AppException);
    expect(weak('aaaaaaaaaaaaaa')).toThrow(AppException);
    expect(weak('johnsmith-is-great', 'johnsmith@example.test')).toThrow(AppException);
    expect(weak('Correct-Horse-Battery-9')).not.toThrow();
  });

  it('rejects common passwords padded with digits or symbols (ASVS 2.1.7, offline list)', () => {
    for (const p of ['Sunshine2024!!', '!!Football1234', 'qwertyuiop123', 'Superman123456'])
      expect(isCommonBase(p.toLowerCase()), p).toBe(true);
    for (const p of ['correct-horse-battery-9', 'my sunshine is long', 'vt7#kq2!mz9xw'])
      expect(isCommonBase(p), p).toBe(false);
    expect(COMMON_PASSWORD_BASES.size).toBeGreaterThan(5000);
  });
});

describe('tokens', () => {
  it('generates 256-bit tokens and session-bound CSRF tokens', () => {
    const t = generateToken();
    expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    expect(deriveCsrfToken(t)).not.toBe(deriveCsrfToken(generateToken()));
    expect(sha256(t)).not.toContain(t);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
