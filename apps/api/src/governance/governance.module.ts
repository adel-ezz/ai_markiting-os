import { Module } from '@nestjs/common';
import { AdminService } from './admin.service.js';
import { AdminController, GovernanceController } from './governance.controller.js';
import { RetentionService } from './retention.service.js';

@Module({
  controllers: [GovernanceController, AdminController],
  providers: [RetentionService, AdminService],
  exports: [RetentionService],
})
export class GovernanceModule {}
