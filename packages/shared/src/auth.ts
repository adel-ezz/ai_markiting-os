import { z } from 'zod';
import { ROLES } from './roles.js';
import { SUPPORTED_LOCALES } from './locales.js';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const email = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());

export const loginRequestSchema = z.object({
  email,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const registerRequestSchema = z.object({
  email,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  displayName: z.string().trim().min(1).max(100),
  locale: z.enum(SUPPORTED_LOCALES).default('en'),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  locale: string;
  isPlatformAdmin: boolean;
  emailVerified: boolean;
  mfaEnabled: boolean;
}

export interface SessionResponse {
  user: SessionUser;
  /** Must be sent back in the `x-csrf-token` header on every state-changing request. */
  csrfToken: string;
  expiresAt: string;
}

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens');

export const createCompanySchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug,
  locale: z.enum(SUPPORTED_LOCALES).default('en'),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});
export type CreateCompanyRequest = z.infer<typeof createCompanySchema>;

export const updateCompanySchema = createCompanySchema
  .omit({ slug: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

export const deleteCompanySchema = z.object({ confirmSlug: slug });

export const roleSchema = z.enum(ROLES);

export const addMemberSchema = z.object({ email, role: roleSchema });
export const updateMemberSchema = z.object({ role: roleSchema });

export const createSecretSchema = z.object({
  provider: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9_-]+$/),
  label: z.string().trim().min(1).max(100),
  value: z.string().min(1).max(10_000),
});
export type CreateSecretRequest = z.infer<typeof createSecretSchema>;

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

export const uuidParam = z.uuid();
