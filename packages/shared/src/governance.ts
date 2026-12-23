import { z } from 'zod';

/** Data retention and audit visibility (Phase 13: SECURITY.md PP-06, PP-07). */

export const RETENTION_BOUNDS = {
  auditDays: { min: 365, max: 3650, default: 730 },
  aiUsageDays: { min: 400, max: 3650, default: 400 },
  conversationDays: { min: 7, max: 3650, default: 365 },
  notificationDays: { min: 7, max: 3650, default: 180 },
  knowledgeDays: { min: 30, max: 3650, default: null },
} as const;
/** Audit trails of deleted companies are kept this long after deletion, then purged. */
export const DELETED_COMPANY_AUDIT_DAYS = 365;

const days = (k: Exclude<keyof typeof RETENTION_BOUNDS, 'knowledgeDays'>) =>
  z.number().int().min(RETENTION_BOUNDS[k].min).max(RETENTION_BOUNDS[k].max);

export const retentionUpdateSchema = z.strictObject({
  auditDays: days('auditDays'),
  aiUsageDays: days('aiUsageDays'),
  conversationDays: days('conversationDays'),
  notificationDays: days('notificationDays'),
  knowledgeDays: z
    .number()
    .int()
    .min(RETENTION_BOUNDS.knowledgeDays.min)
    .max(RETENTION_BOUNDS.knowledgeDays.max)
    .nullable(),
  /** Current version; 0 when the company still uses the defaults. */
  version: z.number().int().nonnegative(),
});
export type RetentionUpdate = z.infer<typeof retentionUpdateSchema>;

export interface RetentionView extends Omit<RetentionUpdate, 'version'> {
  version: number;
  lastPurgeAt: string | null;
}

export interface PurgeResult {
  companies: number;
  deleted: Record<string, number>;
}

export interface AuditEventView {
  id: number;
  companyId: string | null;
  actorUserId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: 'success' | 'failure';
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

/** Derived from the audit trail; also logged as structured `security_alert` events. */
export interface SecurityAlert {
  kind: 'account_locked' | 'mfa_failures' | 'admin_cross_tenant_access' | 'login_failures';
  count: number;
  subject: string | null;
  lastAt: string;
}

export const adminUnlockSchema = z.strictObject({
  email: z
    .email()
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
});
