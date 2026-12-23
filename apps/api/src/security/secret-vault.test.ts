import { describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env.js';
import { parseKeyRing, SecretVault } from './secret-vault.service.js';

const k = (n: number) => Buffer.alloc(32, n).toString('base64');
const vault = (keys: string, active?: string) =>
  new SecretVault(
    loadEnv({
      DATABASE_URL: 'postgres://x',
      AMOS_ENCRYPTION_KEYS: keys,
      ...(active ? { AMOS_ENCRYPTION_ACTIVE_KEY_VERSION: active } : {}),
    }),
  );

describe('SecretVault', () => {
  it('round-trips and never stores plaintext', () => {
    const v = vault(`1:${k(1)}`);
    const sealed = v.encrypt('sk-live-very-secret', 'ctx-a');
    expect(sealed.ciphertext.includes(Buffer.from('very-secret'))).toBe(false);
    expect(v.decrypt(sealed, 'ctx-a')).toBe('sk-live-very-secret');
  });

  it('uses a fresh data key and IV per encryption', () => {
    const v = vault(`1:${k(1)}`);
    expect(v.encrypt('same', 'c').ciphertext.equals(v.encrypt('same', 'c').ciphertext)).toBe(false);
  });

  it('rejects a different context (cross-tenant copy) and tampering', () => {
    const v = vault(`1:${k(1)}`);
    const sealed = v.encrypt('value', 'company-a:secret-1');
    expect(() => v.decrypt(sealed, 'company-b:secret-1')).toThrow();
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => v.decrypt({ ...sealed, ciphertext: tampered }, 'company-a:secret-1')).toThrow();
  });

  it('supports key rotation: new writes use the active key, old data stays readable', () => {
    const old = vault(`1:${k(1)}`).encrypt('legacy', 'c');
    const rotated = vault(`1:${k(1)},2:${k(2)}`);
    expect(rotated.encrypt('new', 'c').keyVersion).toBe(2);
    expect(rotated.decrypt(old, 'c')).toBe('legacy');
  });

  it('refuses to operate without keys and validates the key ring', () => {
    const v = new SecretVault(loadEnv({ DATABASE_URL: 'postgres://x' }));
    expect(v.configured).toBe(false);
    expect(() => v.encrypt('x', 'c')).toThrow(/not configured/);
    expect(() => parseKeyRing('1:short')).toThrow();
    expect(() => vault(`1:${k(1)}`, '3')).toThrow(/ACTIVE_KEY_VERSION/);
  });
});
