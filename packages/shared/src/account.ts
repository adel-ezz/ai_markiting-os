import { z } from 'zod';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './auth.js';
import { ROLES } from './roles.js';

/** Account security contracts (Phase 13: SECURITY.md PP-01…PP-05, PP-08). */

const email = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());
const token = z.string().min(20).max(100);
const newPassword = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
const otp = z.string().regex(/^\d{6}$/, '6 digits');
/** Recovery codes: 10 base32 chars, shown as XXXXX-XXXXX. */
const recoveryCode = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/[^A-Z2-7]/g, ''))
  .pipe(z.string().length(10));

/** Single-use token lifetimes (minutes). */
export const RESET_TOKEN_MINUTES = 30;
export const VERIFY_TOKEN_MINUTES = 24 * 60;
export const MFA_CHALLENGE_MINUTES = 5;
export const INVITE_DAYS = 7;
export const RECOVERY_CODE_COUNT = 10;

export const passwordResetRequestSchema = z.strictObject({ email });
export const passwordResetSchema = z.strictObject({ token, password: newPassword });
export const emailVerifySchema = z.strictObject({ token });
export const emailChangeSchema = z.strictObject({
  newEmail: email,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export const passwordChangeSchema = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword,
});

export const mfaVerifySchema = z
  .strictObject({ mfaToken: token, code: otp.optional(), recoveryCode: recoveryCode.optional() })
  .refine((v) => (v.code === undefined) !== (v.recoveryCode === undefined), {
    error: 'Provide either a code or a recovery code.',
  });
export const mfaEnableSchema = z.strictObject({ code: otp });
export const mfaDisableSchema = z.strictObject({
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  code: otp,
});
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;
export type PasswordReset = z.infer<typeof passwordResetSchema>;
export type EmailChange = z.infer<typeof emailChangeSchema>;
export type PasswordChange = z.infer<typeof passwordChangeSchema>;
export type MfaVerify = z.infer<typeof mfaVerifySchema>;

/** Login answer when a second factor is required: no session is issued yet. */
export interface MfaChallengeResponse {
  mfaRequired: true;
  mfaToken: string;
  expiresAt: string;
}
export interface MfaSetupResponse {
  /** Base32 secret, shown once for manual entry. */
  secret: string;
  otpauthUri: string;
}
export interface MfaEnabledResponse {
  /** Shown exactly once; stored only as hashes. */
  recoveryCodes: string[];
}

/** Invitations: the inviter may grant at most their own role level (no escalation). */
export const invitationCreateSchema = z.strictObject({
  email,
  role: z.enum(ROLES),
});
export const invitationAcceptSchema = z.strictObject({ token });
export type InvitationCreate = z.infer<typeof invitationCreateSchema>;
export interface InvitationView {
  id: string;
  email: string;
  role: (typeof ROLES)[number];
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
}
export interface InvitationPreview {
  companyName: string;
  role: (typeof ROLES)[number];
  email: string;
  expiresAt: string;
}

/** Company-level security policy (PP-01: MFA enforceable per company). */
export const companySecuritySchema = z.strictObject({ requireMfa: z.boolean() });
export type CompanySecurity = z.infer<typeof companySecuritySchema>;
