import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LICENSE_GRACE_DAYS, licenseClaimsSchema, type LicenseClaims } from '@amos/shared';
import { licenseStatus, parsePublicKey, signLicense, verifyLicense } from './license-token.js';

const vendor = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const pubB64 = vendor.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const DAY = 86_400_000;
const now = new Date('2027-06-01T00:00:00Z');

function claims(over: Partial<LicenseClaims> = {}): LicenseClaims {
  return {
    licenseId: randomUUID(),
    licensee: 'Example Agency',
    edition: 'professional',
    maxCompanies: 10,
    maxUsers: 50,
    features: ['real_ai_providers'],
    issuedAt: '2027-01-01T00:00:00Z',
    expiresAt: '2028-01-01T00:00:00Z',
    ...over,
  };
}
const status = (token: string | null, production = true, at = now) =>
  licenseStatus({ token, publicKey: parsePublicKey(pubB64), production, now: at });

describe('license tokens', () => {
  it('accepts a correctly signed license and reports its limits', () => {
    const s = status(signLicense(claims(), vendor.privateKey));
    expect(s.state).toBe('valid');
    expect(s.limits).toEqual({ maxCompanies: 10, maxUsers: 50 });
    expect(s.features).toEqual(['real_ai_providers']);
  });

  it('rejects a license signed with another key', () => {
    expect(status(signLicense(claims(), other.privateKey))).toMatchObject({
      state: 'invalid',
      reason: 'signature',
    });
  });

  it('rejects any change to the claims after signing', () => {
    const token = signLicense(claims(), vendor.privateKey);
    const [p, body, sig] = token.split('.') as [string, string, string];
    const json = JSON.parse(Buffer.from(body, 'base64url').toString()) as LicenseClaims;
    const forged = Buffer.from(JSON.stringify({ ...json, maxCompanies: 100_000 })).toString(
      'base64url',
    );
    expect(status(`${p}.${forged}.${sig}`)).toMatchObject({
      state: 'invalid',
      reason: 'signature',
    });
  });

  it('rejects malformed tokens without throwing', () => {
    for (const t of ['', 'x', 'AMOS1.a', 'AMOS2.a.b', 'AMOS1.@@.##', 'AMOS1.e30.AAAA'])
      expect(['invalid', 'development']).toContain(status(t).state);
    expect(verifyLicense('AMOS1.e30.AAAA', vendor.publicKey).ok).toBe(false);
  });

  it('evaluates not-yet-valid, grace and expiry boundaries', () => {
    const c = claims({ notBefore: '2027-07-01T00:00:00Z' });
    expect(status(signLicense(c, vendor.privateKey)).reason).toBe('not_yet_valid');
    const token = signLicense(claims({ expiresAt: '2027-06-01T00:00:00Z' }), vendor.privateKey);
    expect(status(token, true, new Date(now.getTime() - 1)).state).toBe('valid');
    expect(status(token).state).toBe('grace');
    const graceEnd = now.getTime() + LICENSE_GRACE_DAYS * DAY;
    expect(status(token, true, new Date(graceEnd - 1)).state).toBe('grace');
    expect(status(token, true, new Date(graceEnd)).state).toBe('expired');
  });

  it('is development mode without a license outside production, invalid in production', () => {
    expect(status(null, false).state).toBe('development');
    expect(status(null, true)).toMatchObject({ state: 'invalid', reason: 'missing' });
    const s = licenseStatus({
      token: signLicense(claims(), vendor.privateKey),
      publicKey: null,
      production: false,
      now,
    });
    expect(s).toMatchObject({ state: 'invalid', reason: 'no_vendor_key' });
  });

  it('only accepts Ed25519 public keys, as PEM or base64 DER', () => {
    expect(
      parsePublicKey(vendor.publicKey.export({ format: 'pem', type: 'spki' }).toString()),
    ).not.toBeNull();
    expect(parsePublicKey(pubB64)).not.toBeNull();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(
      parsePublicKey(rsa.publicKey.export({ format: 'pem', type: 'spki' }).toString()),
    ).toBeNull();
    expect(parsePublicKey('not a key')).toBeNull();
    expect(parsePublicKey('')).toBeNull();
  });

  it('refuses to sign unknown features or impossible limits', () => {
    expect(licenseClaimsSchema.safeParse({ ...claims(), features: ['everything'] }).success).toBe(
      false,
    );
    expect(licenseClaimsSchema.safeParse({ ...claims(), maxUsers: 0 }).success).toBe(false);
    expect(() => signLicense({ ...claims(), maxCompanies: -1 }, vendor.privateKey)).toThrow();
  });
});
