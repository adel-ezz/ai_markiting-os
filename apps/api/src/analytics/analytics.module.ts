import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { CompaniesModule } from '../companies/companies.module.js';
import { CrmModule } from '../crm/crm.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { AnalyticsController } from './analytics.controller.js';
import { AnalyticsService } from './analytics.service.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [AiModule, CompaniesModule, CrmModule, JobsModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, ReportsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
