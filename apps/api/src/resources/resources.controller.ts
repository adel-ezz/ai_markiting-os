import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ErrorCode, listResourcesQuery, Permission, uuidParam } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import {
  createResourceSchema,
  putSingletonSchema,
  ResourcesService,
  updateResourceSchema,
} from './resources.service.js';

const kindParam = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);

/**
 * Typed resources API. The route guard requires company membership (`company:read`); the service
 * then enforces the kind's own read/write/transition permissions (default deny).
 */
@ApiTags('resources')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/resources/:kind', version: '1' })
export class ResourcesController {
  constructor(private readonly resources: ResourcesService) {}

  /** Generic-API integrity rules for generated/system kinds (see ResourceKindDef.managed). */
  private guardManaged(kind: string, op: 'create' | 'update' | 'delete', withData = false) {
    const managed = this.resources.kind(kind).managed;
    if (!managed) return;
    if (op === 'create' || managed === 'system' || (op === 'update' && withData))
      throw new AppException(
        ErrorCode.FORBIDDEN,
        managed === 'system'
          ? 'This record is created by the server and cannot be changed.'
          : 'Generated content cannot be created or edited here; use its generator.',
      );
  }

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta) {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }

  @Get()
  @RequirePermission(Permission.COMPANY_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Query(new ZodValidationPipe(listResourcesQuery)) q: z.infer<typeof listResourcesQuery>,
  ) {
    return {
      data: await this.resources.list(
        { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
        kind,
        q,
      ),
    };
  }

  @Get('singleton')
  @RequirePermission(Permission.COMPANY_READ)
  async getSingleton(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
  ) {
    return {
      data: await this.resources.getSingleton(
        { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
        kind,
      ),
    };
  }

  @Put('singleton')
  @RequirePermission(Permission.COMPANY_READ)
  putSingleton(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Body(new ZodValidationPipe(putSingletonSchema)) body: z.infer<typeof putSingletonSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.resources.putSingleton(this.actor(t, a, meta), kind, body);
  }

  @Post()
  @RequirePermission(Permission.COMPANY_READ)
  create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Body(new ZodValidationPipe(createResourceSchema)) body: z.infer<typeof createResourceSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    this.guardManaged(kind, 'create');
    return this.resources.create(this.actor(t, a, meta), kind, body);
  }

  @Get(':id')
  @RequirePermission(Permission.COMPANY_READ)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return this.resources.get(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
      kind,
      id,
    );
  }

  @Patch(':id')
  @RequirePermission(Permission.COMPANY_READ)
  update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Body(new ZodValidationPipe(updateResourceSchema)) body: z.infer<typeof updateResourceSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    this.guardManaged(kind, 'update', body.data !== undefined);
    return this.resources.update(this.actor(t, a, meta), kind, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(Permission.COMPANY_READ)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('kind', new ZodValidationPipe(kindParam)) kind: string,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    this.guardManaged(kind, 'delete');
    await this.resources.remove(this.actor(t, a, meta), kind, id);
  }
}
