import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsService } from './campaigns.service.js';
import { SpendControlsService } from './spend-controls.service.js';

@Module({
  imports: [AiModule, ApprovalsModule, IntegrationsModule, JobsModule, ResourcesModule],
  controllers: [CampaignsController],
  providers: [CampaignsService, SpendControlsService],
  exports: [CampaignsService, SpendControlsService],
})
export class CampaignsModule {}
