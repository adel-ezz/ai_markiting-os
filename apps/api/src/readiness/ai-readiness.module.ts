import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { CampaignsModule } from '../campaigns/campaigns.module.js';
import { CompaniesModule } from '../companies/companies.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { CreativeModule } from '../creative/creative.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { VideoModule } from '../video/video.module.js';
import { AiReadinessController } from './ai-readiness.controller.js';
import { AiReadinessService } from './ai-readiness.service.js';
import { SetupController } from './setup.controller.js';
import { SetupService } from './setup.service.js';

@Module({
  imports: [
    AiModule,
    CampaignsModule,
    CompaniesModule,
    CreativeModule,
    IntegrationsModule,
    KnowledgeModule,
    ResourcesModule,
    SecretsModule,
    VideoModule,
  ],
  controllers: [AiReadinessController, SetupController],
  providers: [AiReadinessService, SetupService],
})
export class AiReadinessModule {}
