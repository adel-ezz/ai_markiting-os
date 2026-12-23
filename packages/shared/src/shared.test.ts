import { describe, expect, it } from 'vitest';
import {
  ErrorCode,
  ErrorHttpStatus,
  healthResponseSchema,
  isRtl,
  isSupportedLocale,
  Permission,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  ROLES,
  roleHasPermission,
} from './index.js';

describe('error codes', () => {
  it('maps every code to an HTTP status', () => {
    for (const code of Object.values(ErrorCode)) {
      expect(ErrorHttpStatus[code]).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('locales', () => {
  it('detects RTL and supported locales', () => {
    expect(isRtl('ar')).toBe(true);
    expect(isRtl('en')).toBe(false);
    expect(isSupportedLocale('fr')).toBe(false);
  });
});

describe('healthResponseSchema', () => {
  it('rejects malformed payloads', () => {
    expect(healthResponseSchema.safeParse({ status: 'ok' }).success).toBe(false);
  });
});

describe('RBAC catalogue', () => {
  it('grants owners everything and viewers read-only access', () => {
    for (const p of Object.values(Permission))
      expect(roleHasPermission('company_owner', p)).toBe(true);
    // Viewers only hold read permissions, never manage/approve/spend.
    expect(ROLE_PERMISSIONS.viewer.every((p) => /:(read)$/.test(p))).toBe(true);
    for (const sensitive of [
      Permission.SPEND_APPROVE,
      Permission.CONTENT_APPROVE,
      Permission.INTEGRATIONS_MANAGE,
    ]) {
      expect(ROLES.filter((r) => roleHasPermission(r, sensitive))).toEqual([
        'company_owner',
        'marketing_manager',
      ]);
    }
    expect(roleHasPermission('viewer', Permission.AI_USE)).toBe(false);
    expect(ROLES.filter((r) => roleHasPermission(r, Permission.APPROVALS_DECIDE))).toEqual([
      'company_owner',
      'marketing_manager',
    ]);
  });

  it('only owners can delete companies; ranks prevent escalation', () => {
    const deleters = ROLES.filter((r) => roleHasPermission(r, Permission.COMPANY_DELETE));
    expect(deleters).toEqual(['company_owner']);
    for (const r of ROLES) expect(ROLE_RANK[r]).toBeLessThanOrEqual(ROLE_RANK.company_owner);
  });
});
