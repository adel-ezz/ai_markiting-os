import { createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import {
  LICENSE_GRACE_DAYS,
  LICENSE_TOKEN_PREFIX,
  licenseClaimsSchema,
  type LicenseClaims,
  type LicenseStatus,
} from '@amos/shared';

const DAY_MS = 86_400_000;

export type VerifyResult =
  { ok: true; claims: LicenseClaims } | { ok: false; reason: 'malformed' | 'signature' };

/** Parses a PEM, or base64 of a DER SPKI, Ed25519 public key. Returns null when empty or invalid. */
export function parsePublicKey(value: string): KeyObject | null {
  const v = value.trim();
  if (!v) return null;
  try {
    const key = v.includes('BEGIN PUBLIC KEY')
      ? createPublicKey(v)
      : createPublicKey({ key: Buffer.from(v, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

/** Vendor-side signing (scripts/license). The private key never ships with the product. */
export function signLicense(claims: LicenseClaims, privateKey: KeyObject): string {
  const payload = Buffer.from(JSON.stringify(licenseClaimsSchema.parse(claims)), 'utf8');
  const sig = edSign(
    null,
    Buffer.from(`${LICENSE_TOKEN_PREFIX}.${payload.toString('base64url')}`),
    privateKey,
  );
  return `${LICENSE_TOKEN_PREFIX}.${payload.toString('base64url')}.${sig.toString('base64url')}`;
}

/** Verifies format, signature and claim schema. Dates are evaluated separately (licenseStatus). */
export function verifyLicense(token: string, publicKey: KeyObject): VerifyResult {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_TOKEN_PREFIX)
    return { ok: false, reason: 'malformed' };
  const [prefix, body, sig] = parts as [string, string, string];
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(sig))
    return { ok: false, reason: 'malformed' };
  const signature = Buffer.from(sig, 'base64url');
  // The signature covers the exact encoded bytes, so re-encoding tricks cannot change the claims.
  if (
    signature.length !== 64 ||
    !edVerify(null, Buffer.from(`${prefix}.${body}`), publicKey, signature)
  )
    return { ok: false, reason: 'signature' };
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const parsed = licenseClaimsSchema.safeParse(json);
  return parsed.success ? { ok: true, claims: parsed.data } : { ok: false, reason: 'malformed' };
}

const EMPTY = {
  licensee: null,
  edition: null,
  licenseId: null,
  expiresAt: null,
  graceEndsAt: null,
  features: [],
  limits: { maxCompanies: null, maxUsers: null },
} satisfies Partial<LicenseStatus>;

/** Pure status computation, so every date edge is unit-testable. */
export function licenseStatus(input: {
  token: string | null;
  publicKey: KeyObject | null;
  production: boolean;
  now: Date;
}): LicenseStatus {
  if (!input.token) {
    return input.production
      ? { state: 'invalid', reason: 'missing', ...EMPTY }
      : { state: 'development', reason: null, ...EMPTY };
  }
  if (!input.publicKey) return { state: 'invalid', reason: 'no_vendor_key', ...EMPTY };
  const v = verifyLicense(input.token, input.publicKey);
  if (!v.ok) return { state: 'invalid', reason: v.reason, ...EMPTY };
  const c = v.claims;
  const expires = new Date(c.expiresAt);
  const graceEnds = new Date(expires.getTime() + LICENSE_GRACE_DAYS * DAY_MS);
  const base = {
    licensee: c.licensee,
    edition: c.edition,
    licenseId: c.licenseId,
    expiresAt: expires.toISOString(),
    graceEndsAt: graceEnds.toISOString(),
    features: c.features,
    limits: { maxCompanies: c.maxCompanies, maxUsers: c.maxUsers },
  };
  const now = input.now.getTime();
  if (now < new Date(c.notBefore ?? c.issuedAt).getTime())
    return { state: 'invalid', reason: 'not_yet_valid', ...base };
  if (now < expires.getTime()) return { state: 'valid', reason: null, ...base };
  if (now < graceEnds.getTime()) return { state: 'grace', reason: null, ...base };
  return { state: 'expired', reason: null, ...base };
}
