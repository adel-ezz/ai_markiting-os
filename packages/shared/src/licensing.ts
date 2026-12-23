import { z } from 'zod';

/**
 * Commercial licensing (Phase 14, ADR-0026). A license is an offline token
 * `AMOS1.<base64url(JSON claims)>.<base64url(Ed25519 signature)>` signed by the vendor's private key;
 * the API verifies it with the vendor public key built into the release. No network call is made.
 */
export const LICENSE_TOKEN_PREFIX = 'AMOS1';
export const LICENSE_GRACE_DAYS = 14;

export const LICENSE_EDITIONS = ['starter', 'professional', 'enterprise'] as const;
export type LicenseEdition = (typeof LICENSE_EDITIONS)[number];

/** Optional capabilities a license can unlock. Unknown features are rejected at issue time. */
export const LICENSE_FEATURES = [
  'real_ai_providers',
  'live_ad_platforms',
  'crm_connectors',
] as const;
export type LicenseFeature = (typeof LICENSE_FEATURES)[number];

const isoDate = z.iso.datetime({ offset: true });

export const licenseClaimsSchema = z.strictObject({
  licenseId: z.uuid(),
  licensee: z.string().trim().min(1).max(200),
  edition: z.enum(LICENSE_EDITIONS),
  maxCompanies: z.number().int().min(1).max(100_000),
  maxUsers: z.number().int().min(1).max(1_000_000),
  features: z.array(z.enum(LICENSE_FEATURES)).max(LICENSE_FEATURES.length),
  issuedAt: isoDate,
  /** Start of validity; defaults to issuedAt. */
  notBefore: isoDate.optional(),
  expiresAt: isoDate,
});
export type LicenseClaims = z.infer<typeof licenseClaimsSchema>;

/**
 * - `development`: no license installed and not in production; no limits (never in production).
 * - `valid`: signature and dates OK.
 * - `grace`: expired less than LICENSE_GRACE_DAYS ago; everything still works, with a warning.
 * - `expired`: past the grace period; read-only (data stays accessible, changes are refused).
 * - `invalid`: missing in production, bad signature, malformed or not yet valid; read-only.
 */
export type LicenseState = 'development' | 'valid' | 'grace' | 'expired' | 'invalid';

export interface LicenseStatus {
  state: LicenseState;
  /** Machine-readable reason for `invalid`. */
  reason: 'missing' | 'malformed' | 'signature' | 'not_yet_valid' | 'no_vendor_key' | null;
  licensee: string | null;
  edition: LicenseEdition | null;
  licenseId: string | null;
  expiresAt: string | null;
  graceEndsAt: string | null;
  features: LicenseFeature[];
  limits: { maxCompanies: number | null; maxUsers: number | null };
  usage?: { companies: number; users: number };
}

/** Writes are allowed in these states. */
export function licenseAllowsWrites(state: LicenseState): boolean {
  return state === 'development' || state === 'valid' || state === 'grace';
}
