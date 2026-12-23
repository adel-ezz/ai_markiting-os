import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ENV, isCookieSecure, type Env } from '../config/env.js';
import { safeEqual } from '../security/tokens.js';
import { OAuthService } from '../oauth/oauth.service.js';
import { ALLOW_BEARER, IS_PUBLIC } from './auth.context.js';
import { AuthService } from './auth.service.js';
import { sessionCookieName } from './session-cookie.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard (default deny):
 *  - Unsafe methods must come from an allowed Origin (or same-origin) — mitigates CSRF incl. login CSRF.
 *  - Non-public routes require a valid session cookie.
 *  - Authenticated unsafe requests must present `x-csrf-token` matching the session-bound token.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly cookieName: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly oauth: OAuthService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cookieName = sessionCookieName(isCookieSecure(env));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const unsafe = !SAFE_METHODS.has(req.method);
    const bearerAllowed = this.reflector.getAllAndOverride<boolean>(ALLOW_BEARER, [
      context.getHandler(),
      context.getClass(),
    ]);
    const bearer = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.get('authorization') ?? '')?.[1];
    if (bearerAllowed && bearer) return this.bearer(context, req, bearer);
    if (unsafe) this.assertTrustedOrigin(req);

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[this.cookieName];
    const auth = typeof token === 'string' ? await this.auth.validate(token) : null;
    if (!auth) {
      if (bearerAllowed) this.challenge(context, req);
      throw new AppException(ErrorCode.UNAUTHENTICATED, 'Authentication required.');
    }

    if (unsafe) {
      const header = req.get('x-csrf-token') ?? '';
      if (!safeEqual(header, auth.csrfToken))
        throw new AppException(ErrorCode.CSRF_INVALID, 'Missing or invalid CSRF token.');
    }
    req.auth = auth;
    return true;
  }

  /**
   * OAuth bearer authentication (no cookie, so no CSRF/Origin exposure). The token carries the
   * user and the single company it was granted for; PermissionGuard enforces that audience.
   */
  private async bearer(context: ExecutionContext, req: Request, token: string): Promise<boolean> {
    const grant = await this.oauth.validateAccess(token);
    if (!grant) {
      this.challenge(context, req, 'invalid_token');
      throw new AppException(ErrorCode.UNAUTHENTICATED, 'Invalid or expired access token.');
    }
    req.auth = {
      userId: grant.userId,
      sessionId: `oauth:${grant.tokenId}`,
      ...grant.user,
      csrfToken: '',
      expiresAt: grant.expiresAt,
      oauth: {
        tokenId: grant.tokenId,
        familyId: grant.familyId,
        clientId: grant.clientId,
        companyId: grant.companyId,
        scopes: grant.scopes,
        resource: grant.resource,
      },
    };
    return true;
  }

  /** RFC 9728 §5.1: point the client at the protected resource metadata. */
  private challenge(context: ExecutionContext, req: Request, error?: string): void {
    const companyId = req.params['companyId'];
    if (typeof companyId !== 'string' || !/^[0-9a-f-]{36}$/.test(companyId)) return;
    const parts = [`resource_metadata="${this.oauth.resourceMetadataUrl(companyId)}"`];
    if (error) parts.unshift(`error="${error}"`);
    context
      .switchToHttp()
      .getResponse<{ setHeader(name: string, value: string): void }>()
      .setHeader('WWW-Authenticate', `Bearer ${parts.join(', ')}`);
  }

  private assertTrustedOrigin(req: Request): void {
    const origin = req.get('origin');
    if (origin) {
      if (!this.env.CORS_ORIGINS.includes(origin))
        throw new AppException(ErrorCode.CSRF_INVALID, 'Untrusted request origin.');
      return;
    }
    if (req.get('sec-fetch-site') === 'cross-site')
      throw new AppException(ErrorCode.CSRF_INVALID, 'Cross-site request rejected.');
  }
}
