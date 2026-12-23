import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Permission, Role } from '@amos/shared';

export interface AuthContext {
  userId: string;
  sessionId: string;
  email: string;
  displayName: string;
  locale: string;
  isPlatformAdmin: boolean;
  emailVerified: boolean;
  mfaEnabled: boolean;
  csrfToken: string;
  expiresAt: Date;
  /** Present when the request was authenticated with an OAuth bearer token (MCP clients). */
  oauth?: {
    tokenId: string;
    familyId: string;
    clientId: string;
    companyId: string;
    scopes: readonly string[];
    resource: string;
  };
}

export interface TenantContext {
  companyId: string;
  /** null when access is granted only through platform-admin read access. */
  role: Role | null;
  permissions: readonly Permission[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      tenant?: TenantContext;
    }
  }
}

export const IS_PUBLIC = 'amos:isPublic';
export const ALLOW_BEARER = 'amos:allowBearer';
export const REQUIRED_PERMISSION = 'amos:permission';

/** Marks a route as not requiring authentication. Everything else requires a session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Also accepts `Authorization: Bearer` OAuth access tokens (PP-13). Only for the MCP endpoint:
 * the token's audience must match the route's company (checked by PermissionGuard).
 */
export const AllowBearer = () => SetMetadata(ALLOW_BEARER, true);

/** Declares the permission a tenant route requires. Tenant routes without it are denied. */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRED_PERMISSION, permission);

export const CurrentAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<Request>().auth;
    if (!auth) throw new Error('CurrentAuth used on a route without authentication');
    return auth;
  },
);

export const CurrentTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): TenantContext => {
    const tenant = ctx.switchToHttp().getRequest<Request>().tenant;
    if (!tenant) throw new Error('CurrentTenant used on a route without :companyId');
    return tenant;
  },
);
