import { Controller, Get } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { SetupService } from './setup.service.js';

@ApiTags('companies')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/setup', version: '1' })
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  /** Setup checklist computed from live state (ADR-0031). Owners and admins set a company up. */
  @Get()
  @RequirePermission(Permission.WORKSPACE_MANAGE)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.setup.status(t, a, meta);
  }
}
