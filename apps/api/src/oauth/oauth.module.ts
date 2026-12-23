import { Global, Module } from '@nestjs/common';
import { OAuthController, WellKnownController } from './oauth.controller.js';
import { OAuthService } from './oauth.service.js';

@Global()
@Module({
  controllers: [OAuthController, WellKnownController],
  providers: [OAuthService],
  exports: [OAuthService],
})
export class OAuthModule {}
