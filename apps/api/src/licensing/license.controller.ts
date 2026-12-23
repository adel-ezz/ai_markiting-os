import { Controller, Get, Inject } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { LicenseStatus } from '@amos/shared';
import { CurrentAuth, type AuthContext } from '../auth/auth.context.js';
import { ENV, type Env } from '../config/env.js';
import { AdminService } from '../governance/admin.service.js';
import { LicenseService } from './license.service.js';

@ApiTags('license')
@ApiCookieAuth()
@Controller('license')
export class LicenseController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly license: LicenseService,
  ) {}

  /** Minimal state for every signed-in user (banner): no licensee, limits or usage. */
  @Get('status')
  status(): Pick<LicenseStatus, 'state' | 'expiresAt' | 'graceEndsAt'> {
    const s = this.license.status();
    return { state: s.state, expiresAt: s.expiresAt, graceEndsAt: s.graceEndsAt };
  }

  /** Full status with installation-wide usage: platform admins only (MFA and verification apply). */
  @Get()
  async details(@CurrentAuth() auth: AuthContext): Promise<LicenseStatus> {
    AdminService.assertAdmin(this.env, auth);
    return this.license.statusWithUsage();
  }
}
