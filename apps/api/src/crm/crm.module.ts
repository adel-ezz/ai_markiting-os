import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { CrmConnectionsController } from './crm-connections.controller.js';
import { CrmConnectionsService } from './crm-connections.service.js';
import { CrmController } from './crm.controller.js';
import { CrmService } from './crm.service.js';
import { LeadHookReceiverController, LeadHooksController } from './lead-hooks.controller.js';
import { LeadHooksService } from './lead-hooks.service.js';

@Module({
  imports: [JobsModule],
  controllers: [
    CrmController,
    CrmConnectionsController,
    LeadHooksController,
    LeadHookReceiverController,
  ],
  providers: [CrmService, LeadHooksService, CrmConnectionsService],
  exports: [CrmService, LeadHooksService, CrmConnectionsService],
})
export class CrmModule {}
