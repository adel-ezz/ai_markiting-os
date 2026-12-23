import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  generateTotpSecret,
  hotp,
  otpauthUri,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B (SHA1 seed "12345678901234567890"), truncated to 6 digits.
const SEED = Buffer.from('12345678901234567890');
const B32 = base32Encode(SEED);

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    const vectors: [number, string][] = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [t, code] of vectors) {
      expect(hotp(SEED, Math.floor(t / 30))).toBe(code);
      expect(verifyTotp(B32, code, t * 1000)).toBe(Math.floor(t / 30));
    }
  });

  it('accepts ±1 step of drift only and rejects malformed codes', () => {
    const t = 1111111109 * 1000;
    expect(verifyTotp(B32, '081804', t + 30_000)).not.toBeNull();
    expect(verifyTotp(B32, '081804', t + 90_000)).toBeNull();
    expect(verifyTotp(B32, '81804', t)).toBeNull();
    expect(verifyTotp(B32, 'abcdef', t)).toBeNull();
  });

  it('round-trips base32 and generates usable secrets and recovery codes', () => {
    expect(base32Decode(B32).equals(SEED)).toBe(true);
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(otpauthUri(s, 'a@example.com')).toMatch(/^otpauth:\/\/totp\/.+secret=/);
    expect(generateRecoveryCode()).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  });
});
