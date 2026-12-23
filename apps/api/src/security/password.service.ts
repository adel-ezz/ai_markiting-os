import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { ErrorCode, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { COMMON_PASSWORD_BASES } from './common-passwords.data.js';

/** OWASP Password Storage Cheat Sheet: Argon2id, m=19 MiB, t=2, p=1 (minimum recommended). */
// The library default algorithm is Argon2id (asserted by password.service.test.ts).
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

const COMMON_PASSWORDS = new Set([
  'password1234',
  '123456789012',
  'qwertyuiopas',
  'passwordpassword',
  'letmein12345',
  'welcome12345',
  'administrator',
  'iloveyou1234',
  'changeme1234',
]);

/**
 * ASVS 2.1.7 (offline): a password is "common" when it is a known common password, or one padded
 * with digits/symbols (e.g. "Sunshine2024!!" → "sunshine"). Passphrases are unaffected.
 */
export function isCommonBase(lower: string): boolean {
  if (COMMON_PASSWORD_BASES.has(lower)) return true;
  const base = lower.replace(/^[^a-z]+|[^a-z]+$/g, '');
  return base.length >= 4 && COMMON_PASSWORD_BASES.has(base);
}

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Spend equivalent time when the user does not exist, to avoid user enumeration by timing. */
  async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('dummy-password-for-timing');
    await this.verify(await this.dummyHash, password);
  }

  assertStrong(password: string, email: string): void {
    const problems: string[] = [];
    if (password.length < PASSWORD_MIN_LENGTH)
      problems.push(`at least ${PASSWORD_MIN_LENGTH} characters`);
    if (password.length > PASSWORD_MAX_LENGTH)
      problems.push(`at most ${PASSWORD_MAX_LENGTH} characters`);
    const lower = password.toLowerCase();
    const local = email.split('@')[0] ?? '';
    if (local.length >= 4 && lower.includes(local))
      problems.push('must not contain your email name');
    if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(password) || isCommonBase(lower))
      problems.push('too common');
    if (problems.length) {
      throw new AppException(
        ErrorCode.AUTH_WEAK_PASSWORD,
        'Password does not meet the policy.',
        problems.map((message) => ({ path: 'password', message })),
      );
    }
  }
}
