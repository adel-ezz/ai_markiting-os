import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { ErrorCode, Permission, uuidParam } from '@amos/shared';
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
import { AssetsService } from './assets.service.js';

/** Minimal shape of a multer in-memory file (avoids a dependency on @types/multer). */
interface UploadedBlob {
  originalname: string;
  buffer: Buffer;
}

const tagList = z.array(z.string().trim().min(1).max(60)).max(30);
const uploadFields = z.object({
  tags: z
    .string()
    .max(2000)
    .optional()
    .transform((v) =>
      v
        ? v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    )
    .pipe(tagList),
  description: z.string().max(2000).optional(),
});
const patchSchema = z.object({
  tags: tagList.optional(),
  description: z.string().max(2000).optional(),
});
const listQuery = z.object({
  category: z.enum(['image', 'video', 'audio', 'document', 'font']).optional(),
});
const contentQuery = z.object({ inline: z.enum(['0', '1']).optional() });

// Hard transport cap (the service applies the configured, authoritative limit).
const TRANSPORT_LIMIT = Number(process.env['ASSET_MAX_BYTES'] ?? 26_214_400) + 1;

@ApiTags('assets')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/assets', version: '1' })
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @RequirePermission(Permission.ASSETS_MANAGE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: TRANSPORT_LIMIT, files: 1, fields: 5, parts: 7 },
    }),
  )
  upload(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @UploadedFile() file: UploadedBlob | undefined,
    @Body(new ZodValidationPipe(uploadFields)) body: z.infer<typeof uploadFields>,
    @ReqMeta() meta: RequestMeta,
  ) {
    if (!file) throw new AppException(ErrorCode.VALIDATION_FAILED, 'A "file" field is required.');
    return this.assets.upload(
      { companyId: t.companyId, userId: a.userId, meta },
      {
        originalName: file.originalname,
        data: file.buffer,
        tags: body.tags,
        ...(body.description ? { description: body.description } : {}),
      },
    );
  }

  @Get()
  @RequirePermission(Permission.ASSETS_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(listQuery)) q: z.infer<typeof listQuery>,
  ) {
    return {
      data: await this.assets.list({ companyId: t.companyId, userId: a.userId }, q.category),
    };
  }

  @Get(':assetId')
  @RequirePermission(Permission.ASSETS_READ)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('assetId', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return this.assets.get({ companyId: t.companyId, userId: a.userId }, id);
  }

  /** Streams bytes with defensive headers; only raster images/video/audio may render inline. */
  @Get(':assetId/content')
  @RequirePermission(Permission.ASSETS_READ)
  async content(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('assetId', new ZodValidationPipe(uuidParam)) id: string,
    @Query(new ZodValidationPipe(contentQuery)) q: z.infer<typeof contentQuery>,
    @Res() res: Response,
  ) {
    const { asset, data } = await this.assets.content(
      { companyId: t.companyId, userId: a.userId },
      id,
    );
    const inline = q.inline === '1' && ['image', 'video', 'audio'].includes(asset.category);
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', String(data.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
    );
    res.end(data);
  }

  @Patch(':assetId')
  @RequirePermission(Permission.ASSETS_MANAGE)
  update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('assetId', new ZodValidationPipe(uuidParam)) id: string,
    @Body(new ZodValidationPipe(patchSchema)) body: z.infer<typeof patchSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.assets.update({ companyId: t.companyId, userId: a.userId, meta }, id, body);
  }

  @Delete(':assetId')
  @HttpCode(204)
  @RequirePermission(Permission.ASSETS_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('assetId', new ZodValidationPipe(uuidParam)) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.assets.remove({ companyId: t.companyId, userId: a.userId, meta }, id);
  }
}
