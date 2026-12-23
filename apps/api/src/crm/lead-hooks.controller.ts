import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { leadHookCreateSchema, leadHookStatusSchema, Permission } from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  Public,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { LeadHooksService } from './lead-hooks.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

@ApiTags('crm')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/crm/hooks', version: '1' })
export class LeadHooksController {
  constructor(private readonly hooks: LeadHooksService) {}

  @Get()
  @RequirePermission(Permission.CRM_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.hooks.list({ companyId: t.companyId, userId: a.userId, meta }) };
  }

  /** A generic signed webhook for any CRM, form or booking tool (ADR-0033). */
  @Post()
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(leadHookCreateSchema)) body: { name: string; currency: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.hooks.create(
        { companyId: t.companyId, userId: a.userId, meta },
        { kind: 'generic', name: body.name, currency: body.currency, mock: false },
      ),
    };
  }

  @Put(':id/status')
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async status(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(leadHookStatusSchema)) body: { status: 'active' | 'disabled' },
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.hooks.setStatus(
        { companyId: t.companyId, userId: a.userId, meta },
        id,
        body.status,
      ),
    };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.hooks.remove({ companyId: t.companyId, userId: a.userId, meta }, id);
  }
}

/**
 * Public delivery endpoint for lead webhooks. No session: the URL token selects the hook and the
 * HMAC signature (Snap: `t` + `Signature` headers) authenticates the sender.
 */
@ApiTags('crm')
@Controller({ path: 'hooks/leads', version: '1' })
export class LeadHookReceiverController {
  constructor(private readonly hooks: LeadHooksService) {}

  @Public()
  @Post(':token')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async receive(
    @Param('token') token: string,
    @Headers('t') t: string | undefined,
    @Headers('signature') signature: string | undefined,
    @Headers('x-amos-timestamp') amosT: string | undefined,
    @Headers('x-amos-signature') amosSig: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: unknown,
  ) {
    return {
      data: await this.hooks.receive(
        token,
        { timestamp: t ?? amosT ?? '', signature: signature ?? amosSig ?? '' },
        req.rawBody,
        body,
      ),
    };
  }
}
