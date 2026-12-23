import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import {
  createKnowledgeDocumentSchema,
  knowledgeSearchSchema,
  Permission,
  uuidParam,
  type CreateKnowledgeDocument,
} from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { KnowledgeService } from './knowledge.service.js';

@ApiTags('knowledge')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/knowledge', version: '1' })
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Post('documents')
  @RequirePermission(Permission.KNOWLEDGE_MANAGE)
  add(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(createKnowledgeDocumentSchema)) body: CreateKnowledgeDocument,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.knowledge.add({ companyId: t.companyId, userId: a.userId, meta }, body);
  }

  @Get('documents')
  @RequirePermission(Permission.KNOWLEDGE_READ)
  async list(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.knowledge.list({ companyId: t.companyId, userId: a.userId }) };
  }

  @Delete('documents/:documentId')
  @HttpCode(204)
  @RequirePermission(Permission.KNOWLEDGE_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('documentId', new ZodValidationPipe(uuidParam)) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.knowledge.delete({ companyId: t.companyId, userId: a.userId, meta }, id);
  }

  @Get('search')
  @RequirePermission(Permission.KNOWLEDGE_READ)
  async search(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(knowledgeSearchSchema)) q: z.infer<typeof knowledgeSearchSchema>,
  ) {
    return {
      data: await this.knowledge.search({ companyId: t.companyId, userId: a.userId }, q.q, q.limit),
    };
  }

  @Post('reindex')
  @HttpCode(200)
  @RequirePermission(Permission.KNOWLEDGE_MANAGE)
  reindex(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.knowledge.reindex({ companyId: t.companyId, userId: a.userId, meta });
  }
}
