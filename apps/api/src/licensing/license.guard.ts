import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { LicenseService } from './license.service.js';

export const LICENSE_EXEMPT = 'amos:licenseExempt';
/**
 * Keeps a write working when the license is expired or invalid: signing in and out, account
 * security, and safety actions that stop spending (pause, emergency stop). Nothing else.
 */
export const LicenseExempt = () => SetMetadata(LICENSE_EXEMPT, true);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Read-only mode for expired/invalid licenses: data stays readable, changes are refused. */
@Injectable()
export class LicenseGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly license: LicenseService,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method) || this.license.writesAllowed()) return true;
    const exempt = this.reflector.getAllAndOverride<boolean | undefined>(LICENSE_EXEMPT, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (exempt) return true;
    throw new AppException(
      ErrorCode.LICENSE_READ_ONLY,
      'The license is expired or invalid, so the system is read-only. Ask your administrator to install a valid license.',
    );
  }
}
