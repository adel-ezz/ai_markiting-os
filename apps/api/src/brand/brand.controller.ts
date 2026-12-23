import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { brandCheckRequestSchema, Permission } from '@amos/shared';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { BrandService } from './brand.service.js';

@ApiTags('brand')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/brand', version: '1' })
export class BrandController {
  constructor(private readonly brand: BrandService) {}

  @Post('check')
  @HttpCode(200)
  @RequirePermission(Permission.COMPANY_READ)
  check(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(brandCheckRequestSchema))
    body: z.infer<typeof brandCheckRequestSchema>,
  ) {
    return this.brand.check({ companyId: t.companyId, userId: a.userId }, body.text);
  }
}
