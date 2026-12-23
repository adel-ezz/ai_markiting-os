import { Module } from '@nestjs/common';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsService } from './invitations.service.js';

@Module({
  controllers: [CompaniesController, InvitationsController],
  providers: [CompaniesService, InvitationsService],
  exports: [CompaniesService, InvitationsService],
})
export class CompaniesModule {}
