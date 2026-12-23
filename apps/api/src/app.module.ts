import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule } from './config/config.module.js';
import { ENV, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { SecurityModule } from './security/security.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { PermissionGuard } from './auth/permission.guard.js';
import { CompaniesModule } from './companies/companies.module.js';
import { SecretsModule } from './secrets/secrets.module.js';
import { KnowledgeModule } from './knowledge/knowledge.module.js';
import { AiModule } from './ai/ai.module.js';
import { ResourcesModule } from './resources/resources.module.js';
import { BrandModule } from './brand/brand.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { ResearchModule } from './research/research.module.js';
import { StrategyModule } from './strategy/strategy.module.js';
import { CreativeModule } from './creative/creative.module.js';
import { VideoModule } from './video/video.module.js';
import { AiReadinessModule } from './readiness/ai-readiness.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { CampaignsModule } from './campaigns/campaigns.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { CrmModule } from './crm/crm.module.js';
import { OptimizationModule } from './optimization/optimization.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { EmailModule } from './email/email.module.js';
import { GovernanceModule } from './governance/governance.module.js';
import { OAuthModule } from './oauth/oauth.module.js';
import { LicenseGuard } from './licensing/license.guard.js';
import { LicenseModule } from './licensing/license.module.js';

/**
 * Root module of the modular monolith. Each business capability lives in src/modules/<name> and is
 * registered here. See docs/ARCHITECTURE.md for module boundaries and dependency rules.
 */
@Module({
  imports: [
    ConfigModule,
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => [{ ttl: env.RATE_LIMIT_TTL_MS, limit: env.RATE_LIMIT_MAX }],
    }),
    DatabaseModule,
    SecurityModule,
    AuditModule,
    EmailModule,
    HealthModule,
    AuthModule,
    CompaniesModule,
    SecretsModule,
    KnowledgeModule,
    AiModule,
    ResourcesModule,
    BrandModule,
    AssetsModule,
    ResearchModule,
    StrategyModule,
    CreativeModule,
    VideoModule,
    AiReadinessModule,
    IntegrationsModule,
    CampaignsModule,
    AnalyticsModule,
    CrmModule,
    OptimizationModule,
    NotificationsModule,
    GovernanceModule,
    OAuthModule,
    LicenseModule,
  ],
  // Guard order matters: rate limit -> authentication/CSRF -> license read-only mode ->
  // tenant membership/RBAC.
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: LicenseGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
export class AppModule {}
