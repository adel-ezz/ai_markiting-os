import { ApprovalsModule } from '../approvals/approvals.module.js';
import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { CompaniesModule } from '../companies/companies.module.js';
import { AdPlatformRegistry } from './adapters/ad-platform.registry.js';
import {
  AdAppsController,
  IntegrationsController,
  OAuthController,
} from './integrations.controller.js';
import { IntegrationsService } from './integrations.service.js';
import { AdAppsService } from './ad-apps.service.js';
import { CrmModule } from '../crm/crm.module.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { AssetsModule } from '../assets/assets.module.js';
import { JobsModule } from '../jobs/jobs.module.js';

@Module({
  imports: [
    AiModule,
    ApprovalsModule,
    CompaniesModule,
    CrmModule,
    ResourcesModule,
    AssetsModule,
    JobsModule,
  ],
  controllers: [OAuthController, IntegrationsController, AdAppsController],
  providers: [AdAppsService, AdPlatformRegistry, IntegrationsService],
  exports: [IntegrationsService, AdAppsService],
})
export class IntegrationsModule {}
