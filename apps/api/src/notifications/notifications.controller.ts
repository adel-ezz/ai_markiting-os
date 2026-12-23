import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '@amos/shared';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { NotificationsService } from './notifications.service.js';

const query = z.strictObject({ unread: z.enum(['true', 'false']).default('false') });

/** Every member may read their own notifications (RLS limits rows to the recipient). */
@ApiTags('notifications')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/notifications', version: '1' })
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @RequirePermission(Permission.COMPANY_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(query)) q: z.infer<typeof query>,
  ) {
    const actor = { companyId: t.companyId, userId: a.userId };
    return {
      data: await this.notifications.list(actor, q.unread === 'true'),
      unread: await this.notifications.unreadCount(actor),
    };
  }

  @Post('read-all')
  @HttpCode(204)
  @RequirePermission(Permission.COMPANY_READ)
  async readAll(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext): Promise<void> {
    await this.notifications.markRead({ companyId: t.companyId, userId: a.userId }, 'all');
  }

  @Post(':id/read')
  @HttpCode(204)
  @RequirePermission(Permission.COMPANY_READ)
  async read(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
  ): Promise<void> {
    await this.notifications.markRead({ companyId: t.companyId, userId: a.userId }, id);
  }
}
