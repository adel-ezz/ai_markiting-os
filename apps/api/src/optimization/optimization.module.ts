import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { CampaignsModule } from '../campaigns/campaigns.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { CrmModule } from '../crm/crm.module.js';
import { AdvisorService } from './advisor.service.js';
import { IntelligenceController } from './intelligence.controller.js';
import { IntelligenceService } from './intelligence.service.js';
import { MediaBuyingService } from './media-buying.service.js';
import { OptimizationController } from './optimization.controller.js';
import { OptimizationService } from './optimization.service.js';
import { OperationsController } from './operations.controller.js';
import { OperationsService } from './operations.service.js';

@Module({
  imports: [
    AiModule,
    AnalyticsModule,
    ApprovalsModule,
    CampaignsModule,
    CrmModule,
    IntegrationsModule,
    JobsModule,
    KnowledgeModule,
    ResourcesModule,
  ],
  controllers: [OptimizationController, IntelligenceController, OperationsController],
  providers: [
    OptimizationService,
    AdvisorService,
    MediaBuyingService,
    IntelligenceService,
    OperationsService,
  ],
})
export class OptimizationModule {}
