/**
 * Role & permission catalogue (RBAC). Enforcement is server-side only (PermissionGuard).
 * Roles are scoped per company (tenant). Platform admins are flagged on the user, not a membership.
 */
export const Role = {
  COMPANY_OWNER: 'company_owner',
  MARKETING_MANAGER: 'marketing_manager',
  MARKETER: 'marketer',
  CREATIVE: 'creative',
  ANALYST: 'analyst',
  VIEWER: 'viewer',
} as const;

export type Role = (typeof Role)[keyof typeof Role];
export const ROLES = Object.values(Role);

export const Permission = {
  COMPANY_READ: 'company:read',
  COMPANY_UPDATE: 'company:update',
  COMPANY_DELETE: 'company:delete',
  MEMBERS_READ: 'members:read',
  MEMBERS_MANAGE: 'members:manage',
  AUDIT_READ: 'audit:read',
  SECRETS_READ: 'secrets:read',
  SECRETS_MANAGE: 'secrets:manage',
  AI_USE: 'ai:use',
  AI_SETTINGS: 'ai:settings',
  KNOWLEDGE_READ: 'knowledge:read',
  KNOWLEDGE_MANAGE: 'knowledge:manage',
  APPROVALS_READ: 'approvals:read',
  APPROVALS_DECIDE: 'approvals:decide',
  WORKSPACE_MANAGE: 'workspace:manage',
  ASSETS_READ: 'assets:read',
  ASSETS_MANAGE: 'assets:manage',
  RESEARCH_MANAGE: 'research:manage',
  CONTENT_MANAGE: 'content:manage',
  CONTENT_APPROVE: 'content:approve',
  CAMPAIGNS_READ: 'campaigns:read',
  CAMPAIGNS_MANAGE: 'campaigns:manage',
  SPEND_APPROVE: 'spend:approve',
  EMERGENCY_STOP: 'campaigns:emergency_stop',
  INTEGRATIONS_MANAGE: 'integrations:manage',
  ANALYTICS_READ: 'analytics:read',
  REPORTS_MANAGE: 'reports:manage',
  CRM_READ: 'crm:read',
  CRM_MANAGE: 'crm:manage',
  OPTIMIZATION_MANAGE: 'optimization:manage',
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

const P = Permission;
/** Least privilege: each role receives only what it needs. Changing this map requires review. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  company_owner: Object.values(P),
  // Everything except deleting the company.
  marketing_manager: Object.values(P).filter((p) => p !== P.COMPANY_DELETE),
  marketer: [
    P.COMPANY_READ,
    P.MEMBERS_READ,
    P.SECRETS_READ,
    P.AI_USE,
    P.KNOWLEDGE_READ,
    P.KNOWLEDGE_MANAGE,
    P.APPROVALS_READ,
    P.WORKSPACE_MANAGE,
    P.ASSETS_READ,
    P.ASSETS_MANAGE,
    P.RESEARCH_MANAGE,
    P.CONTENT_MANAGE,
    P.CAMPAIGNS_READ,
    P.CAMPAIGNS_MANAGE,
    P.EMERGENCY_STOP,
    P.ANALYTICS_READ,
    P.REPORTS_MANAGE,
    P.CRM_READ,
    P.CRM_MANAGE,
    P.OPTIMIZATION_MANAGE,
  ],
  creative: [
    P.COMPANY_READ,
    P.MEMBERS_READ,
    P.AI_USE,
    P.KNOWLEDGE_READ,
    P.ASSETS_READ,
    P.ASSETS_MANAGE,
    P.CONTENT_MANAGE,
    P.ANALYTICS_READ,
  ],
  analyst: [
    P.COMPANY_READ,
    P.MEMBERS_READ,
    P.AUDIT_READ,
    P.AI_USE,
    P.KNOWLEDGE_READ,
    P.ASSETS_READ,
    P.CAMPAIGNS_READ,
    P.ANALYTICS_READ,
    P.REPORTS_MANAGE,
    P.CRM_READ,
  ],
  viewer: [P.COMPANY_READ, P.KNOWLEDGE_READ, P.ASSETS_READ, P.CAMPAIGNS_READ, P.ANALYTICS_READ],
};

/** Rank used to prevent privilege escalation: an actor may only assign roles ranked at or below its own. */
export const ROLE_RANK: Record<Role, number> = {
  company_owner: 100,
  marketing_manager: 80,
  marketer: 60,
  creative: 50,
  analyst: 50,
  viewer: 10,
};

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
